# Dhream Market AI Support — Site Integration Design

**Date:** 2026-12-01  
**Status:** Implemented (API side)  
**Scope:** Wire the Dhream Market Next.js site into the support AI API (`/ai-support/*`) so a trusted site server can open public-role support sessions without an invite code.

## 1. Sessions: trusted site server opens public-role sessions (no invite)

`POST /ai-support/sessions` accepts optional `invite_code`. Server-to-server creation uses a shared secret; the database schema is unchanged.

- The site server holds `S2S_SHARED_SECRET`. The API stores only sha256 hex hashes in `S2S_SHARED_SECRET_HASHES` (comma-separated, lowercase 64-char hex; validated at startup). Plaintext secrets are never written to DB or logs.
- The site server calls `POST /ai-support/sessions` with header `X-S2S-Secret: <shared secret>` and body `{}` (no `invite_code`, no `user_ref`). No invite code may accompany an S2S request.
- The API compares `sha256(received secret)` to configured hashes using a constant-time compare. Missing, malformed, or mismatched header with no valid invite returns a generic `403 { error: "forbidden", requestId }`, counted like other failed session attempts.
- On success the API inserts `role='public'`, no `pilot_participant_id`, no invite reference. **The S2S path can only ever create the public role.** It is subject to the per-IP session-creation rate limit.
- When `S2S_SHARED_SECRET_HASHES` is configured, a request with no valid S2S secret and no invite returns generic 403 (no invite form flow). When S2S hashes are not configured, anonymous session creation without invite remains allowed unless `PILOT_REQUIRE_INVITE=true`.

**Env variables (no values):**
- `S2S_SHARED_SECRET` — site-server side only
- `S2S_SHARED_SECRET_HASHES` — API side only, comma-separated sha256 hex digests (supports rotation)

## 2. Rate limiting: real visitor IP, trusted only with a valid proxy secret

`clientIp` uses a request-scoped effective IP set by the `onRequest` hook.

- The edge/proxy holds `PROXY_SECRET`; API stores `PROXY_SECRET_HASHES` (comma-separated sha256 hex; validated at startup). The proxy forwards real visitor IP in `X-Forwarded-For` with `X-Proxy-Secret: <proxy secret>`.
- If `X-Proxy-Secret` validates against `PROXY_SECRET_HASHES` (constant-time compare), the first `X-Forwarded-For` hop is used as `req.effectiveIp` for per-IP request, invite-failure, and session-creation buckets and audit logging.
- If the header is missing or invalid, `X-Forwarded-For` is ignored entirely; IP falls back to `req.ip` (direct TCP peer). A client cannot influence its rate-limit bucket by forging `X-Forwarded-For`.
- Secrets are compared by hash and never logged. When proxy hashes are absent, proxy forwarding is disabled and `req.ip` is always used.

**Env variables (no values):**
- `PROXY_SECRET` — site edge/proxy side only
- `PROXY_SECRET_HASHES` — API side only, comma-separated sha256 hex digests

**Headers:** `X-Proxy-Secret` (validation), `X-Forwarded-For` (conditionally trusted), `X-S2S-Secret` (session creation).

## 3. Widget changes (`src/widget/ai-support-widget.ts`)

Configuration-only; no new user flows. (Widget implementation tracked separately from this API change.)

- Configurable API base/paths: `data-api`, `data-path-sessions`, `data-path-chat`, `data-path-handoff`.
- Anonymous mode: `data-anonymous` suppresses invite form; 403 on session creation goes to human-contact screen.
- Contacts from server config only; widget never hardcodes contact values. Missing server contacts render labels without invented values.
- `data-lang` and `data-allowlist` unchanged.

## 4. Handoff: ticket creation and contacts without free text

`POST /ai-support/handoff` returns `201 { ticket_id, contacts }`. Contacts are read from `config/public-contacts.json`, never from request body.

- Contact payload includes `email`, `phones`, and `whatsapp`. `hours` is included only when present in config; omitted otherwise.
- The widget sends a fixed server-chosen reason (`user requested human support`) — never user free text. `summary` is not sent by the widget.
- On success, site displays `ticket_id` and renders returned contacts. On failure/network/503, widget falls back to human-contact screen using last server contacts or labels without invented values.

## 5. Failure behaviour: Railway down -> human-contact screen, never an error

- `/ready` returns 503 when DB or audience enforcement is unavailable. Chat endpoints return 503 on maintenance/audience enforcement unavailable.
- `POST /ai-support/sessions` returns `503 { error: "audience_enforcement_unavailable", requestId }` when audience enforcement is unavailable, matching chat fail-closed behavior.
- Widget treats session-create failure (503, network, timeout, or 403 in anonymous mode) and chat failure identically: human-contact screen, no terminal error state, no stack trace/status code surfaced to visitor.
- Retry never leads to an error view; repeated failure stays on human-contact screen.
- If widget cannot reach server, show contact labels without invented values.

## Implemented API changes (this task)

1. **Config:** Added optional `S2S_SHARED_SECRET_HASHES` and `PROXY_SECRET_HASHES` (comma-separated sha256 hex lists). Format validated at startup; invalid format fails config parse.
2. **S2S session creation:** `POST /ai-support/sessions` accepts valid `X-S2S-Secret` to create a public session with no invite. Invalid/missing secret with no invite returns generic 403 when S2S is configured. Invite code with valid S2S secret is rejected. S2S path can only create `role='public'`.
3. **Trusted client IP:** First `X-Forwarded-For` hop used only when `X-Proxy-Secret` validates against configured hash(es). Otherwise `X-Forwarded-For` ignored; `req.ip` used.
4. **Sessions 503 on enforcement unavailable:** `POST /ai-support/sessions` returns 503 when audience enforcement is unavailable, matching chat.
5. **Handoff contacts:** Response includes `whatsapp` from `config/public-contacts.json`; `hours` omitted unless config has it.

## Open questions

1. `S2S_SHARED_SECRET` distribution and rotation (Vercel/Railway env vars, secret manager).
2. Proxy topology and production real-IP header.
3. Canonical contacts source of truth (config file vs env).
4. Ticket email notification owner/template.
5. sessionStorage vs HttpOnly cookie for anonymous public sessions.
6. Exact rate-limit values behind shared proxy.
