import assert from "node:assert/strict";
import { classifyMetrics, recoveryActions, summarizeRows } from "../ops-agent/metrics-core.mjs";

const clean = summarizeRows([{
  sum: { requests: 40, errors: 0, subrequests: 8 },
  quantiles: { cpuTimeP99: 2200, wallTimeP99: 900000 },
  dimensions: { status: "success" },
}]);
assert.equal(clean.requests, 40);
assert.equal(clean.errors, 0);
assert.equal(clean.errorRatePercent, 0);
assert.equal(clean.worstBucketCpuP99Ms, 2.2);
assert.equal(clean.worstBucketWallP99Ms, 900);
assert.equal(classifyMetrics(clean), "healthy");

const mixed = summarizeRows([
  { sum: { requests: 18, errors: 1, subrequests: 3 }, quantiles: { cpuTimeP99: 3000, wallTimeP99: 1200000 }, dimensions: { status: "success" } },
  { sum: { requests: 2, errors: 1, subrequests: 0 }, quantiles: { cpuTimeP99: 8500, wallTimeP99: 6000000 }, dimensions: { status: "scriptThrewException" } },
]);
assert.equal(mixed.requests, 20);
assert.equal(mixed.errors, 2);
assert.equal(mixed.errorRatePercent, 10);
assert.equal(mixed.statusBreakdown.success, 18);
assert.equal(mixed.statusBreakdown.scriptThrewException, 2);
assert.equal(classifyMetrics(mixed), "critical");
assert.ok(recoveryActions(mixed).some((item) => item.includes("exception")));
assert.ok(recoveryActions(mixed).some((item) => item.includes("external calls")));

const lowVolume = summarizeRows([{
  sum: { requests: 4, errors: 1, subrequests: 0 },
  quantiles: { cpuTimeP99: 1000, wallTimeP99: 100000 },
  dimensions: { status: "success" },
}]);
assert.equal(classifyMetrics(lowVolume), "warning");

const cpuNearLimit = summarizeRows([{
  sum: { requests: 25, errors: 0, subrequests: 0 },
  quantiles: { cpuTimeP99: 9600, wallTimeP99: 100000 },
  dimensions: { status: "success" },
}]);
assert.equal(classifyMetrics(cpuNearLimit), "critical");
assert.equal(classifyMetrics(summarizeRows([])), "unknown");
console.log("Ops Agent tests: 5 assertion groups passed.");
