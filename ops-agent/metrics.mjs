import { appendFileSync } from "node:fs";
import { classifyMetrics, compareWindows, recoveryActions, summarizeRows } from "./metrics-core.mjs";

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

async function queryWindow(start, end) {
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
    const error = new Error(`Cloudflare GraphQL API returned HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  const payload = await response.json();
  if (payload.errors?.length) throw new Error(payload.errors.map((e) => e.message).join("; "));
  return payload.data?.viewer?.accounts?.[0]?.workersInvocationsAdaptive || [];
}

if (!accountId || !token) {
  stop("Cloudflare runtime metrics unavailable: account ID or API token is missing.",
    "Check CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN.");
} else {
  const end = new Date();
  const currentStart = new Date(end.getTime() - windowHours * 60 * 60 * 1000);
  const previousEnd = currentStart;
  const previousStart = new Date(previousEnd.getTime() - windowHours * 60 * 60 * 1000);
  try {
    const [currentRows, previousRows] = await Promise.all([
      queryWindow(currentStart, end),
      queryWindow(previousStart, previousEnd),
    ]);
    if (!currentRows.length) {
      stop(`No Worker metrics were returned for ${scriptName} in the last ${windowHours} hours.`,
        "Confirm the Worker name, account scope, and Analytics API access. Public health checks are separate from runtime metrics.");
    } else {
      const metrics = summarizeRows(currentRows);
      const previous = previousRows.length ? summarizeRows(previousRows) : null;
      const comparison = compareWindows(metrics, previous);
      const status = classifyMetrics(metrics, comparison);
      const actions = recoveryActions(metrics, comparison);
      const report = {
        project: "rent_collection", worker: scriptName, observed_at: end.toISOString(),
        current_window_hours: windowHours, previous_window_hours: previousRows.length ? windowHours : null,
        status, ...metrics, comparison, recommendations: actions,
        note: "CPU and wall-time values are the highest per-bucket P99 values in each window. Wall time is Worker invocation time, not full browser page-load time. Latency alerts compare the current window with the preceding window to avoid assuming an account plan limit.",
      };
      const cpuTrend = comparison.cpuP99Ratio === null ? "no baseline" : `${comparison.cpuP99Ratio}x previous`;
      const wallTrend = comparison.wallP99Ratio === null ? "no baseline" : `${comparison.wallP99Ratio}x previous`;
      const summary = `${metrics.requests} requests; ${metrics.errors} runtime errors (${metrics.errorRatePercent}%); CPU P99 ${metrics.worstBucketCpuP99Ms ?? "n/a"} ms (${cpuTrend}); Worker wall-time P99 ${metrics.worstBucketWallP99Ms ?? "n/a"} ms (${wallTrend}).`;
      setOutputs(status, summary, actions.join("; "));
      console.log(JSON.stringify(report, null, 2));
      if (status === "critical") process.exitCode = 1;
    }
  } catch (error) {
    const statusHint = error.status === 403
      ? "Add Account Analytics: Read to the Cloudflare API token; retain its existing Worker metadata read permission."
      : "Check Cloudflare API availability, the query, and the token's Account Analytics: Read permission.";
    stop(`Cloudflare runtime metrics request failed: ${error.status ? `HTTP ${error.status}` : error.name || "query error"}.`, statusHint);
  }
}
