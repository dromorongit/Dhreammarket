# Chloe support core — private preview mode

## Overview

`SUPPORT_CORE_MODE` replaces `SUPPORT_CORE_ENABLED` and controls whether Chloe
and the support-core API routes are available on the website.

| Value | Meaning |
|-------|---------|
| `off` (default, missing, or invalid) | Support core is unavailable: Chloe is hidden and every support-core route returns 404. |
| `preview` | Support core is available only to a tester who presents a valid preview cookie. Everyone else gets today's widget and 404. |
| `on` | Support core is fully available without a cookie. |

## Environment variables

All server-side only; never expose these to the browser.

```
SUPPORT_CORE_MODE="off"               # off | preview | on
SUPPORT_CORE_PREVIEW_KEY_HASH=""      # SHA-256 (hex) of the preview key
SUPPORT_CORE_PREVIEW_SECRET=""        # secret used to sign the preview cookie
```

## Preview flow

1. When `SUPPORT_CORE_MODE=preview`, a tester opens `/support-preview` and submits
   the preview key by POST to `/api/support-preview/key`.
2. The key's SHA-256 is compared in constant time against
   `SUPPORT_CORE_PREVIEW_KEY_HASH`. The key is never placed in a URL or logged.
3. Key attempts are rate limited per IP.
4. On a match, an expiring, signed, HttpOnly, Secure cookie
   (`support_core_preview`) is set and the tester is redirected to the homepage.
5. Chloe and every support-core route then work only while that cookie is valid.
   Forged or expired cookies are rejected (404). Without the cookie, visitors get
   today's widget and support-core routes return 404.

## Deploy behavior

The `build` script runs `prisma generate` (code generation only) and `next build`.
It does **not** run a Prisma migration, `db:push`, or `db:seed`.

The `start` script runs the server only; it does not run a migration, `db:push`,
or `db:seed`.

Per `docs/railway-deploy.md`, migrations must run as Railway's **Pre-deploy
Command** (`npm run migrate:deploy`, i.e. `prisma migrate deploy`) and that
command MUST be configured before deploying. A deploy otherwise applies no
migration, push, or seed.
