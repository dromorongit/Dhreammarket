# Dhream Market AI Support — Website Proxy API Contract

**Source of truth:** `src/modules/support-ai/api/server.ts` (Fastify app, `buildApp()`), `api/auth.ts`, `api/config.ts`, `api/rate-limit.ts`, `api/pilot.ts`, `api/audit.ts`, `api/db.ts`.
**Design reference:** `docs/ai-support/design/site-integration.md`.
**Audience:** operators of the trusted website proxy that calls `/ai-support/*` on behalf of visitors.

No secret values are recorded here. All `*_HASHES` variables store only hashes.

---

## Base layer (all endpoints)

Application: Fastify, `bodyLimit: 4096`, `trustProxy: 1` (hop count, not boolean), `genReqId: randomUUID()` (`server.ts:145-150`).
Every response carries a `requestId` equal to `req.id` (a UUID) (`server.ts:148`).

**Request ID + logging hook** — logs `{ reqId, method, url, ip }`; no request bodies logged (`server.ts:203-205`).
**Effective IP** — `req.effectiveIp` decorated (`server.ts:152`); `clientIp(req)` returns `req.effectiveIp || req.ip || 'unknown'` (`server.ts:84-86`).

**Security headers** (every response): `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` (`server.ts:171-173`).
**CORS** (strict allowlist): origin echoed as `Access-Control-Allow-Origin` only when present in `ALLOWED_ORIGINS`, plus `Vary: Origin` (`server.ts:189-194`). OPTIONS preflight → `204` with `Access-Control-Allow-Methods` and `Access-Control-Allow-Headers: Content-Type,Authorization,X-API-Key,X-Session-Token` (`server.ts:195-199`).

**Central error handler**: Fastify client errors (4xx) keep status and return `{ error: 'client_error', requestId }`; everything else → `500 { error: 'internal_error', requestId }` (`server.ts:898-907`).

**Database**: PostgreSQL via `pg` Pool, `APP_DATABASE_URL` (`api/db.ts:1-15`). Schema unchanged by S2S/proxy/handoff (secrets are env/hash config only).

---

## Shared headers

| Header | Role | Source |
|--------|------|--------|
| `X-S2S-Secret` | server-to-server shared secret for session creation | `server.ts:161` |
| `X-Proxy-Secret` | proxy secret that conditions trust of `X-Forwarded-For` | `server.ts:176` |
| `X-Forwarded-For` | real visitor IP; first hop trusted only if `X-Proxy-Secret` valid | `server.ts:183` |
| `X-API-Key` | admin / support_agent API key auth | `server.ts:217` |
| `Authorization: Bearer <token>` or `X-Session-Token` | bearer/session token auth | `server.ts:226-229` |
| `Content-Type: application/json` | request body | implied by JSON body parse |

**Trusted client IP** (`server.ts:176-188`): if `X-Proxy-Secret` is present, `PROXY_SECRET_HASHES` is non-empty, and `secretMatchesHashes(proxySecret, ...)`, then the first `X-Forwarded-For` hop is used **only if** it parses as an IP (`isIP !== 0`); otherwise `req.ip`. If proxy secret missing/invalid or `PROXY_SECRET_HASHES` empty, `X-Forwarded-For` is ignored entirely and `req.ip` is used. A client cannot influence its rate-limit bucket by forging `X-Forwarded-For`. Secrets compared by hash, never logged.

**Auth resolution** (preHandler, `server.ts:212-260`):
- `X-API-Key` → `resolveApiKeyRole` → role `admin` or `support_agent`; invalid key → `401 { error: 'unauthorized', requestId }`.
- Bearer token / `X-Session-Token` → `hashToken(pepper, token)` lookup in `chat_sessions`; expired sessions ignored; role from `pilot_role ?? row.role ?? 'public'`; sets `authSessionId`, `authUserId`; updates `last_seen_at`.
- Default role `public`, `authSessionId = null`, `authUserId = null`.
- Per-IP request limit (`rateLimitOk(ip, sessionId)`) then per-session limit; exceeded → `429 { error: 'rate_limited', requestId }`.

---

## Hash format of the `*_HASHES` variables

`config.ts:14-15`: `S2S_SHARED_SECRET_HASHES` and `PROXY_SECRET_HASHES` default to `''`.
`config.ts:29-31` `isSha256HexList`: value split on `,`, trimmed, empty filtered; every entry must match `/^[0-9a-f]{64}$/` (lowercase 64-char hex). Startup refine (`config.ts:37-43`) fails config parse if either list is malformed.
`config.ts:33-35` `secretHashes(value)`: split/trim/filter → `string[]`.
`auth.ts:33-39` `secretMatchesHashes(secret, storedHashes)`: computes `sha256(secret).digest('hex')`, constant-time `timingSafeEqual` against each stored hash after `Buffer.from(hex)` length check. Returns true on first match.

Effect: plaintext `S2S_SHARED_SECRET` / `PROXY_SECRET` are never stored or logged; only sha256 digests.

---

## Rate limits

`api/rate-limit.ts` (in-memory buckets, window 60s unless noted):

| Bucket | Function | Limit (default) | Window | Used by |
|--------|----------|-----------------|--------|---------|
| per-IP request | `rateLimitOk` → `take(ipBuckets, ip, ...)` | `RATE_LIMIT_IP` = 60 | 60s | all endpoints (preHandler) |
| per-session request | `rateLimitOk` → `take(sessionBuckets, sessionId, ...)` | `RATE_LIMIT_SESSION` = 30 | 60s | all authenticated endpoints |
| per-IP invite failure | `inviteRateLimitOk(ip)` | `INVITE_FAIL_LIMIT_PER_10MIN` = 5 | 600s (10 min) | invalid/missing invite attempts |
| per-IP session creation | `sessionCreateRateLimitOk(ip)` | `SESSION_CREATE_LIMIT_PER_10MIN` = 100 | 600s (10 min) | successful session creation |

`rateLimitOk` checks IP bucket first, then session bucket if `sessionId` non-null (`rate-limit.ts:25-30`). Exceeded → `429 { error: 'rate_limited', requestId }`.

---

## POST /ai-support/sessions — create session

`server.ts:294-399`. Preconditions: audience enforcement applied (`server.ts:296-299` → `503 { error: 'audience_enforcement_unavailable', requestId }` when not).

**Request schema** (zod, `server.ts:301-304`):
```json
{ "invite_code": "string (optional)", "user_ref": "string (optional)" }
```
Invalid → `400 { error: 'invalid_payload', details, requestId }`.

**Auth / S2S** (`isValidS2SSecret`, `server.ts:160-167`): valid only if `X-S2S-Secret` present AND `S2S_SHARED_SECRET_HASHES.length > 0` AND `secretMatchesHashes(secret, secretHashes(...))`.

**Anonymous S2S / invite rules:**
1. Valid S2S secret:
   - `invite_code !== undefined` → `403 { error: 'forbidden', requestId }` (invite never allowed with S2S) (`server.ts:317-321`).
   - else `sessionCreateRateLimitOk(ip)` else `429` (`server.ts:322-326`).
   - insert `chat_sessions` with `role='public'`, `user_ref`, `pilot_participant_id=null`, expires in 24h → `201 { session_id, session_token, expires_at }` (`server.ts:327-340`).
   - S2S path can **only** create `role='public'`; subject to per-IP session-creation rate limit.
2. No valid S2S secret:
   - `invite_code !== undefined` OR `PILOT_REQUIRE_INVITE === 'true'` (`isPilotRequireInvite`, `pilot.ts:47-48`):
     - missing/empty `invite_code` → invite-failure attempt: `inviteRateLimitOk(ip)` else `429`; then `403 forbidden` (`server.ts:346-355`).
     - `validateInviteCode(invite_code)` → HMAC-sha256(pepper, code) vs `pilot_participants.code_hash` (`pilot.ts:41-45`); not found or `status !== 'active'` → invite-failure: `inviteRateLimitOk(ip)` else `429`; then `403 forbidden` (`server.ts:357-368`).
   - else if `S2S_SHARED_SECRET_HASHES.length > 0` (S2S configured, no valid secret, no invite) → `403 { error: 'forbidden', requestId }` (no invite form flow) (`server.ts:369-375`).
   - else (no S2S configured, no invite required) → anonymous creation allowed: `sessionCreateRateLimitOk(ip)` else `429`; insert with `role='public'`, `pilot_participant_id = participant?.id ?? null` → `201` (`server.ts:380-398`).

**Response 201:**
```json
{ "session_id": "<uuid>", "session_token": "<base64url token>", "expires_at": "<ISO string>" }
```
Session token returned in plaintext once (caller stores it); stored as `sha256(pepper + ':' + token)` (`auth.ts:12-17`, `server.ts:327-329`).

---

## POST /ai-support/chat — send message / get answer

`server.ts:402-608`. Preconditions (preHandler hook, `server.ts:263-274`): `503 { error: 'audience_enforcement_unavailable', requestId }` if `!audienceEnforcementApplied`; `503 { error: 'maintenance', requestId }` if feature flag `ai_support_enabled` false or `ai_support_kill_switch` true (`api/flags.ts`).

**Request schema** (`server.ts:403-407`):
```json
{ "session_id": "uuid (optional)", "message": "string min 1 max 4000", "conversation_id": "string (optional)" }
```
Invalid → `400 { error: 'invalid_payload', details, requestId }`.

**Auth:** requires `authSessionId` else `401 { error: 'unauthorized', requestId }` (`server.ts:416-419`). If `body.session_id` set and differs from `authSessionId` → `404 { error: 'not_found', requestId }` (`server.ts:420-423`).

**Processing:**
- redacts `body.message` for storage (`redact`, `server.ts:427-428`).
- inserts `chat_messages(session_id, role='user', content_redacted)` → `messageId` (`server.ts:431-435`).
- retrieval + generation + validation via `handleSupportMessage(...)` (`server.ts:535`); on any error → safe fallback `{ action: 'ESCALATE', message: 'safe fallback', reasonCode: 'SYSTEM_ERROR' }` (`server.ts:536-538`).
- audit write via `writeAudit` (`server.ts:503-518`); if audit fails → `ESCALATE` safe fallback (`server.ts:541-543`).
- persists `retrieval_events` only when retriever invoked (`server.ts:548-565`); `unanswered_questions` row for non-answer with retrieval/low confidence/unresolved/clarify (`server.ts:568-585`).

**Response 200:**
```json
{
  "action": "ANSWER|ESCALATE|REFUSE|CLARIFY|ERROR",
  "message": "string",
  "reasonCode": "string",
  "traceId": "uuid",
  "escalationTag": "string|null",
  "sources": [{ "chunk_id": "...", "title": "..." }],        // only when action === 'ANSWER'
  "source_titles": ["..."],                                   // only when action === 'ANSWER'
  "suggested_answer": "...",                                  // between thresholds, when candidate offered
  "suggested_source": { "chunk_id": "...", "title": "..." },
  "candidate": { "chunk_id": "...", "title": "..." }
}
```

**Escalation port** (chat): inserts `support_tickets(session_id, message_id, tag, queue_category, priority, template_id, status='open', participant_label)` returning `id` (`server.ts:489-500`).

---

## POST /ai-support/confirm — confirm a CLARIFY candidate

`server.ts:617-699`.

**Request schema** (`server.ts:618-622`):
```json
{ "message_id": "uuid", "chunk_id": "uuid" }
```
Invalid → `400 { error: 'invalid_payload', requestId }`.
Requires `authSessionId` else `401 { error: 'unauthorized', requestId }` (`server.ts:627-631`).

**Checks (all failures return generic `404 { error: 'not_found', requestId }`, never revealing which check failed):**
1. `message_id` belongs to `authSessionId` in `chat_messages` (`server.ts:636-640`).
2. `chunk_id` was among that message's retrieved candidates (latest `retrieval_events` row for `message_id`, `retrieved_chunk_ids` includes `chunk_id`) (`server.ts:643-656`).
3. chunk still published, in date, not deleted, has `answer_text`, audience matches `PUBLIC_SESSION_AUDIENCES` (`confirmChunkSql`, `server.ts:659-675`).
4. detected intent not in `HIGH_RISK_INTENT_IDS` (`server.ts:678-682`).

**Success:** increments `confirmationResolvedCount`; audit `state: 'CONFIRM'`; `200 { action: 'CONFIRM', text, sources, chunk_id, title }` (`server.ts:685-698`).

---

## POST /ai-support/feedback — message feedback

`server.ts:702-729`.

**Request schema** (`server.ts:703-707`):
```json
{ "message_id": "uuid", "helpful": "boolean", "reason": "string max 500 (optional)" }
```
Invalid → `400 { error: 'invalid_payload', requestId }`.
Requires `authSessionId` else `401 { error: 'unauthorized', requestId }` (`server.ts:713-717`).
`message_id` must belong to `authSessionId` else `404 { error: 'not_found', requestId }` (`server.ts:719-723`).

**Action:** inserts `feedback(session_id, message_id, helpful, reason)`; `200 { ok: true }` (`server.ts:724-728`).

---

## POST /ai-support/handoff — create human-support ticket + contacts

`server.ts:732-783`.

**Request schema** (`server.ts:733-737`):
```json
{ "session_id": "uuid (optional)", "reason": "string min 1 max 500 (required)", "summary": "string max 2000 (optional)" }
```
Invalid → `400 { error: 'invalid_payload', requestId }`.
Requires `authSessionId` else `401 { error: 'unauthorized', requestId }` (`server.ts:743-747`).
If `body.session_id` set and differs from `authSessionId` → `404 { error: 'not_found', requestId }` (`server.ts:748-751`).

**Action:**
- redacts `summary` (`redact`, `server.ts:752`).
- inserts `support_tickets(session_id, tag='ACTION_REQUEST', queue_category='general', priority='normal', template_id=TEMPLATE_IDS.ESCALATED_ACTION_REQUEST, status='open', participant_label)` returning `id` (`server.ts:753-761`). Ticket appears in admin inbox (`GET /admin/tickets`, `server.ts:826-834`; `PATCH /admin/tickets/:id`, `server.ts:836-875`).
- audit `state: 'HANDOFF'`, `reasonCodes: ['ACTION_REQUEST']`, `metadata: { summary: redactedSummary }` (`server.ts:762-772`).
- contacts read from `config/public-contacts.json` (loaded once at startup via `loadPublicContacts()`, missing/unreadable → empty contacts, `server.ts:44-70`); never from request body (`server.ts:773-782`):
```json
{ "ticket_id": "<uuid>",
  "contacts": {
    "email": "string",
    "phones": ["string"],
    "whatsapp": "string",
    "hours": "string | omitted unless present in config"
  }
}
```
**Response 201** (`server.ts:782`).

---

## GET /health — `200 { status: 'ok' }` (`server.ts:277`).
## GET /ready — `200 { status: 'ready', commit }` or `503 { status: 'not_ready', requestId }` when DB query fails or audience enforcement not applied (`server.ts:279-291`).
## Widget bundle: `GET /widget/ai-support-widget.js` and `GET /widget/demo.html`, cacheable, CORS allowlist (`server.ts:911-940`).
## Admin endpoints (`/admin/feature-flags`, `/admin/tickets`, `/admin/unanswered`) require `admin`/`support_agent` role; out of scope for the website proxy.

---

## S2S and proxy secret behaviour summary

- `X-S2S-Secret` is validated only for `POST /ai-support/sessions`; valid secret → public session, no invite; `invite_code` with valid S2S secret → `403` (`server.ts:160-167, 316-341`).
- `X-Proxy-Secret` + `X-Forwarded-For` conditionally trust real visitor IP for rate limiting and audit; invalid/missing → `req.ip`; never logged (`server.ts:176-188`).
- `S2S_SHARED_SECRET_HASHES` / `PROXY_SECRET_HASHES` are comma-separated lowercase sha256 hex digests (64 chars each), validated at startup; invalid format fails config parse (`config.ts:29-43`).
- Startup warning when S2S configured without proxy secret: `X-Forwarded-For` will be ignored (`server.ts:135-137`).

---

## Invite code requirements for anonymous S2S sessions

- With a valid `X-S2S-Secret`: **no invite code may accompany the request**; body `{}` only; any `invite_code` → `403` (`server.ts:316-321`). Site server holds plaintext `S2S_SHARED_SECRET` (env only, not in repo).
- Without a valid S2S secret: invite-gated when `invite_code` present or `PILOT_REQUIRE_INVITE=true`; invalid/missing/unknown/revoked code → generic `403`, counted in per-IP invite-failure bucket; if S2S hashes configured and no invite/secret → `403` (no invite form flow); otherwise anonymous creation allowed (`server.ts:343-375`).

---

## Gaps against `docs/ai-support/design/site-integration.md`

1. **Design doc section 4 / §5**: widget "never user free text" and "`summary` is not sent by the widget." Code **accepts** free-text `reason` (required, min 1) and optional `summary` (max 2000) in `POST /ai-support/handoff` request body (`server.ts:733-737`). The widget may choose not to send them, but the API contract permits caller free text.
2. **Design doc**: no mention of `POST /ai-support/confirm` or `POST /ai-support/feedback`. Both exist in code (`server.ts:617-729`) and are undocumented in the design doc.
3. **Design doc section 5**: "`POST /ai-support/sessions` returns `503 { error: "audience_enforcement_unavailable", requestId }`" — code matches (`server.ts:296-299`). But `GET /ready` returns `{ status: 'not_ready', requestId }` (different body shape, no `error` key) when enforcement unavailable (`server.ts:284,289`).
4. **Design doc section 3**: widget attributes `data-api`, `data-path-sessions`, `data-path-chat`, `data-path-handoff`, `data-anonymous` are widget-side and tracked separately; not present in this API repo's `src/modules/support-ai` (API serves the bundle at `/widget/ai-support-widget.js`, `server.ts:911-930`).
5. **Design doc open questions #1–6** (secret distribution/rotation, proxy topology, contacts source of truth, ticket email owner/template, sessionStorage vs HttpOnly cookie, exact rate-limit values) remain unresolved in code; rate-limit defaults are hardcoded in `config.ts:16-19` and `rate-limit.ts`.
