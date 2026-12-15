# Cron setup

The scheduled jobs are exposed as POST routes protected by `CRON_SECRET`:

| Cron expression | Route | Description |
|-----------------|-------|-------------|
| `0 */6 * * *` | `POST ${APP_URL}/api/cron/low-stock-alerts` | Low stock alerts |
| `0 * * * *` | `POST ${APP_URL}/api/cron/daily-sales-summary` | Daily sales summary (gates on 19:00 Accra) |
| `*/5 * * * *` | `POST ${APP_URL}/api/cron/release-expired-reservations` | Release expired reservations |
| `0 * * * *` | `POST ${APP_URL}/api/cron/return-review-overdue` | Return review overdue |
| `0 * * * *` | `POST ${APP_URL}/api/cron/overdue-orders` | Overdue orders SLA breach |

Required env vars:

| Var | Purpose |
|-----|---------|
| `APP_URL` | Base URL of the deployed app, e.g. `https://<app>.up.railway.app` |
| `CRON_SECRET` | Secret shared between the cron scheduler and the app |
| `BUSINESS_DAY_RETURN_REVIEW_ENABLED` | Gate for `return-review-overdue` (set `true` to enable) |
| `OVERDUE_ORDERS_ENABLED` | Gate for `overdue-orders` (set `true` to enable) |

Each request must include the header `Authorization: Bearer $CRON_SECRET`.

No schema changes are required. Do not touch checkout or existing webhook routes.

## Release expired reservations (separate cron service)

Run `release-expired-reservations` from a separate cron service every 5 minutes (`*/5 * * * *`) using curl against the deployed app:

```bash
# Every 5 minutes
curl -X POST "$APP_URL/api/cron/release-expired-reservations" \
  -H "Authorization: Bearer $CRON_SECRET"
```

Set `CRON_SECRET` in the Railway environment variables. The cron service must pass it in the `Authorization` header.

## Other jobs (Railway cron dashboard)

Add one cron job per route in the Railway dashboard, pointing at your deployed app:

| Cron expression | Route | Description |
|-----------------|-------|-------------|
| `0 */6 * * *` | `${APP_URL}/api/cron/low-stock-alerts` | Low stock alerts |
| `0 * * * *` | `${APP_URL}/api/cron/daily-sales-summary` | Daily sales summary |
| `*/5 * * * *` | `${APP_URL}/api/cron/release-expired-reservations` | Release expired reservations |
| `0 * * * *` | `${APP_URL}/api/cron/return-review-overdue` | Return review overdue |
| `0 * * * *` | `${APP_URL}/api/cron/overdue-orders` | Overdue orders SLA breach |

Set `CRON_SECRET` in the Railway environment variables and pass it in the `Authorization` header (Railway cron supports custom headers). Set `BUSINESS_DAY_RETURN_REVIEW_ENABLED=true` and `OVERDUE_ORDERS_ENABLED=true` to enable the return-review-overdue and overdue-orders routes respectively.

## External cron (curl example)

```bash
CRON_SECRET="your-secret-here"
APP_URL="https://<app>.up.railway.app"

# Low stock alerts — every 6 hours
curl -X POST "$APP_URL/api/cron/low-stock-alerts" \
  -H "Authorization: Bearer $CRON_SECRET"

# Daily sales summary — hourly (route gates on 19:00 Accra)
curl -X POST "$APP_URL/api/cron/daily-sales-summary" \
  -H "Authorization: Bearer $CRON_SECRET"

# Release expired reservations — every 5 minutes
curl -X POST "$APP_URL/api/cron/release-expired-reservations" \
  -H "Authorization: Bearer $CRON_SECRET"

# Return review overdue — hourly
curl -X POST "$APP_URL/api/cron/return-review-overdue" \
  -H "Authorization: Bearer $CRON_SECRET"

# Overdue orders SLA breach — hourly
curl -X POST "$APP_URL/api/cron/overdue-orders" \
  -H "Authorization: Bearer $CRON_SECRET"
```

## Notes

- `low-stock-alerts` runs fully on each invocation.
- `daily-sales-summary` runs hourly but only sends at 19:00 Accra time (route-side gate).
- `release-expired-reservations` releases reservations older than 30 minutes.
- `return-review-overdue` runs hourly but is skipped unless `BUSINESS_DAY_RETURN_REVIEW_ENABLED=true`.
- `overdue-orders` runs hourly but is skipped unless `OVERDUE_ORDERS_ENABLED=true`.
