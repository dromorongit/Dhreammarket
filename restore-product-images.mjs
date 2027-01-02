#!/usr/bin/env node
/**
 * Dhream Market: INSERT-ONLY restore of product_images.
 *
 * - DRY RUN by default. Nothing is written unless you pass --apply.
 * - Only INSERTs. Never updates or deletes anything.
 * - Skips products that already have images, and products that do not exist.
 * - Runs in ONE transaction: all rows or none.
 * - Saves the inserted ids so the run can be undone exactly.
 * - Connection string comes from RESTORE_DATABASE_URL (never printed).
 *
 * Needs Node 18+ and the "pg" package (usually already in node_modules;
 * otherwise:  npm i pg --no-save).
 *
 * Usage:
 *   node restore-product-images.mjs --file=recovery-output/restore_images.csv
 *   node restore-product-images.mjs --file=... --sources=backup --apply
 *   node restore-product-images.mjs --file=... --sources=all --apply
 *   node restore-product-images.mjs --undo=recovery-output/inserted_ids_XXXX.json --apply
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import pg from 'pg'

const args = process.argv.slice(2)
const has = (n) => args.includes(`--${n}`)
const opt = (n, d) => {
  const a = args.find((x) => x.startsWith(`--${n}=`))
  return a ? a.slice(n.length + 3) : d
}
const APPLY = has('apply')
const OUT = opt('out', 'recovery-output')

function parseCsv(text) {
  const rows = []
  let row = [], f = '', q = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++ } else q = false } else f += c
    } else if (c === '"') q = true
    else if (c === ',') { row.push(f); f = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(f); f = ''; rows.push(row); row = []
    } else f += c
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row) }
  const clean = rows.filter((r) => r.length > 1 || r[0] !== '')
  const [head, ...rest] = clean
  if (!head) return []
  return rest.map((r) => Object.fromEntries(head.map((k, i) => [k.trim(), r[i] ?? ''])))
}

const newId = () => 'c' + Date.now().toString(36) + randomBytes(8).toString('hex')

async function main() {
  const dbUrl = process.env.RESTORE_DATABASE_URL
  if (!dbUrl) {
    console.error('Missing env var: RESTORE_DATABASE_URL (set it in this terminal only).')
    process.exit(1)
  }
  const client = new pg.Client({
    connectionString: dbUrl,
    ssl: process.env.RESTORE_DB_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
  })
  await client.connect()

  try {
    // ---------- UNDO MODE ----------
    if (opt('undo')) {
      const ids = JSON.parse(readFileSync(opt('undo'), 'utf8')).ids ?? []
      console.log(`UNDO: ${ids.length} rows would be deleted from product_images (only ids this script inserted).`)
      if (!APPLY) return console.log('DRY RUN. Add --apply to delete them.')
      await client.query('BEGIN')
      const r = await client.query('DELETE FROM product_images WHERE id = ANY($1)', [ids])
      await client.query('COMMIT')
      return console.log(`Deleted ${r.rowCount} rows.`)
    }

    // ---------- LOAD + FILTER ----------
    const file = opt('file')
    if (!file) { console.error('Pass --file=restore_images.csv'); process.exit(1) }
    const sources = opt('sources', 'backup')
    const allowAmbiguous = has('allow-ambiguous')
    let rows = parseCsv(readFileSync(file, 'utf8'))
    const total = rows.length
    if (sources !== 'all') rows = rows.filter((r) => r.source === sources)
    const skipped = { ambiguous: 0, noProduct: 0, alreadyHasImages: 0, badUrl: 0 }
    rows = rows.filter((r) => {
      if (!/^https:\/\/res\.cloudinary\.com\//.test(r.url)) { skipped.badUrl++; return false }
      if (!allowAmbiguous && Number(r.claims || 1) > 1) { skipped.ambiguous++; return false }
      return true
    })

    // ---------- SCHEMA SAFETY CHECK ----------
    const cols = (await client.query(
      `SELECT column_name, is_nullable, column_default
         FROM information_schema.columns
        WHERE table_schema='public' AND table_name='product_images'`,
    )).rows
    const have = new Set(cols.map((c) => c.column_name))
    const provided = new Set(['id', 'productId', 'url', 'alt', 'createdAt', 'mediaType'])
    const unknownRequired = cols.filter((c) => c.is_nullable === 'NO' && c.column_default == null && !provided.has(c.column_name))
    if (unknownRequired.length) {
      console.error('ABORT: product_images has required columns this script does not fill:', unknownRequired.map((c) => c.column_name).join(', '))
      process.exit(1)
    }

    // ---------- PRODUCT CHECKS ----------
    const ids = [...new Set(rows.map((r) => r.productId))]
    const existing = new Set((await client.query('SELECT id FROM products WHERE id = ANY($1)', [ids])).rows.map((r) => r.id))
    const hasImgs = new Set((await client.query('SELECT DISTINCT "productId" FROM product_images WHERE "productId" = ANY($1)', [ids])).rows.map((r) => r.productId))
    rows = rows.filter((r) => {
      if (!existing.has(r.productId)) { skipped.noProduct++; return false }
      if (hasImgs.has(r.productId)) { skipped.alreadyHasImages++; return false }
      return true
    })
    const byProduct = new Map()
    for (const r of rows) {
      if (!byProduct.has(r.productId)) byProduct.set(r.productId, [])
      byProduct.get(r.productId).push(r)
    }

    console.log(`${APPLY ? 'APPLY' : 'DRY RUN'}  source filter: ${sources}`)
    console.log(`Rows in file: ${total}`)
    console.log(`Skipped:`, skipped)
    console.log(`Would insert: ${rows.length} images for ${byProduct.size} products`)
    if (!APPLY) {
      console.log('Sample:', rows.slice(0, 3).map((r) => `${r.productId} ${r.url.slice(-40)}`))
      return console.log('\nNothing was written. Re-run with --apply to insert.')
    }
    if (rows.length === 0) return console.log('Nothing to insert.')

    // ---------- INSERT (one transaction) ----------
    const insertedIds = []
    const base = Date.now()
    await client.query('BEGIN')
    let i = 0
    for (const list of byProduct.values()) {
      list.sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''))
      for (const r of list) {
        const id = newId()
        const fields = ['id', '"productId"', 'url']
        const vals = [id, r.productId, r.url]
        if (have.has('createdAt')) { fields.push('"createdAt"'); vals.push(r.createdAt ? new Date(r.createdAt) : new Date(base + i)) }
        if (have.has('mediaType')) { fields.push('"mediaType"'); vals.push(r.mediaType === 'video' ? 'video' : 'image') }
        const ph = vals.map((_, k) => `$${k + 1}`).join(',')
        await client.query(`INSERT INTO product_images (${fields.join(',')}) VALUES (${ph})`, vals)
        insertedIds.push(id)
        i++
      }
    }
    await client.query('COMMIT')
    mkdirSync(OUT, { recursive: true })
    const undoFile = `${OUT}/inserted_ids_${Date.now()}.json`
    writeFileSync(undoFile, JSON.stringify({ at: new Date().toISOString(), ids: insertedIds }))
    const check = await client.query('SELECT count(*)::int AS n FROM product_images')
    console.log(`Inserted ${insertedIds.length} rows. product_images now has ${check.rows[0].n} rows.`)
    console.log(`Undo file: ${undoFile}  (undo with --undo=<file> --apply)`)
  } catch (e) {
    try { await client.query('ROLLBACK') } catch {}
    console.error('FAILED, transaction rolled back:', e.message)
    process.exitCode = 1
  } finally {
    await client.end()
  }
}

main()
