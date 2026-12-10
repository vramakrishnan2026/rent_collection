import { appendFileSync } from "node:fs";
import { classifyMetrics, recoveryActions, summarizeRows } from "./metrics-core.mjs";

const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
const token = process.env.CLOUDFLARE_API_TOKEN;
const scriptName = "rent-collection";
const windowHours = 6;

function setOutputs(status, summary, recommendations = "") {
  if (!process.env.GITHUB_OUTPUT) return;
  const clean = (value) => String(value).replace(/[\r\n]+/g, " ").trim();
  appendFileSync(process.env.GITHUB_OUTPUT, [
    `status=${clean(status)}`,
    `summary=${clean(summary)}`,
    `recommendations=${clean(recommendations)}`,
  ].join("\n") + "\n");
}
function stop(message, recommendation) {
  setOutputs("unknown", message, recommendation);
  console.error(message);
  console.error("Suggested action: " + recommendation);
  process.exitCode = 1;
}

if (!accountId || !token) {
  stop("Cloudflare runtime metrics unavailable: account ID or API token is missing.",
    "Check CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN.");
} else {
  const end = new Date();
  const start = new Date(end.getTime() - windowHours * 60 * 60 * 1000);
  const query = `query GetWorkersAnalytics($accountTag: string, $datetimeStart: string, $datetimeEnd: string, $scriptName: string) {
    viewer {
      accounts(filter: { accountTag: $accountTag }) {
        workersInvocationsAdaptive(limit: 1000, filter: {
          scriptName: $scriptName,
          datetime_geq: $datetimeStart,
          datetime_leq: $datetimeEnd
        }) {
          sum { requests errors subrequests }
          quantiles { cpuTimeP99 wallTimeP99 }
          dimensions { datetime scriptName status }
        }
      }
    }
  }`;
  try {
    const response = await fetch("https://api.cloudflare.com/client/v4/graphql", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables: {
        accountTag: accountId, datetimeStart: start.toISOString(),
        datetimeEnd: end.toISOString(), scriptName,
      }}),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      stop(`Cloudflare runtime metrics unavailable: GraphQL API returned HTTP ${response.status}.`,
        response.status === 403
          ? "Add Account Analytics: Read to the Cloudflare API token; retain its existing Worker metadata read permission."
          : "Check Cloudflare API availability and token validity. No production changes were attempted.");
    } else {
      const payload = await response.json();
      if (payload.errors?.length) {
        stop("Cloudflare runtime metrics query was rejected: " + payload.errors.map((e) => e.message).join("; "),
          "Review the GraphQL query and the token's Account Analytics: Read permission.");
      } else {
        const rows = payload.data?.viewer?.accounts?.[0]?.workersInvocationsAdaptive || [];
        if (!rows.length) {
          stop(`No Worker metrics were returned for ${scriptName} in the last ${windowHours} hours.`,
            "Confirm the Worker name, account scope, and Analytics API access. Public health checks are separate from runtime metrics.");
        } else {
          const metrics = summarizeRows(rows);
          const status = classifyMetrics(metrics);
          const actions = recoveryActions(metrics);
          const report = {
            project: "rent_collection", worker: scriptName, observed_at: end.toISOString(),
            window_hours: windowHours, status, ...metrics, recommendations: actions,
            note: "CPU and wall-time values are the highest per-bucket P99 values in the window. Wall time is Worker invocation time, not full browser page-load time.",
          };
          const summary = `${metrics.requests} requests; ${metrics.errors} runtime errors (${metrics.errorRatePercent}%); worst-bucket CPU P99 ${metrics.worstBucketCpuP99Ms ?? "n/a"} ms; Worker wall-time P99 ${metrics.worstBucketWallP99Ms ?? "n/a"} ms.`;
          setOutputs(status, summary, actions.join("; "));
          console.log(JSON.stringify(report, null, 2));
          if (status === "critical") process.exitCode = 1;
        }
      }
    }
  } catch (error) {
    stop(`Cloudflare runtime metrics request failed: ${error.name || "network error"}.`,
      "Check API availability and the token's Account Analytics: Read permission. No secret or response body was logged.");
  }
}
