# Keep It Secure — Operational Checklist

**For:** MH Dunn Property (Belle)
**Why:** The app's code is in good shape (see the audit reports). For a small app
like this, the real risk is almost never the code — it's the **accounts around it**
and everyday habits. This is the human side of security, in plain terms.

---

## 1. Turn on two-factor authentication (2FA) everywhere — the #1 thing

If someone gets a password, 2FA stops them cold. Enable it on **every** account below.
Use an authenticator app (not SMS) where you can.

- [ ] **Your MH Dunn Property login** (the app has 2FA built in — turn it on for your Super Admin account)
- [ ] **Your email account** — this is the master key. Password resets for everything go here, so protect it the most.
- [ ] **Cloudflare** — your app, database, and hosting live here. If this is breached, the app is too.
- [ ] **Stripe** — this moves real money. Lock it down and restrict who can change payout bank details.
- [ ] **Google** (Drive / Workspace) — holds your documents, receipts, and signed leases.
- [ ] **GitHub** — holds your app's code.

## 2. Passwords

- [ ] Use a **password manager** (1Password, Bitwarden, or your browser's) so every account has a **different, strong** password.
- [ ] Never reuse the password you use for the app anywhere else.
- [ ] Don't share the **Super Admin** login. Give each staff member their own account.

## 3. Give staff the least access they need

- [ ] Create a **separate login per person** — never share one.
- [ ] Use **roles / per-user permissions** (Settings → Users) to grant only what each person needs. A leasing helper doesn't need Finances; a bookkeeper doesn't need to delete tenants.
- [ ] Keep **AI Assistant access** limited to people who should see broad data (it can read across the app, though it now respects each person's permissions).
- [ ] When someone leaves, **delete or disable their account** the same day.

## 4. Protect the secret keys

- [ ] The app's secret keys (Stripe, Google, the cron secret) live in **Cloudflare's settings**, server-side. Never paste them into a chat, email, screenshot, or document.
- [ ] If a key is ever exposed, **rotate it** (generate a new one and update Cloudflare + Stripe/Google).

## 5. Watch the money

- [ ] Keep **Stripe 2FA on** and lock the **payout bank account** so it can't be changed without strong verification.
- [ ] You get **dispute / refund notifications** in the app — glance at them; a surprise chargeback or refund is worth a look.
- [ ] Periodically reconcile Stripe payouts against what the app recorded.

## 6. Spot phishing

- [ ] **No legitimate company** (Cloudflare, Stripe, Google, your bank) will email asking for your password or a 2FA code. Treat any such message as fake.
- [ ] Before clicking a login link in an email, check the real web address. When in doubt, type the site address yourself instead of clicking.

## 7. Everyday habits

- [ ] **Lock your computer and phone** with a PIN/passcode. A device left open is the easiest "hack" there is.
- [ ] On a shared or public computer, **log out** of the app when you're done.
- [ ] Keep your computer and browser **updated**.

## 8. The app itself (periodic)

- [ ] Review the **Activity log** (Administration → Activity Logs) now and then for anything you don't recognize.
- [ ] Have the app's **dependencies updated** periodically (a quick maintenance pass every few months).
- [ ] Your documents live in **Google Drive** — make sure that Google account is well-secured (see 2FA above), since it is your document backup.

---

### The one-line version
**Turn on 2FA everywhere (especially your email, Cloudflare, Stripe, and Google),
use a password manager, give each person their own least-privilege login, and never
share or paste secret keys.** Do that and you've handled the overwhelming majority
of real-world risk.
