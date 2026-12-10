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
    const cpuRaw = row?.quantiles?.cpuTimeP99;
    const cpu = cpuRaw == null ? NaN : Number(cpuRaw);
    if (Number.isFinite(cpu)) cpuP99Us = cpuP99Us === null ? cpu : Math.max(cpuP99Us, cpu);
    const wallRaw = row?.quantiles?.wallTimeP99;
    const wall = wallRaw == null ? NaN : Number(wallRaw);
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

function ratio(current, previous) {
  return current !== null && previous !== null && previous > 0
    ? Number((current / previous).toFixed(2))
    : null;
}

export function compareWindows(current, previous) {
  return {
    cpuP99Ratio: ratio(current.worstBucketCpuP99Ms, previous?.worstBucketCpuP99Ms ?? null),
    wallP99Ratio: ratio(current.worstBucketWallP99Ms, previous?.worstBucketWallP99Ms ?? null),
    previousCpuP99Ms: previous?.worstBucketCpuP99Ms ?? null,
    previousWallP99Ms: previous?.worstBucketWallP99Ms ?? null,
  };
}

export function classifyMetrics(m, comparison = {}) {
  if (!m.requests) return "unknown";
  const cpu = m.worstBucketCpuP99Ms, wall = m.worstBucketWallP99Ms;
  const rate = m.errorRatePercent || 0;
  const cpuRatio = comparison.cpuP99Ratio, wallRatio = comparison.wallP99Ratio;

  if (
    m.errors >= 3 ||
    (m.requests >= 20 && rate >= 5) ||
    (cpu !== null && cpu >= 100) ||
    (wall !== null && wall >= 20000) ||
    (cpuRatio !== null && cpuRatio >= 3 && cpu !== null && cpu >= 20) ||
    (wallRatio !== null && wallRatio >= 3 && wall !== null && wall >= 8000)
  ) return "critical";

  if (
    m.errors > 0 ||
    (cpu !== null && cpu >= 50) ||
    (wall !== null && wall >= 10000) ||
    (cpuRatio !== null && cpuRatio >= 2 && cpu !== null && cpu >= 10) ||
    (wallRatio !== null && wallRatio >= 2 && wall !== null && wall >= 3000)
  ) return "warning";

  return "healthy";
}

export function recoveryActions(m, comparison = {}) {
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
  if ((m.worstBucketCpuP99Ms !== null && m.worstBucketCpuP99Ms >= 50) ||
      (comparison.cpuP99Ratio !== null && comparison.cpuP99Ratio >= 2 && m.worstBucketCpuP99Ms >= 10))
    actions.push("Investigate the CPU-heavy request paths and compare them with the previous six-hour baseline.");
  if ((m.worstBucketWallP99Ms !== null && m.worstBucketWallP99Ms >= 10000) ||
      (comparison.wallP99Ratio !== null && comparison.wallP99Ratio >= 2 && m.worstBucketWallP99Ms >= 3000))
    actions.push("Investigate slow external calls (Razorpay, Google, Workers AI) and background work against the previous six-hour baseline.");
  return actions.length ? actions : ["No corrective action indicated by the current metrics."];
}
