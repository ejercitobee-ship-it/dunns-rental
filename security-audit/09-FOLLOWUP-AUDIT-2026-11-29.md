# Follow-up Security Audit — MH Dunn Property

**Date:** 2026-11-29
**Scope:** Focused review of the surfaces added since the baseline audit (see `00`–`08`) —
online payments (Stripe), the AI Assistant, email campaigns, late fees, no-login token
flows, and portal changes.
**Method:** Source-level review of authentication, authorization, payment integrity,
injection, token handling, and data exposure. No destructive testing.

## Overall posture: strong

The app follows consistent, correct security patterns. The money and auth paths are
genuinely well-built. This review found **one real access-control issue (Medium)**, now
**remediated**, plus a few hardening notes. **No critical or high-severity vulnerabilities.**

---

## Verified controls (no issue)

### Payment integrity (Stripe) — solid
- `functions/api/stripe/webhook.ts` **verifies the Stripe signature** via
  `stripe.webhooks.constructEventAsync(body, sig, STRIPE_WEBHOOK_SECRET)` and rejects
  invalid signatures (400). A forged "payment succeeded" event cannot be injected.
- **Idempotent and race-safe:** the event id is claimed with `INSERT OR IGNORE` into
  `processed_stripe_events` before any side effect, closing the duplicate-processing window.
- `functions/api/portal/stripe/pay-rent.ts` is **tenant-scoped** — it resolves the lease via
  `WHERE lt.tenant_id = ? AND l.id = ? AND l.status != 'ended'` and caps the charge at
  monthly rent. No cross-tenant payment (IDOR).

### No-login token flows — sound
- Vendor-form, signing, and payment links use **`crypto.randomUUID()`** (unguessable) and
  scope every lookup by the token.
- The email-OTP trusted-device token is double-UUID entropy and **stored hashed** (SHA-256),
  not plaintext.

### Authentication coverage — complete
- Every new state-changing endpoint (email campaigns, AI, portal/Stripe) is gated by
  `requirePermission` / `requireUser` / token / Stripe signature / `CRON_SECRET`.
- Cron auth uses a **constant-time** secret comparison.

### Injection — not present
- All D1 queries use parameterized `bind()`. Search uses bound `LIKE` parameters. React/TSX
  handles output escaping; campaign HTML is composed by trusted staff and sanitized.

### Secrets — server-side only
- Stripe secret key, webhook secret, `CRON_SECRET`, VAPID keys live in Worker env. The client
  only ever receives the Stripe **publishable** key.

---

## Finding 1 — AI Assistant bypassed granular permissions (Medium) — REMEDIATED

**Category:** broken access control
**Location:** `functions/api/ai/chat.ts`, `functions/lib/ai-tools.ts`
**Status:** Fixed in PR #24 (2026-11-29).

### The issue (before fix)
`/api/ai/chat` gated only on the single `ai_assistant_use` permission, and
`executeTool(db, name, input)` took **no user context**. The data tools query the entire
organization's data (`getFinancialSummary`, `getTenantProfile`, `getRentStatus`, …) with no
per-module check.

### Exploit scenario
Granting `ai_assistant_use` to a limited staff member (e.g. a leasing agent denied
`finances_view`) let them extract data they can't see in the UI — asking the assistant
*"what were our total expenses this month?"* returned the figures. The assistant became a
side channel around the granular permission system. (Exposure was low in practice because, by
default, only `super_admin` holds `ai_assistant_use` — the risk appears the moment the
assistant is delegated to a restricted role.)

### Remediation
- `session.ts`: extracted `userCan(user, permission)` — the exact `requirePermission` logic —
  as a reusable pure helper; `requirePermission` now calls it (single source of truth).
- `ai-tools.ts`: `TOOL_PERMISSIONS` maps each data tool to its module permission
  (`tenants_view`, `properties_view`, `rents_view`, `finances_view`, `activity_view`).
  `executeTool` now takes a `can` checker and refuses any tool the user lacks. `getAppHelp`
  (static app-help, no data) stays open.
- `chat.ts`: builds `can` from the authenticated user, **filters the tools offered to the
  model** to those the user may run, and **passes `can` into `executeTool`** (defense in depth).

Super admins are unaffected (they pass every check).

---

## Hardening notes (not vulnerabilities)

- **Keep `ai_assistant_use` tightly scoped.** Even with Finding 1 fixed, the assistant is a
  powerful read tool; grant it deliberately.
- **Late-fee legal cap isn't enforced on custom amounts** (`functions/lib/late-fee-calc.ts`).
  This is a compliance/correctness gap, not a security one: a configured flat amount is charged
  as-entered and is not clamped to the Chicago RLTO / Cook County cap. Keep custom amounts
  within legal limits.
- **Never move a secret into `src/`.** The current separation (publishable key client-side,
  secrets in Worker env) is correct — preserve it.

---

## Bottom line

No critical/high issues. The payment, authentication, and token paths are well-constructed.
The one real gap — the AI Assistant ignoring module permissions — has been closed. The app is
in good security standing.
