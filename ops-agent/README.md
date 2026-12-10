# Rent Collection Operations Monitor

This is the first, deliberately read-only monitoring slice for the Project Operations Agent.

## Scope

- Monitor the public sign-in page at `/auth/login`.
- Verify the unauthenticated home page redirects to the sign-in flow.
- Retry transient network failures before declaring an incident.
- Run after main-branch pushes and successful GitHub deployment-status events, with a 15-minute scheduled check as a fallback.
- On failure, create or update a single open GitHub incident issue.

## Safety boundary

This monitor does not authenticate to the application, read tenant records, inspect payment data, access Google Drive, or modify the production Worker or D1 database. It performs public HTTP GET requests only.

No production secrets are required for this initial check.

## Run locally

```sh
node ops-agent/monitor.mjs
```

Optionally set `APP_URL` to override the default application origin.

## Known limitations

This first slice confirms public application availability and the sign-in page's expected response. It does not prove that Google OAuth token exchange, D1 queries, Razorpay webhooks, or scheduled jobs are healthy. Those require separate, least-privilege integrations and test signals.

ChatGPT push notifications are not wired in this slice. The GitHub incident issue is the initial durable alert record; a supported ChatGPT notification bridge will be added only after its delivery mechanism is confirmed.
