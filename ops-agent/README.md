# Rent Collection operations checks

GitHub Actions runs these twice a day (8:35 AM and 4:35 PM India time), after every push to `main`, and when started by hand (Actions › Rent Collection Ops Monitor › Run workflow). They only read; they never change the app, its data or Cloudflare.

- `monitor.mjs`: the sign-in page loads, and someone not signed in is sent to it. Brief failures are retried.
- `cloudflare-check.mjs`: the Cloudflare token can read the Worker's settings (only when `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are set).

If a check fails, one GitHub issue "[Ops Agent] Rent Collection production journey failed" is opened (or commented on), and closed when the checks pass again. `public/ops-dashboard.html` (owner sign-in) shows the run history.

## Removed: the signed-in browser check (11 Dec 2026)

A Playwright check that signed in with the visitor PIN and opened each screen was removed. It needed **PIN sign-in left on permanently**, which was only ever meant for Razorpay's KYC check (to be turned off after approval). It also gave GitHub's servers a view of real tenants, and broke every 14 days when the visitor PIN expired. It also couldn't see the actual problem: screens slow or stuck on "Loading" **on the owner's phone**.

## Finding slow screens instead

- **On the phone:** Settings › *Loading times on this phone* lists the last screens with the total time, split into the server's part and the connection's part (from the `Server-Timing` header every API answer carries). A big total with a small server part means the phone's connection.
- **On the server:** Cloudflare › Workers › rent-collection › Logs (observability is on in `wrangler.jsonc`) shows each request's duration.

## Daily report

A scheduled Claude task reads these results at about 8:50 AM and 4:50 PM and sends the owner a short report. If something is wrong it looks into the code and may prepare a fix as a pull request, but **never merges or deploys**: every change to the live app needs the owner's OK.
