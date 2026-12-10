const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
const token = process.env.CLOUDFLARE_API_TOKEN;
const worker = "rent-collection";

if (!accountId || !token) {
  console.error("Cloudflare metadata check failed: required GitHub secret or variable is missing.");
  process.exit(1);
}

const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/workers/scripts/${worker}/settings`;

try {
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    console.error(`Cloudflare metadata check failed: API returned HTTP ${response.status}. Check token scope, expiry, and account ID.`);
    process.exit(1);
  }

  const payload = await response.json();
  if (payload.success !== true || !payload.result || typeof payload.result !== "object") {
    console.error("Cloudflare metadata check failed: API did not confirm Worker metadata access.");
    process.exit(1);
  }

  console.log("Cloudflare metadata check passed for rent-collection. Token and account ID are accepted; no token or response details were printed.");
} catch (error) {
  console.error(`Cloudflare metadata check failed: request error (${error.name || "unknown"}).`);
  process.exit(1);
}
