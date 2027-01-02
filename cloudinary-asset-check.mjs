#!/usr/bin/env node
/**
 * Dhream Market: READ-ONLY Cloudinary asset check.
 *
 * Safety: makes only GET (Cloudinary Admin API) and HEAD (public URL) requests.
 * Touches NO database. Writes ONLY local files under ./recovery-output.
 * Reads credentials from env vars and never prints them.
 *
 * Needs Node 18+.  Run:  node cloudinary-asset-check.mjs --help
 */
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs'

const args = process.argv.slice(2)
const has = (n) => args.includes(`--${n}`)
const opt = (n, d) => {
  const a = args.find((x) => x.startsWith(`--${n}=`))
  return a ? a.slice(n.length + 3) : d
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const OUT = opt('out', 'recovery-output')

const USAGE = `
Cloudinary asset check (read-only)

Env (only for --ping / --folders / --scan):
  CLOUDINARY_CLOUD_NAME  CLOUDINARY_API_KEY  CLOUDINARY_API_SECRET

Modes:
  --ping                    Show account plan, storage and bandwidth usage
  --folders                 Print the folder tree (find where product images live)
  --scan                    List every asset (optional --prefix=dhream-market/products)
  --inventory=FILE.json     Reuse a saved scan instead of calling the API (offline)

Cross-check (optional, works with --scan or --inventory):
  --backup=FILE.csv         Columns: productId,url        (from the RESTORED BACKUP db)
  --products=FILE.csv       Columns: id,slug,name,createdAt (from production, read-only)
  --window-min=10           Max minutes between an upload and the product save that uses it
  --verify-urls             HEAD-check backup URLs that are missing from the scan

Other:  --out=DIR (default recovery-output)
`

let CLOUD, KEY, SECRET

function requireEnv() {
  const need = ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET']
  const missing = need.filter((k) => !process.env[k])
  if (missing.length) {
    console.error('Missing env vars (names only):', missing.join(', '))
    process.exit(1)
  }
  CLOUD = process.env.CLOUDINARY_CLOUD_NAME
  KEY = process.env.CLOUDINARY_API_KEY
  SECRET = process.env.CLOUDINARY_API_SECRET
}

async function api(path, params = {}) {
  const url = new URL(`https://api.cloudinary.com/v1_1/${CLOUD}${path}`)
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') url.searchParams.set(k, String(v))
  }
  const auth = 'Basic ' + Buffer.from(`${KEY}:${SECRET}`).toString('base64')
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(url, { headers: { Authorization: auth } })
    if (res.status === 429) {
      const wait = 30000 * (attempt + 1)
      console.error(`\nRate limited by Cloudinary. Waiting ${wait / 1000}s...`)
      await sleep(wait)
      continue
    }
    if (!res.ok) {
      const body = (await res.text()).slice(0, 200)
      throw new Error(`Cloudinary API ${res.status} on ${path}: ${body}`)
    }
    return res.json()
  }
  throw new Error('Too many rate-limit retries; try again later.')
}

// ---------- helpers ----------
function parseCsv(text) {
  const rows = []
  let row = [], f = '', q = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') { f += '"'; i++ } else q = false
      } else f += c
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

function toCsv(rows, cols) {
  const esc = (v) => {
    const s = v == null ? '' : String(v)
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  return [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n') + '\n'
}

function cloudFromUrl(u) {
  try { return new URL(u).pathname.split('/')[1] || null } catch { return null }
}

// .../upload/<transforms>/v123/folder/name.jpg  ->  folder/name
function publicIdFromUrl(u) {
  try {
    const p = new URL(u).pathname
    const i = p.indexOf('/upload/')
    if (i < 0) return null
    const parts = p.slice(i + 8).split('/')
    const v = parts.findIndex((s) => /^v\d+$/.test(s))
    const rest = (v >= 0 ? parts.slice(v + 1) : parts).join('/')
    return decodeURIComponent(rest).replace(/\.[a-z0-9]{2,5}$/i, '')
  } catch { return null }
}

const ts = (s) => {
  if (!s) return NaN
  const iso = /[zZ]$|[+-]\d\d:\d\d$/.test(s) ? s : s.replace(' ', 'T') + 'Z'
  return Date.parse(iso)
}

async function pool(items, size, fn) {
  const out = new Array(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (next < items.length) {
        const i = next++
        out[i] = await fn(items[i])
      }
    }),
  )
  return out
}

// ---------- modes ----------
async function ping() {
  const u = await api('/usage')
  const keep = ['plan', 'last_updated', 'resources', 'derived_resources', 'storage', 'bandwidth', 'credits', 'transformations']
  const view = Object.fromEntries(keep.filter((k) => u[k] !== undefined).map((k) => [k, u[k]]))
  console.log('ACCOUNT USAGE (check for limits being exceeded):')
  console.log(JSON.stringify(view, null, 2))
}

async function folders() {
  async function walk(path, depth) {
    const d = await api(path ? '/folders/' + path.split('/').map(encodeURIComponent).join('/') : '/folders')
    for (const f of d.folders ?? []) {
      console.log(`${'  '.repeat(depth)}${f.name}  (${f.path})`)
      if (depth < 3) await walk(f.path, depth + 1)
    }
  }
  console.log('FOLDER TREE:')
  await walk('', 0)
}

async function scan() {
  const prefix = opt('prefix', '')
  const items = []
  for (const rt of ['image', 'video']) {
    let cursor
    do {
      const d = await api(`/resources/${rt}/upload`, {
        prefix, max_results: 500, next_cursor: cursor, tags: 'true', context: 'true',
      })
      for (const r of d.resources ?? []) {
        items.push({
          cloud: CLOUD,
          public_id: r.public_id,
          resource_type: r.resource_type,
          format: r.format,
          created_at: r.created_at,
          bytes: r.bytes,
          width: r.width,
          height: r.height,
          tags: (r.tags ?? []).join('|'),
          context: r.context ? JSON.stringify(r.context) : '',
          secure_url: r.secure_url,
        })
      }
      cursor = d.next_cursor
      process.stderr.write(`\r${rt}: ${items.length} assets so far...`)
    } while (cursor)
  }
  process.stderr.write('\n')

  mkdirSync(OUT, { recursive: true })
  writeFileSync(`${OUT}/inventory.json`, JSON.stringify(items, null, 1))
  const cols = ['public_id', 'resource_type', 'format', 'created_at', 'bytes', 'width', 'height', 'tags', 'context', 'secure_url']
  writeFileSync(`${OUT}/inventory.csv`, toCsv(items, cols))

  const byFolder = {}
  const byMonth = {}
  for (const a of items) {
    const folder = a.public_id.split('/').slice(0, -1).slice(0, 2).join('/') || '(root)'
    byFolder[folder] = (byFolder[folder] ?? 0) + 1
    const m = (a.created_at ?? '').slice(0, 7) || 'unknown'
    byMonth[m] = (byMonth[m] ?? 0) + 1
  }
  console.log(`\nSCAN COMPLETE: ${items.length} assets${prefix ? ` under "${prefix}"` : ''}`)
  console.log('By folder:', byFolder)
  console.log('By month uploaded:', Object.fromEntries(Object.entries(byMonth).sort()))
  console.log(`Saved: ${OUT}/inventory.json and inventory.csv`)
  if (items.length === 0) console.log('NO ASSETS FOUND. Try --folders to find the right prefix, or another cloud name.')
  return items
}

async function crossCheck(inv) {
  const expectedCloud = inv[0]?.cloud ?? process.env.CLOUDINARY_CLOUD_NAME ?? null
  const byPid = new Map(inv.map((a) => [a.public_id, a]))
  const backup = opt('backup') ? parseCsv(readFileSync(opt('backup'), 'utf8')) : []

  const checked = backup.map((r) => {
    const pid = publicIdFromUrl(r.url)
    const cloud = cloudFromUrl(r.url)
    let status
    if (!pid) status = 'unparseable_url'
    else if (expectedCloud && cloud && cloud !== expectedCloud) status = 'other_cloud'
    else status = byPid.has(pid) ? 'present' : 'not_in_inventory'
    return { productId: r.productId, url: r.url, public_id: pid, cloud, status, http: '' }
  })

  if (has('verify-urls')) {
    const todo = checked.filter((r) => r.status === 'not_in_inventory' || r.status === 'other_cloud')
    console.log(`HEAD-checking ${todo.length} URLs...`)
    await pool(todo, 5, async (r) => {
      try {
        const res = await fetch(r.url, { method: 'HEAD', redirect: 'follow' })
        r.http = String(res.status)
        if (res.ok) r.status = 'present_via_url'
      } catch { r.http = 'error' }
    })
  }

  const count = (arr, k) => arr.reduce((m, r) => ((m[r[k]] = (m[r[k]] ?? 0) + 1), m), {})
  if (backup.length) {
    console.log('\nBACKUP URLS vs CLOUDINARY:', count(checked, 'status'))
    const perProduct = {}
    for (const r of checked) {
      const p = (perProduct[r.productId] ??= { total: 0, ok: 0 })
      p.total++
      if (r.status === 'present' || r.status === 'present_via_url') p.ok++
    }
    const prods = Object.values(perProduct)
    console.log(
      `Products in backup with images: ${prods.length}; fully recoverable: ${prods.filter((p) => p.ok === p.total).length}; ` +
      `partly: ${prods.filter((p) => p.ok > 0 && p.ok < p.total).length}; none: ${prods.filter((p) => p.ok === 0).length}`,
    )
    mkdirSync(OUT, { recursive: true })
    writeFileSync(`${OUT}/backup-check.csv`, toCsv(checked, ['productId', 'url', 'public_id', 'cloud', 'status', 'http']))
  }

  // Assets in Cloudinary that no backup row points to (likely belong to newer products)
  const referenced = new Set(checked.map((r) => r.public_id).filter(Boolean))
  const unreferenced = inv.filter((a) => !referenced.has(a.public_id))
  if (opt('backup')) {
    mkdirSync(OUT, { recursive: true })
    writeFileSync(`${OUT}/unreferenced-assets.csv`, toCsv(unreferenced, ['public_id', 'resource_type', 'created_at', 'tags', 'context', 'secure_url']))
    console.log(`Assets not referenced by the backup: ${unreferenced.length} (saved to unreferenced-assets.csv)`)
  }

  console.log('cloudinary-asset-check v3-sequential-matching (default window 10 min)')
  if (opt('products')) {
    const products = parseCsv(readFileSync(opt('products'), 'utf8'))
    const windowMs = Number(opt('window-min', '10')) * 60000
    const pool2 = (opt('backup') ? unreferenced : inv)
      .filter((a) => a.resource_type === 'image' && /dhream-market\/products\//.test(a.public_id || a.secure_url || ''))
      .slice()
      .sort((a, b) => ts(a.created_at) - ts(b.created_at))

    const sortedProducts = products
      .map((p) => ({ ...p, _t: ts(p.createdAt) }))
      .filter((p) => !Number.isNaN(p._t))
      .sort((a, b) => a._t - b._t)

    // sequential partitioning: each asset assigned to nearest product in time order
    const assigned = new Map() // productId -> assets[]
    for (const p of sortedProducts) assigned.set(p.id, [])

    // midpoint boundaries between consecutive products
    const mids = sortedProducts.map((p, i) => {
      if (i === sortedProducts.length - 1) return Infinity
      return (p._t + sortedProducts[i + 1]._t) / 2
    })

    let pi = 0
    for (const a of pool2) {
      const t = ts(a.created_at)
      if (Number.isNaN(t)) continue
      // advance product pointer so asset falls in correct partition
      while (pi < sortedProducts.length - 1 && t >= mids[pi]) pi++
      const p = sortedProducts[pi]
      if (!p) continue
      if (Math.abs(t - p._t) > windowMs) continue
      assigned.get(p.id).push(a)
    }

    // build restore rows; skip products with more than 8 matched images
    const rows = []
    let tooManyProducts = 0
    let tooManyImages = 0
    for (const p of sortedProducts) {
      const assets = assigned.get(p.id) || []
      if (assets.length === 0) continue
      if (assets.length > 8) {
        tooManyProducts++
        tooManyImages += assets.length
        continue
      }
      for (const a of assets) {
        rows.push({
          productId: p.id,
          url: a.secure_url,
          createdAt: p.createdAt,
          mediaType: 'image',
          source: 'candidate',
          claims: 1,
        })
      }
    }

    mkdirSync(OUT, { recursive: true })
    // write restore_images.csv directly
    const header = 'productId,url,createdAt,mediaType,source,claims'
    const lines = [header]
    for (const r of rows) {
      const esc = (v) => { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
      lines.push([r.productId, r.url, r.createdAt, r.mediaType, r.source, r.claims].map(esc).join(','))
    }
    writeFileSync(`${OUT}/restore_images.csv`, lines.join('\n') + '\n')

    // also keep product-candidates.csv for reference
    const candRows = sortedProducts.map((p) => {
      const assets = assigned.get(p.id) || []
      return {
        productId: p.id, slug: p.slug, name: p.name, productCreatedAt: p.createdAt,
        candidate_count: assets.length,
        candidate_public_ids: assets.map((a) => a.public_id).join(' | '),
        candidate_urls: assets.map((a) => a.secure_url).join(' | '),
      }
    })
    writeFileSync(
      `${OUT}/product-candidates.csv`,
      toCsv(candRows, ['productId', 'slug', 'name', 'productCreatedAt', 'candidate_count', 'candidate_public_ids', 'candidate_urls']),
    )

    const matchedProducts = candRows.filter((r) => r.candidate_count > 0 && r.candidate_count <= 8).length
    console.log(`Products: ${sortedProducts.length}; matched: ${matchedProducts}; too many (>8): ${tooManyProducts} (${tooManyImages} images skipped)`)
    console.log(`restore_images.csv: ${rows.length} rows ready for dry run`)
  }
}

async function main() {
  if (has('help') || args.length === 0) return console.log(USAGE)
  if (has('ping') || has('folders') || has('scan')) requireEnv()
  if (has('ping')) await ping()
  if (has('folders')) await folders()
  let inv
  if (has('scan')) inv = await scan()
  else if (opt('inventory')) inv = JSON.parse(readFileSync(opt('inventory'), 'utf8'))
  if (inv && (opt('backup') || opt('products'))) await crossCheck(inv)
}

main().catch((e) => {
  console.error('FAILED:', e.message)
  process.exit(1)
})
