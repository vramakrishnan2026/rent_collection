# Handoff to ChatGPT: Challaghatta Rent (rent collection app)

Prepared 4 Dec 2026 by Claude for ChatGPT to take over. It is self-contained: it repeats everything in `docs/HANDOFF.md` and `README.md` and adds what lives only in the owner's chats with Claude (how they like to work, history, the change made on 4 Dec, and open questions).

If something here disagrees with the code, **the code is the truth for behaviour** and this file is the truth for **intent**. Ask the owner about any difference; don't silently pick one.

---

## 0. Read this first: how the owner works

These come straight from the owner and from `CLAUDE.md` in the repo. Follow them.

1. **Ask before guessing.** When something is ambiguous, contradicts an earlier decision, or doesn't fit the context, ask the owner a short question before building it or putting it in a deliverable. Don't copy unclear material as written.
   - Example from 4 Dec: they asked for a rent table "similar to Occupancy". The existing grid already used red/green, but only went red once rent was **overdue** (after the 10th). Claude asked; the owner clarified they wanted the **same grid reused**, turning red from the start of the month and green **only when paid**.
2. **Understand the reasoning behind corrections** and apply the same thinking to later work, not just the one fix.
   - Example: "current rent" means **what the tenant pays now**. The app had added past 5% increases on top of the rent entered (T2 showed ₹4,961 for ₹4,500). Lesson: take the owner's numbers at face value; don't layer rules on top of what they typed.
3. **Call the person who looks after the building "Anita".** Never "security", "guard" or "helper" anywhere the owner or Anita sees (screens, messages, docs). Some code identifiers still say `security` (for example `SECURITY_EMAILS`, `/api/security`, `securityView`); those are internal and can stay, but any visible text must say Anita.
4. **Never store ID numbers or dates of birth.** From an ID the app keeps only **name, ID type and address**.
5. **Never weaken the PIN checks**; they are done on the server.
6. **Every push to `main` deploys to the live app.** Run `npm test` before pushing, check screens with `npm run preview`. Don't push to `main` without the owner's go-ahead for that change. When they say "deploy" they mean merge to `main`; on 4 Dec they added "**without changing underlying data**", so a deploy must not touch D1 data (no data migrations unless asked).
7. **Schema changes:** a new numbered file in `migrations/` (next is `0012_…`). Never edit an applied migration.
8. The owner usually writes from a **phone**, so keep replies short, plain-language, answer first.
9. The owner is technical (product/hardware work in HVAC controls) but wants the app's screens in **plain language** for themself, Anita and tenants.

---

## 1. What the app is

A private rent-collection web app for **Challaghatta Home**, the owner's rental building.

- **24 units**: G1–G6, F1–F6, S1–S6, T1–T6 (Ground, First, Second, Third floors). More can be added in the app (Units › ＋).
- **One unit is rent-free**, for Anita. Turning rent-free on needs the PIN. (The preview's sample data uses T6.)
- **Tenants** do blue-collar work and many don't read easily. The owner wants **the easiest possible way to pay**. That is why a QR code comes with every link.
- **Users**
  - **The owner**: full app, signs in with Google.
  - **Anita**: looks after the building. Sees **rent status (Paid / Pending with months, no amounts) and Add ID only**. She has **no Gmail**; her phone is paired with a one-time code. Her screens are **in Nepali by default** with an English switch, and a step-by-step guide on her home screen. Her action for a pending unit is **"Remind tenant"**.
  - **A PIN visitor** (for Razorpay's KYC check): view-only, see §6.
- **Related app:** it is modelled on the owner's **Finance Tracker** (repo `vramakrishnan2026/Finance-tracker`). Same Cloudflare account, but its **own repo, own Gmail sign-in, own database**. The owner's Finance Tracker partner, **Muthu**, must **never see** the rent app. It was first planned inside the Finance Tracker, then moved to a separate repo at the owner's request.
- **Goal:** free for life. Everything runs on Cloudflare free tiers; the only cost is Razorpay's fee.

### Stack

- Cloudflare **Worker** (TypeScript, run directly; no bundler step of our own) + **D1** (SQLite) + **Workers AI** + **cron** (9 AM India time daily).
- Front end: **plain HTML/CSS/JS, no build step** (`public/`). Installable as a PWA (`manifest.webmanifest`, `sw.js`).
- **Google** OAuth for sign-in and **Google Drive** (`drive.file` scope) for ID photos and payment screenshots.
- **Razorpay** Payment Links + UPI QR codes + webhook.
- Free **web push** (code shared with the Finance Tracker) for the owner's reminders.

---

## 2. Live setup

| Thing | Value / state |
|---|---|
| GitHub repo | `vramakrishnan2026/rent_collection`, default branch `main`. Pushes to `main` auto-deploy. |
| Cloudflare Worker | `rent-collection` → `https://rent-collection.kvinay14.workers.dev`. Same Cloudflare account as the Finance Tracker (account id `2253edb1b712c31c6442b379c0336cc7`). `workers_dev: true`, `preview_urls: false`. |
| Build settings (Workers Builds, Git-connected) | Build command **empty**; deploy command **`npm run deploy`** = `wrangler d1 migrations apply rent_collection --remote && wrangler deploy`; root `/`. Cloudflare installs deps with `bun install` (TypeScript 5.8, wrangler 4.x). |
| D1 database | `rent_collection`, id `d7b71d89-7cc4-441b-92df-554ba2558641` (in `wrangler.jsonc`). |
| Leftover D1 | `rent_collection_demo` still exists in Cloudflare but is unused; the owner can delete it under Storage & Databases › D1. |
| Workers AI | `ai` binding (reads IDs, screenshots, answers "Ask"). |
| Cron | `30 3 * * *` (= 9:00 AM IST): Razorpay catch-up check, push reminders on the 1st and 3rd. |
| Observability | enabled. |
| Secrets set (as of 13 Nov) | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `OWNER_EMAILS`. Razorpay test keys were being added. Check the Worker's Variables and Secrets for the current list. |
| Google | A separate Google Cloud project on the owner's **app Gmail** (a different Gmail from the Finance Tracker's). Consent screen **published (In production)** after Branding was filled in. Redirect URIs: `/auth/callback` and `/api/drive/callback`. Scopes: `openid`, `email`, `profile`, `drive.file`. |
| Razorpay | **Test mode**; KYC under process (last known). Webhook may not exist yet; see §9. |

Secret **values** live only in Cloudflare, never in the repo.

### All secrets / variables the code reads

| Name | Purpose |
|---|---|
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google sign-in and Drive |
| `OWNER_EMAILS` | owner Gmail(s), comma-separated |
| `SECURITY_EMAILS` | optional: Anita's Gmail if she ever uses one (internal name; she is paired by phone code instead) |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | `rzp_test_…` now; live keys after KYC |
| `RAZORPAY_WEBHOOK_SECRET` | must equal the secret on the Razorpay webhook |
| `SESSION_SECRET` | optional, signs sessions |
| `OWNER_PIN` | PIN for locked actions; **1234 if not set** |

---

## 3. Rent rules (the core business logic, `worker/rent.ts`)

- **Post-paid, by calendar month** (1st to month end).
- **Part months** (move-in and move-out): **monthly rent ÷ 30 × days stayed**. Always ÷30 (the owner's "1st to 30th"), capped at a full month's rent. Example: move in 12 Nov at ₹9,000 → November = 19 days = ₹5,700.
- **Due by the 10th of the next month.** It is **overdue / "pending"** from the 11th.
- **5% increase every 11 months, compounding, rounded to the rupee.** The new rent applies **from the 1st after the 11 months complete**. Move-in 12 Nov 2026 → 11 months end 11 Oct 2027 → new rent from **1 Nov 2027**; second increase 1 Oct 2028 (₹10,000 → ₹10,500 → ₹11,025). Move-in on the 1st (1 Nov 2026) → first increase 1 Oct 2027.
- **Part payments** allowed; payments clear the **oldest month first**. A part-paid month still counts as pending once overdue.
- **No late fees.**
- **Deposit ("advance")** is a **refundable deposit**, held separately.
- **Move-out:** record the last day stayed (charged as a part month), then settle the deposit: **one month's rent kept for maintenance** (editable), plus any rent still owed (taken from the deposit and recorded as a payment); the rest is refunded. Anything the deposit doesn't cover stays on the pending list.
- **Tenants who lived here before the app** ("Already living here before this app" checkbox):
  - Real, backdated move-in date; rent entered is their **current** rent.
  - **"Charge rent from"**: the 1st of next month by default. The owner started using the app from **1 Dec 2026**. Nothing earlier is charged or asked for.
  - **Next 5% increase date entered per tenant**, then every 11 months after.
  - If the increase date is **empty**, the rent is charged **as entered** and the next increase falls on the **next 11-month mark from the move-in date**. (Fixed 14 Nov, PR #6.)
- **Financial year** for the dashboard: April–March (Indian FY).
- Ledger fields per tenancy (`buildLedger`):
  - `outstanding`: overdue rent not paid (negative = paid ahead)
  - `pendingMonths`: overdue months not fully paid
  - `collectable`: unpaid rent for months that have **ended** (what a rent link asks for)
  - `unpaidMonths` (**added 4 Dec**): months that have ended and aren't fully paid, overdue or not
  - `owedThroughEnd`, `currentRent`, `nextDueDate`, `nextRent`, `nextIncreaseOn`, `nextIncreaseRent`
  - per-month period status: `paid`, `partial`, `pending`, `running`, `to-collect`, `future`
- Unit status (`unitStatus` in `db.ts`): `free` (rent-free), `vacant`, `upcoming` (moving in later), `pending` (overdue `outstanding > 0`), else `paid`.

---

## 4. Collecting rent

### Monthly routine (the owner's chosen, free process)
- Rent links go out **by the 3rd of every month**, for **last month's rent** (post-paid). E.g. on 1 Dec 2026, links are for **November**, due by **10 Dec**.
- The owner sends them **from their own WhatsApp**: the app can't press Send. They chose this **free** option over paid automation (Razorpay auto-SMS and the paid WhatsApp Business API were discussed and **not chosen**).
- **📤 Send links** screen (dashboard bar "Send rent links · N tenants to send for <month>"): steps through every tenant who owes for an ended month. Tap **WhatsApp** → the chat opens with the message and link → Send → come back → next tenant. **SMS** for anyone without WhatsApp. Shows how many are sent this month; skip or resend.
- **Push reminders** (Settings › Reminders on this phone): 9 AM on the **1st** ("Rent links ready") and the **3rd** (if any left). iPhone: add to Home Screen first.

### Razorpay
- **Razorpay only** for gateway payments ("Option B"); the owner records other payments by hand (UPI, cash, bank transfer).
- A **link asks for every unpaid month that has ended**. The current month is collected after it ends.
- Payments are recorded by the **webhook** (signature-checked; `/api/razorpay/webhook`) and a **9 AM daily check** that catches anything missed. A **Check** button on a unit asks Razorpay on demand.
- Webhook events: `payment_link.paid`, `payment_link.cancelled`, `payment_link.expired`, `qr_code.credited`.
- **Fees:** about 2% + 18% GST (≈2.36%), including UPI (UPI isn't free through a gateway; UPI above ₹2,000 carries MDR from 15 Oct 2026). Cashfree has a 0%-up-to-₹20-lakh new-merchant offer (not adopted). Building one's own gateway isn't possible (RBI authorisation, ₹15–25 crore net worth).
- **Test mode banner** on the dashboard; test payments are counted and flagged "test" and can be cleared in Settings (PIN).

### QR code with every link (built 14 Nov, PR #5)
- The owner asked for a QR **made by Razorpay, along with the link, for the same amount**, because tenants already pay by scanning at shops.
- `ensureQr` in `worker/razorpay.ts` creates a `upi_qr`, **multiple use with a fixed amount** (single use closes after ≤2 hours; rent is often paid days later). The app closes the QR once rent is paid.
- **One rent, two ways to pay:** QR paid → link cancelled; link paid (or cancelled/expired/replaced) → QR closed. A scan that slips in before closing is still recorded.
- Shown in: Send sheet › **Show QR code to scan**, and **▦ QR** beside an unpaid link on the unit page. **Not** in the WhatsApp message (a tenant can't scan a QR on their own phone; a third payment option would confuse). It's for scanning from the owner's phone in person.
- **Razorpay must switch QR Codes on** (on-demand feature via Razorpay Support). Until then the link works and the sheet says why there's no QR.
- **Never tested against real Razorpay** (built from docs, API faked in tests). Watch the first real QR payment.
- Possible next step, not asked for: let Anita show a unit's QR from her phone.

### Direct UPI and payment screenshots (built 13 Nov)
- **UPI ID** set in Settings › Direct UPI payments **with the PIN** (it decides where money goes); stored in `settings` as `upi_id`, `upi_name`. When set, rent messages add "Or pay by UPI to … and send the screenshot". With no Razorpay configured, messages are UPI-only (a `payment_links` row with status `upi` tracks "sent").
- **📷 From screenshot** (owner only; Payments page and Record payment): Workers AI reads amount, date, UTR, payer. **Recorded straight away only if all pass:** payment succeeded; tenant is clear (chosen, full-name match on payer, or unique amount match); UTR is new (saved as reference); paid to the owner's UPI ID (when set and shown); date not in the future and < 90 days old. Otherwise the Record payment form opens pre-filled with the reasons. Screenshots go to Drive under *Payment screenshots/<month>* when Drive is linked.

---

## 5. IDs

- Photos go to the **owner's Google Drive**: `Challaghatta Home › Tenant IDs › <unit>` (`drive.file` scope: the app sees only its own files).
- Kept: **ID type, name, address only.** ID numbers and dates of birth are **never stored**; anything that looks like one is stripped.
- Reader: **Llama 4 Scout on Workers AI** (runs under this Cloudflare account, not used for training) → fallback **Llama 3.2 Vision** → fallback to layout rules on printed lines for **Aadhaar, PAN, driving licence, Voter ID, passport** (e.g. the English name above "DOB" on Aadhaar; "Name", not "Father's Name" or "S/D/W of"). Accepts photos and PDFs (including unlabelled PDFs).
- **Front and back** per person. A back photo (address, no name) sent by Anita **within 15 minutes** of the front is paired with it and its address added. Owner can ＋ Add back, and replace with Front ↻ / Back ↻ (immediate).
- **Matching:** auto-attach only on a **full-name match** (a shared first name was a real bug: Suresh Kumar ≠ Suresh Gowda). Otherwise it waits under **New IDs to attach** on the unit page (dashboard banner lists units), where the owner attaches it to a person, adds a new person, or dismisses.
- **Duplicates:** if the person already has an ID, both are kept; the new one waits for review (**Use this one** / **Keep current**). Anita sees "Saved. The owner will review it."
- **Anita's uploads are one-way:** she reviews the photo, taps Submit, and can't delete, replace or see it afterwards.
- While uploading, the screen **greys out with a spinner**; gives up after **90 seconds**.
- The owner can **start a new tenant from an ID photo** (name pre-filled) and add people from ID photos.
- Settings › **Reading IDs** shows the reader's last reply (digits hidden) for debugging.

---

## 6. Access and security

- **Owner:** Google sign-in, emails in `OWNER_EMAILS`.
- **Anita (no Gmail):** Settings › Anita's phone › **Add a phone** (no PIN needed) → one-time **6-digit code**, works once, valid **24 hours**, gives a **400-day** sign-in on that phone, plus a link to WhatsApp to Anita. **Remove** signs the phone out at once (PIN). **Ten wrong codes cancel all open codes.** Android: open link in Chrome → ⋮ › Add to Home screen. iPhone: add to Home Screen **first**, open it, tap "Anita? Enter your code" (iPhone keeps a separate sign-in for Home Screen apps).
  - History: early on the plan was for her to sign in with her own Gmail; this was replaced by the phone code.
- **Owner PIN** (`OWNER_PIN`, default 1234), **checked on the server**, protects: making a unit rent-free; deleting a payment; deleting test payments; removing a phone; linking/unlinking Google Drive; downloading the backup; setting the UPI ID; deleting a past tenant; turning PIN sign-in on.
- **PIN sign-in for a visitor** (built 13 Nov for Razorpay's KYC website check; `worker/pinsignin.ts`):
  - History: a **demo login with made-up data** (second D1 database, `/auth/demo`) was built first; Razorpay said they check **the app's own login**, so it was **removed the same day** (migration `0010` removes the demo settings).
  - Now: a **PIN box on the real sign-in page under "Sign in with Google"**, opening **real data** (the owner chose real data over a made-up copy).
  - **Off by default**; Settings › PIN sign-in, owner PIN to turn on. Its own **random 8-digit PIN** (never the owner PIN).
  - **View only**: the server refuses every POST/PUT/DELETE and the Drive routes for it. *The owner didn't ask for view-only; it was added as the safe default and they were told. Ask before loosening it.*
  - 5 wrong PINs in a row → paused 15 minutes. Session lasts 12 hours. Auto-stops after 14 days; **Turn off** stops at once; **New PIN** signs earlier visitors out.
  - **After KYC is approved: turn PIN sign-in off.**

---

## 7. Screens

**Owner**
- **Dashboard (Home)**: banners (Razorpay not connected / test mode; new ID photos to attach); **Send rent links** bar; "Add your first tenant" hero when empty; KPIs: **Collected this month**, **Collected this year** (FY), **Pending** (amount, tenants behind), **Deposits held**; **💬 Ask about your rent**; FY **due vs collected** chart; **Rent & occupancy** grid (see §8); lists: **Pending**, **Due in the next 7 days**, **Recent payments**. Header button "◉ Anita's view".
- **Units**: tiles with filters (fixed 14 Nov, PR #7: chips highlighted but hid nothing because a display rule overrode `hidden`; now `[hidden]` always wins).
- **Unit page**: tenant, people and IDs, ledger, record payment, send link, QR, Check, edit details, move-out and settlement, **Past tenants › 🔒 Delete** (PIN; only moved-out tenants; removes tenancy with its payments, people and rent links; can't be undone; Drive files untouched). **Auto-refresh** (`refreshUnit`): every 30 s **only while on screen with an unpaid link**, once on returning to the tab or closing a form; pauses while a form is open; stops on leaving and after 30 min without change; reads only the app's DB (not Razorpay); shows "Payment received ✓".
- **Payments**, **Send links**, **Settings** (Razorpay status, test payments, Direct UPI, Anita's phone, Reminders, Link Google Drive, Reading IDs, PIN sign-in, backup download), **☰ More**.
- **Ask about your rent** (`worker/ask.ts`): server builds a read-only JSON summary with figures pre-computed by `rent.ts`/`db.ts`; **Llama 3.3 70B** (fallback Llama 4 Scout) only phrases the answer and says when the data doesn't have it. No phone numbers, addresses or IDs sent. History kept on the page for that visit only. It is **explicitly read-only**: the server adds a notice to any change request (fixed after it once replied as though it had changed rents).

**Anita** (Nepali default, English switch): home with step-by-step guide; rent status per unit (**Paid**, or **Pending** in red with number of months and **Remind tenant**; **no amounts**); **Add ID** (pick unit, photo/PDF, review, Submit).

---

## 8. Latest change: Rent & occupancy grid (4 Dec 2026, PR #8)

**Request (owner, 4 Dec):** "I need a table similar to Occupancy on the Home screen with rent pending as red and paid as Green."
**Clarified:** reuse the Occupancy grid for rent and occupancy; **at the beginning of the month the colour should change and turn green only when paid; if there is anything outstanding it stays red.**

**Why:** the old grid used unit status, which only goes red when rent is **overdue** (after the 10th). So from the 1st to the 10th, units that hadn't paid last month showed green.

**What was built**
- Card renamed **"Rent & occupancy"** with a subtitle "Green once <last month> rent is paid in full" (e.g. "Nov").
- A unit with a tenant is **red** if `collectable > 0` (any ended month unpaid) **or** `outstanding > 0`; otherwise **green**. Partial payments stay red. Vacant, rent-free and moving-in units keep their colours (grey, blue, amber).
- The red badge shows months unpaid (`max(unpaidMonths, pendingMonths, 1)`); tooltip "N months unpaid".
- Files: `worker/rent.ts` (`unpaidMonths`), `worker/db.ts` (`unitMap` colouring, `rentMonth` field, `unpaidMonths` on tenancy summary), `public/app.js` (card title and tooltip), `public/app.css` (`.card-h .d` subtitle style), `tests/run.mjs` (ledger and dashboard assertions). **No migration, no data change.**
- `npm test`: **74 passed**. Checked with `npm run preview`.
- **Not changed (deliberately):** **Anita's status screen** and the dashboard **Pending** list/KPI still go by **overdue** rent (red from the 11th). Claude asked whether Anita's view should also turn red from the 1st; **the owner hasn't answered**. It affects when she reminds tenants, so ask before changing it.

**Deploy history:** merged as `fc123d2`. The Cloudflare build **failed** with a transient error ("The Worker name could not be validated against what is expected by the build system. Please retry the build."; migrations said "No migrations to apply"). An **empty commit** (`aafe89a`, "Retry deploy …") was pushed to `main` and the build **succeeded**; it's live. The same kind of transient build failure happened on 13 Nov (PR #3) and was fixed the same way. **If a build fails with a Cloudflare-side message, retry it** (Retry build in the Cloudflare dashboard, or an empty commit) before changing code.

---

## 9. Open items and unknowns (check with the owner)

1. **Razorpay KYC status.** Last known: in process, test mode. On 1 Dec the owner said "it's time to send the payment links"; Claude pointed out test-mode links can't take real payments and asked whether KYC was through. **No answer recorded.** When approved: live API keys, add the webhook again in **Live mode** (live has its own webhooks, events incl. `qr_code.credited`), replace the three Razorpay secrets, then Settings › **Delete test payments**, and **turn PIN sign-in off**.
2. **Razorpay test webhook**: the webhook list was empty when last checked. Confirm it exists with `payment_link.paid`, `.cancelled`, `.expired`, `qr_code.credited`, and that its secret matches `RAZORPAY_WEBHOOK_SECRET`.
3. **QR Codes** must be switched on by Razorpay Support; first real QR payment not yet seen.
4. **Anita's phone**: pair it (Settings › Anita's phone › Add a phone); owner to turn on their reminders (Settings › Reminders on this phone).
5. **ID reading on real cards** not yet confirmed (reader rebuilt after a plain Aadhaar wasn't read).
6. **Nepali text** needs checking by a native speaker.
7. **Anita's view: red from the 1st or the 11th?** (see §8) Unanswered.
8. **Doc typo:** `README.md` (Anita's phone section) says "He never sees amounts". Anita is a woman; it should say "She". Not yet fixed.
9. Delete the unused `rent_collection_demo` D1 database (owner, optional).

## 10. Wanted next (discussed, not built)

- **Change rent from a date.** Today **Edit details** replaces `base_rent` for the whole tenancy, including months already charged. Wanted: "₹12,000 from 1 Jan 2027", earlier months keep the old rent, 5% cycle continues from the new rent. Probably a `rent_changes` table that `rent.ts` reads.
- **Bulk edit.** A table of all units to edit many at once: new rent + from-date, next 5% date, deposit, phone. Show a summary of changes, ask the PIN once; easy on a laptop (cards on a phone). The owner may do this later.
- **Razorpay Subscriptions (UPI AutoPay) as a hybrid** (owner tested a ₹1 monthly subscription on 13 Nov). Not a replacement because: autopay without per-debit approval only up to ₹15,000 for rent; ~0.9–0.99% on top of 2% + GST; fixed amount (doesn't fit part months, increases, arrears); tenants must agree and can cancel; ends after set cycles. If wanted: create each willing tenant's subscription, mark months paid from `subscription.charged` webhooks; others stay on links/UPI.
- Lower priority ideas: Cashfree instead of Razorpay; matching bank credit-alert emails (Cloudflare Email Workers); reading PDFs (ID PDFs, rental agreements); Nepali voice notes from Anita (Whisper); a monthly summary on the 11th; Kannada or Hindi for Anita; Anita showing a QR.

---

## 11. Code map

| File | What it does |
|---|---|
| `worker/index.ts` | All routes; role checks (owner / Anita / view-only PIN visitor); the 9 AM cron |
| `worker/auth.ts` | Google sign-in, sessions, roles |
| `worker/pinsignin.ts` | Visitor PIN sign-in |
| `worker/devices.ts` | Anita's phone pairing with one-time codes |
| `worker/rent.ts` | Rent rules: periods, part months, due dates, 5% increases, oldest-first allocation, ledger, FY, `todayIST` |
| `worker/db.ts` | Units, tenancies, people, payments, overview, dashboard (incl. `unitMap`), Anita's view (`securityView`), delete past tenant |
| `worker/razorpay.ts` | Payment links, QR codes (`ensureQr`), WhatsApp/SMS message, webhook, daily check |
| `worker/collect.ts` | Send-all queue; reminders on the 1st and 3rd |
| `worker/webpush.ts` | Free web push (from the Finance Tracker) |
| `worker/screenshot.ts` | UPI screenshot reading and auto-recording |
| `worker/ask.ts` | Ask about your rent (read-only summary for the AI) |
| `worker/idread.ts` | Reads ID type, name, address; layout rules; ID-number scrubbing |
| `worker/ids.ts` | Anita's Add ID uploads, matching, review, attach/dismiss |
| `worker/drive.ts` | Google Drive uploads |
| `worker/env.d.ts` | Local Cloudflare types and the `Env` (secrets) |
| `public/index.html`, `app.js` (~1,770 lines), `app.css` | The whole front end, hash routes (`#/home`, `#/units`, `#/unit/G1`, `#/payments`, `#/send`, `#/ids`, `#/security` = Anita's view) |
| `public/sw.js`, `manifest.webmanifest`, icons, `privacy.html` | PWA and privacy page |
| `migrations/0001…0011` | Schema (below) and the 24 starting units |
| `tests/run.mjs`, `tests/d1.mjs` | Rules and API tests with an in-memory D1 and faked Google/Razorpay/AI |
| `tests/preview.mjs` | Local copy with made-up tenants |

**Database tables:** `units`, `tenancies` (incl. `bill_from`, `next_increase_on`, `deposit_maintenance`, deposit refund fields), `people` (incl. `address`, `back_file_id`, `back_file_name`; no ID numbers), `payments` (incl. `test` flag, method, reference/UTR), `payment_links` (incl. `qr_id`, `qr_image_url`, `qr_status`, status `upi`), `settings` (key/value: `upi_id`, `upi_name`, PIN sign-in state, etc.), `id_uploads` (incl. `id_type`, `address`, `review_person_id`), `devices`, `pair_codes`, `push_subscriptions`.

**Commands** (Node 22+, no install needed for tests/preview):
- `npm test`: 74 tests at last run
- `npm run preview` → `http://localhost:8787/dev/login?as=owner` (or `?as=anita`)
- `npm run lint`: type check (needs `npm install` for TypeScript)

**Git history (newest first):** #8 Rent & occupancy grid (4 Dec) · #7 Units filters fix · #6 pre-app tenants rent as entered · #5 QR with every link · #4 delete a past tenant · #3 unit page auto-refresh · #2 PIN sign-in, demo removed · #1 demo access (removed) · 13 Nov: direct UPI, screenshots, Ask; PINs for Settings actions; 12 Nov: Send all and reminders; duplicate IDs; spinner; front/back; pre-app tenants; PIN for deleting payments and rent-free; ID reading; post-paid rules and deposit settlement; Anita's guide, naming, phone codes, Add ID; dashboard and desktop layout; first commit.

---

## 12. Glossary

- **Pending** (Anita's view, Pending list): rent overdue, i.e. past the 10th of the next month.
- **Red on the Rent & occupancy grid**: any month that has ended is unpaid (from the 1st), or anything overdue.
- **Collectable**: what a rent link asks for now (all ended, unpaid months).
- **Advance** = refundable deposit.
- **Charge rent from** (`bill_from`): first month charged for a tenant who lived there before the app.
