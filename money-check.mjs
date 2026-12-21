#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'

const args = process.argv.slice(2)
const cmd = args[0]
const rest = args.slice(1)

function opt(n, d) {
  const a = rest.find((x) => x.startsWith(`--${n}=`))
  return a ? a.slice(n.length + 3) : d
}
function has(n) { return rest.includes(`--${n}`) }

function parseJsonFile(p) {
  const raw = JSON.parse(readFileSync(p, 'utf8'))
  return Array.isArray(raw) ? raw : (raw.data ?? raw.rows ?? raw.records ?? [])
}

function parseCsv(text) {
  const rows = []; let row = [], f = '', q = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (q) { if (c === '"') { if (text[i+1] === '"') { f += '"'; i++ } else q = false } else f += c }
    else if (c === '"') q = true
    else if (c === ',') { row.push(f); f = '' }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i+1] === '\n') i++; row.push(f); f = ''; rows.push(row); row = [] }
    else f += c
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row) }
  const clean = rows.filter(r => r.length > 1 || r[0] !== '')
  const [head, ...body] = clean
  if (!head) return { headers: [], rows: [] }
  return { headers: head.map(h => h.trim()), rows: body.map(r => Object.fromEntries(head.map((h,i) => [h.trim(), r[i] ?? '']))) }
}

const TOKENISH = /(auth|token|secret|card|cvv|pan|pin|password|key)/i

function summarizeFile(file) {
  const rows = parseJsonFile(file)
  console.log(`\n=== ${file} (${rows.length} rows) ===`)
  if (rows.length === 0) return
  const keys = Object.keys(rows[0])
  // status mix
  const statusKey = keys.find(k => /^status$/i.test(k))
  if (statusKey) {
    const mix = {}
    for (const r of rows) mix[r[statusKey]] = (mix[r[statusKey]] ?? 0) + 1
    console.log('status mix:', mix)
  }
  // totals by currency
  const amountKey = keys.find(k => /amount/i.test(k))
  const currencyKey = keys.find(k => /currency/i.test(k))
  if (amountKey && currencyKey) {
    const totals = {}
    for (const r of rows) {
      const cur = r[currencyKey] ?? '?'
      totals[cur] = (totals[cur] ?? 0) + Number(r[amountKey] || 0)
    }
    console.log('totals by currency:', totals)
  }
  // subscriptions ended already
  const endKey = keys.find(k => /periodend|enddate|expires/i.test(k))
  if (endKey) {
    const now = Date.now()
    const ended = rows.filter(r => r[endKey] && new Date(r[endKey]).getTime() < now).length
    console.log('rows with end date in the past:', ended)
  }
  // plan mix (for subscriptions)
  const planKey = keys.find(k => /^planId$/i.test(k))
  if (planKey) {
    const planNames = {}
    try {
      const plans = parseJsonFile('backups/subscriptionplan.json')
      for (const p of plans) planNames[p.id] = p.name
    } catch {}
    const mix = {}
    for (const r of rows) {
      const name = planNames[r[planKey]] ?? r[planKey]
      mix[name] = (mix[name] ?? 0) + 1
    }
    console.log('plan mix:', mix)
  }
  // totals by status (count + totalPaid)
  if (statusKey) {
    const paidKey = keys.find(k => /^totalPaid$/i.test(k))
    if (paidKey) {
      const byStatus = {}
      for (const r of rows) {
        const s = r[statusKey]
        byStatus[s] = byStatus[s] || { count: 0, totalPaid: 0 }
        byStatus[s].count++
        byStatus[s].totalPaid += Number(r[paidKey] || 0)
      }
      console.log('totals by status:', byStatus)
    }
  }
  const warnKeys = keys.filter(k => TOKENISH.test(k))
  if (warnKeys.length) console.log('WARNING: token-ish fields present:', warnKeys)
  // sample value scan
  for (const k of keys) {
    const sample = rows.find(r => r[k] != null)?.[k]
    if (typeof sample === 'string' && /^(auth_|sk_|pk_)/.test(sample)) {
      console.log(`WARNING: field ${k} sample looks like a secret/token`)
    }
  }
}

if (cmd === 'summary') {
  for (const f of rest) summarizeFile(f)
  process.exit(0)
}

if (cmd === 'reconcile') {
  const file = opt('file')
  const refField = opt('ref-field')
  const amountField = opt('amount-field')
  const paystackFile = opt('paystack')
  const divisor = Number(opt('divisor', '1'))
  const psRefField = opt('paystack-ref-field', 'reference')
  const psAmountField = opt('paystack-amount-field', 'amount')
  if (!file || !refField || !amountField || !paystackFile) {
    console.error('Usage: reconcile --file=... --ref-field=... --amount-field=... --paystack=paystack.csv [--divisor=100]')
    process.exit(1)
  }
  const rows = parseJsonFile(file)
  const ps = parseCsv(readFileSync(paystackFile, 'utf8'))
  const byRef = new Map()
  for (const r of ps.rows) {
    const ref = r[psRefField] ?? r['Reference'] ?? r['reference']
    if (ref) byRef.set(String(ref).trim(), r)
  }
  const matched = [], missingInPs = [], mismatched = []
  const dbRefs = new Set()
  for (const r of rows) {
    const ref = r[refField]
    if (ref == null) continue
    dbRefs.add(String(ref).trim())
    const psr = byRef.get(String(ref).trim())
    if (!psr) { missingInPs.push(r); continue }
    const dbAmt = Number(r[amountField])
    const psAmt = Number(psr[psAmountField] ?? psr['Amount'] ?? psr['amount']) / (divisor || 1)
    if (Math.abs(dbAmt - psAmt) < 0.005) matched.push({ ref, dbAmt, psAmt })
    else mismatched.push({ ref, dbAmt, psAmt })
  }
  const inPsNotDb = ps.rows.filter(r => {
    const ref = r[psRefField] ?? r['Reference'] ?? r['reference']
    return ref && !dbRefs.has(String(ref).trim())
  })
  console.log(`Matched: ${matched.length}`)
  console.log(`In backup but not in Paystack: ${missingInPs.length}`)
  console.log(`In Paystack but not in database: ${inPsNotDb.length}`)
  console.log(`Amount mismatches: ${mismatched.length}`)
  mkdirSync('recovery-output', { recursive: true })
  const out = `recovery-output/reconcile-${Date.now()}.json`
  writeFileSync(out, JSON.stringify({ matched, missingInPs, inPsNotDb, mismatched }, null, 2))
  console.log('Detail written to', out, '(keep private)')
  process.exit(0)
}

console.error('Usage: money-check.mjs summary <file...>  |  money-check.mjs reconcile --file=... --ref-field=... --amount-field=... --paystack=...')
process.exit(1)
EOF
