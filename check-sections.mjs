import { readFileSync } from 'node:fs'
const r = JSON.parse(readFileSync('backups/HomepageSectionProduct.json', 'utf8'))
const rows = Array.isArray(r) ? r : r.data
console.log('rows:', rows.length, 'fields:', Object.keys(rows[0]))
const by = {}
for (const x of rows) by[x.sectionId] = (by[x.sectionId] ?? 0) + 1
console.log(by)
