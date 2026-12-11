# Rent Collection Project Operations Agent

The Operations Agent checks the deployed application as a user would, not just whether the Worker responds.

## What runs

Triggered by production-relevant events:
- A push to main
- A successful GitHub deployment-status event
- A manual workflow_dispatch

There is intentionally no polling schedule. This matches event-based monitoring.

### Public checks (no app secret required)

- /auth/login responds with the expected sign-in page.
- An unauthenticated request to / redirects to /auth/login.
- Transient public endpoint failures are retried before an incident is opened.

### Authenticated browser journey (requires one repository secret)

When RENT_OPS_VISITOR_PIN is configured, Playwright opens a real Chromium browser and signs in using the app's dedicated view-only visitor PIN. It then:
- Loads the dashboard and verifies the session reports viewOnly: true.
- Visits Units, opens a unit detail, visits Payments, Send rent links, and Settings.
- Measures first dashboard readiness and each screen transition.
- Records API HTTP errors and uncaught browser exceptions.
- Writes a concise timing table to the GitHub Actions run summary.

Default performance budgets:
- First dashboard after sign-in: 10 seconds.
- Each in-app screen transition: 6 seconds.

Override with MAX_APP_READY_MS and MAX_ROUTE_MS if the baseline evidence justifies different budgets.

If the secret is absent, public checks still run and the workflow summary explicitly marks the authenticated journey as pending. It does not silently claim that the full journey passed.

## One-time secret setup

1. In the Rent Collection app, sign in as the owner and open More → Settings → PIN sign-in (view only).
2. Turn on PIN sign-in using the owner's existing app PIN. The app generates a separate eight-digit visitor PIN. Do not use or share the owner PIN.
3. In GitHub, open this repository → Settings → Secrets and variables → Actions → New repository secret.
4. Set the name to RENT_OPS_VISITOR_PIN and the value to the generated eight-digit visitor PIN.
5. Do not put the PIN in source code, an issue, a commit, or chat.

The visitor PIN is sensitive: it exposes real tenant names, phone numbers and payment screens. The app enforces view-only access on the server; the monitor only performs GET requests after sign-in. The PIN is not printed in logs. Rotate or turn it off in the app if it is exposed. If rotated, update the GitHub secret too.

## Controlled autonomy and remediation

The monitor retries transient read failures, records a single open GitHub incident, comments on repeated failures, and closes the incident after recovery. It does not automatically change production data, deploy code, merge pull requests, or alter Cloudflare configuration. A corrective code change should be prepared on a branch and reviewed before deployment.

## Files

- ops-agent/monitor.mjs: public availability and redirect checks.
- ops-agent/browser-monitor.mjs: authenticated Playwright journey and performance measurements.
- ops-agent/cloudflare-check.mjs: optional Worker metadata/token check, enabled only when its Cloudflare token and account ID are configured.
- .github/workflows/rent-ops-monitor.yml: event-driven orchestration and incident handling.

The authenticated browser run is read-only and does not invoke tenant/payment mutations, Google Drive, Razorpay actions, or the app's export flow.
