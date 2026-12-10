export function summarizeRows(rows) {
  let requests = 0, errors = 0, subrequests = 0, cpuP99Us = null, wallP99Us = null;
  const statuses = {};
  for (const row of rows) {
    const rowRequests = Number(row?.sum?.requests || 0);
    requests += rowRequests;
    errors += Number(row?.sum?.errors || 0);
    subrequests += Number(row?.sum?.subrequests || 0);
    const status = String(row?.dimensions?.status || "unknown");
    statuses[status] = (statuses[status] || 0) + rowRequests;
    const cpu = Number(row?.quantiles?.cpuTimeP99);
    if (Number.isFinite(cpu)) cpuP99Us = cpuP99Us === null ? cpu : Math.max(cpuP99Us, cpu);
    const wall = Number(row?.quantiles?.wallTimeP99);
    if (Number.isFinite(wall)) wallP99Us = wallP99Us === null ? wall : Math.max(wallP99Us, wall);
  }
  return {
    requests, errors,
    errorRatePercent: requests > 0 ? Number((errors / requests * 100).toFixed(2)) : null,
    subrequests,
    worstBucketCpuP99Ms: cpuP99Us === null ? null : Number((cpuP99Us / 1000).toFixed(2)),
    worstBucketWallP99Ms: wallP99Us === null ? null : Number((wallP99Us / 1000).toFixed(2)),
    statusBreakdown: statuses,
  };
}

export function classifyMetrics(m) {
  if (!m.requests) return "unknown";
  const cpu = m.worstBucketCpuP99Ms, wall = m.worstBucketWallP99Ms;
  const rate = m.errorRatePercent || 0;
  if (m.errors >= 3 || (m.requests >= 20 && rate >= 5) ||
      (cpu !== null && cpu >= 9.5) || (wall !== null && wall >= 10000)) return "critical";
  if (m.errors > 0 || (cpu !== null && cpu >= 8) || (wall !== null && wall >= 5000)) return "warning";
  return "healthy";
}

export function recoveryActions(m) {
  const actions = [];
  const statuses = Object.keys(m.statusBreakdown || {}).map((s) => s.toLowerCase());
  if (m.errors > 0) {
    if (statuses.some((s) => s.includes("scriptthrewexception") || s.includes("exception")))
      actions.push("Inspect the Worker exception and latest deployment; reproduce the failing request before changing production.");
    if (statuses.some((s) => s.includes("exceededresources") || s.includes("resource")))
      actions.push("Inspect CPU and memory usage; profile expensive code paths and check runtime-limit violations.");
    if (statuses.some((s) => s.includes("internalerror")))
      actions.push("Check Cloudflare service status and compare the error window before attributing the failure to application code.");
    if (!actions.length) actions.push("Inspect the Worker invocation-status breakdown and recent deployment history.");
  }
  if (m.worstBucketCpuP99Ms !== null && m.worstBucketCpuP99Ms >= 8)
    actions.push("Profile CPU-heavy request paths; the worst bucket is approaching the free-plan CPU limit.");
  if (m.worstBucketWallP99Ms !== null && m.worstBucketWallP99Ms >= 5000)
    actions.push("Check slow external calls (Razorpay, Google, Workers AI) and background work that keeps invocations open.");
  return actions.length ? actions : ["No corrective action indicated by the current metrics."];
}
