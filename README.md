# WAYMO BPI / InstaPay auto-deposit

```
user taps "Pay now" -> server reserves that EXACT amount (e.g. 2,200.00) for 15 minutes (countdown in the app)
user scans QR (public/assets/payment/bpi-qr-v2.jpg) and sends EXACTLY that amount (note optional: deposit code / account email)
  -> bank emails you "Interbank Funds Transfer Transaction Details"
  -> bpiListener.js (IMAP) -> sender allow-list + DKIM + parser.js
  -> Supabase RPC credit_bpi_deposit()  (atomic, idempotent on the bank reference number)
  -> recharge_logs approved + profiles.wallet_balance credited (+ existing referral-bonus trigger)
  -> RechargeModal polls its own recharge and shows "Wallet credited!"
```

## Matching order (credit_bpi_deposit)
1. Deposit code in the note (works even after the timer ended: the money did arrive).
2. Registered account email in the note.
3. **Exact amount** (no note needed): exactly ONE pending request with that amount whose window contains the bank's transaction time (+3 min grace). Late payments, a different amount or ambiguous matches become `unmatched` for admin review, never credited by guess.
Only one user can hold a given exact amount at a time (15 min timer + 15 min quiet period). A second user asking for the same amount gets "try again in N minutes or choose a different amount". The same user asking again simply replaces his own older request.

## Gmail mailbox (IMAP worker)
Use the IMAP worker (`npm start`) with your Gmail address. Gmail needs 2-Step Verification and an **App password** (Google Account > Security > App passwords; use the 16 characters, NOT your Google password). Put it ONLY in the server's `.env` / hosting environment, never in the repo, the app or a chat.
Set in `.env`:
- `IMAP_HOST=imap.gmail.com`, `IMAP_USER=<your gmail>`, `IMAP_PASSWORD=<app password>`
- `BPI_ALLOWED_SENDERS=bpiinstapay@bpi.com.ph` (the real From of the bank emails)
- `BPI_ACCOUNT_SUFFIX=<last digits shown after "Transfer To" in a real email>`
- Check once: open a real bank email in Gmail > Show original: it must say `DKIM: PASS`. If it does not, the listener refuses it on purpose (`BPI_REQUIRE_DKIM=true`).
Apply, in order, after the earlier BPI migrations: `20261130120000_bpi_unique_amount_timer.sql`, `20261130140000_bpi_exact_amount_timer.sql` (exact amount, no centavos), `20261130160000_bpi_new_qr_and_privacy.sql` (new QR + hides internal notes from users).

## Safety rules (enforced in code + SQL, covered by tests)
- **Duplicate / replay**: `bpi_email_deposits.reference_number` is UNIQUE and claimed first, inside the same transaction as the credit. Same email twice -> `duplicate`, no second credit.
- **Never credit by a plain amount**: needs the user's `deposit_code` or registered email in the note, OR the exact amount of the only active request, inside its 15-minute window (the client cannot choose the window or the tag). Wrong amount, rounded amount, late payment, blocked user, or no match -> stored as `unmatched` and shown to admins (Admin > Recharges). Nothing is credited.
- **Spoofed emails**: sender must be in `BPI_ALLOWED_SENDERS` and the receiving server must report `dkim=pass`.
- **Wrong account**: "Transfer To" must end with `BPI_ACCOUNT_SUFFIX`.
- **Old emails**: transactions older than `BPI_MAX_AGE_HOURS` (default 72) are `rejected`.
- The RPC is executable by `service_role` only; the service-role key lives only in `bpi-listener/.env`.

## Files
| File | Purpose |
|---|---|
| `../supabase/migrations/20261126120000_bpi_auto_deposits.sql` | columns, table, RLS, `credit_bpi_deposit()`, "BPI InstaPay" payment method |
| `parser.js` | parses the email (HTML or text) -> reference, date (GMT+8), accounts, amount (no float math), service, note |
| `processor.js` | sender/DKIM/account checks, calls the RPC, decides whether to mark the mail handled |
| `bpiListener.js` | IMAP polling worker |
| `db.js`, `config.js` | RPC client (fetch), env validation |
| `simulate.js` | offline + live end-to-end simulation with the sample email |
| `test/` | unit tests + `test/sql/` real-Postgres tests |

## Run it
```bash
# 1. Database: apply the migration (Supabase SQL editor or `supabase db push`)
# 2. Listener
cd bpi-listener && cp .env.example .env     # fill it in (see checklist)
npm install
npm test                                     # parser + processor tests (no network)
node simulate.js                             # offline simulation
node simulate.js --live --note <DEPOSIT_CODE> --amount 500   # real DB, dummy email
npm start                                    # run the worker (keep it running: pm2 / systemd / Docker / VPS)
```
The worker must run on an always-on server (not Netlify). `DRY_RUN=true` parses and logs without touching Supabase.

## Troubleshooting
- Log says `rejected_auth`: the mail provider did not report `dkim=pass` (forwarded mail often breaks it). Receive the bank email directly, or only set `BPI_REQUIRE_DKIM=false` if you accept the spoofing risk.
- `ignored: sender not allowed`: put the exact From address/domain of a real bank email into `BPI_ALLOWED_SENDERS`.
- `unmatched` rows: the user forgot the code/email in the note; approve the pending request manually after checking the reference.

## Gmail bridge (Google Apps Script -> webhook)
```
Gmail (unread bank mail) -> gmail-bridge/Code.gs (every minute) -> POST https://<host>/ (x-webhook-secret)
  -> webhook.js -> processor.js (sender allow-list + DKIM + account suffix + parser) -> credit_bpi_deposit()
  -> 200 = handled: mail marked read + labelled BPI/processed;  5xx/401 = left unread, retried next minute
```
1. Set `WEBHOOK_SECRET` (24+ chars) in `.env`, run `npm run webhook` behind HTTPS (Caddy / nginx / Cloudflare Tunnel).
2. Paste `../gmail-bridge/Code.gs` into script.google.com, set script properties `WEBHOOK_URL`, `SHARED_SECRET`, `SENDER_FILTER`, run `setup()` once.
3. Gmail's `Authentication-Results` header is forwarded so `BPI_REQUIRE_DKIM=true` keeps working. Duplicates are impossible even if a mail is sent twice: the bank reference number is UNIQUE in `bpi_email_deposits`.
Also apply `supabase/migrations/20261128120000_realtime_recharge_logs.sql` so the app updates live.
