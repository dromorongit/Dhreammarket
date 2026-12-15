# Launch flags

Defaults are off so nothing changes until configured. For launch, use the Recommended launch values section.

## TRUST_PROFILE_ENABLED

- Source: `lib/feature-flags.ts:77-81` (`isTrustProfileEnabled()`)
- Default: `false` (unset or `null` → `false`)
- Accepted values: only `true` (case-insensitive, trimmed) is truthy. `false`, `yes`, `1`, empty, garbage → `false`.
- Declared in `.env.example:20` as `"false"`; dev `.env:34` overrides to `"true"`.
- Safe production value: `false`
- What breaks if off: `GET /api/trust/sellers/<id>` returns 404; `/vendor/<slug>/trust` returns 404 (notFound); zero DB calls; trust metrics are not shown on vendor pages.

## PAYOUT_LEDGER_MODE

- Source: `lib/feature-flags.ts:50-59` (`getPayoutLedgerMode()`); type `PayoutLedgerMode = 'off' | 'compare' | 'enforce'`
- Default: `off` (unset or `null` → `'off'`)
- Accepted values: `compare` → compare, `enforce` → enforce, everything else → `off` (case-insensitive, trimmed).
- Not declared in `.env` or `.env.example`.
- Safe production value: `off`
- What breaks if off: production payout behaviour is byte-for-byte unchanged — no new queries, no `$transaction`, no new balance logic. (Shadow: `compare` — old logic decides, new balance computed alongside and logged. Enforce: `enforce` — new balance decides; rejects above available with 400 + `availableEarnings`.)
- Related flag: `PAYOUT_HOLD_DAYS` default `7` (range 0–90; invalid falls back to 7 with a one-time warning).

## RETURNS_FLOW_ENABLED

- Source: `lib/feature-flags.ts:1-5` (`isReturnsFlowEnabled()`); re-exported by `lib/returns/config.ts:1`
- Default: `false` (unset or `null` → `false`)
- Accepted values: only `true` (case-insensitive, trimmed) is truthy. `false`, `yes`, `1`, empty, garbage → `false`.
- Not declared in `.env` or `.env.example`.
- Safe production value: `false`
- What breaks if off: returns routes return 404 with no DB access; returns/disputes flow is disabled.

## BUSINESS_DAY_RETURN_REVIEW_ENABLED

- Source: `lib/feature-flags.ts:119-123` (`isBusinessDayReturnReviewEnabled()`)
- Default: `false` (unset or `null` → `false`)
- Accepted values: only `true` (case-insensitive, trimmed) is truthy. `false`, `yes`, `1`, empty, garbage → `false`.
- Declared in `.env.example` as `"false"`.
- Safe production value: `false`
- Effect: when `true`, `POST /api/cron/return-review-overdue` escalates PENDING return requests whose `escalationDeadline` has passed (post-cutover orders only) to `ESCALATED`, and notifies SUPER_ADMINs and affected vendors. When `false`, the cron route returns `skipped: 'flag_off'` and no overdue returns are escalated.
- What breaks if off: missed vendor response deadlines are not escalated; the return-review-overdue cron is a no-op.

## OVERDUE_ORDERS_ENABLED

- Source: `lib/feature-flags.ts` (`isOverdueOrdersEnabled()`)
- Default: `false` (unset or `null` → `false`)
- Accepted values: only `true` (case-insensitive, trimmed) is truthy. `false`, `yes`, `1`, empty, garbage → `false`.
- Declared in `.env.example` as `"false"`.
- Safe production value: `false`
- Effect: when `true`, `POST /api/cron/overdue-orders` finds ONLINE orders whose `slaDeadline` has passed and that are not yet shipped/delivered/cancelled, notifies the vendor and all SUPER_ADMINs, and records an SLA-breach audit entry per order (reason `breach`). Idempotent: orders already marked as breached are skipped. Does not auto-cancel or refund. When `false`, the cron route returns `skipped: 'flag_off'`.
- What breaks if off: overdue order SLA breaches are not detected or flagged; no notifications or audit records are created.

## Recommended launch values

- `TRUST_PROFILE_ENABLED=true` — enable seller trust metrics and `/api/trust/sellers/[storeId]`.
- `RETURNS_FLOW_ENABLED=true` — enable the returns/disputes flow.
- `PAYOUT_LEDGER_MODE=compare` — run payout ledger in compare shadow mode first; review compare logs, then switch to `PAYOUT_LEDGER_MODE=enforce`.
- `BUSINESS_DAY_RETURN_REVIEW_ENABLED=true` — enable escalation of overdue vendor return reviews via the return-review-overdue cron.
- `OVERDUE_ORDERS_ENABLED=true` — enable detection of orders past their SLA deadline; notifies vendor and SUPER_ADMINs and records an SLA-breach audit entry per order (no auto-cancel/refund).

## How defaults are read

All three readers follow the same pattern: read `process.env.<KEY>`, return the default when unset/null/empty, otherwise compare trimmed/lowercased value against `'true'` (boolean flags) or the allowed mode set (tri-state flag). No defaults are changed by this doc.
