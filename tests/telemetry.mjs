import assert from "node:assert/strict";
import { measureDependency } from "../worker/telemetry.ts";

const events = [];
const result = await measureDependency("razorpay", "payment_links", async () => 42, (entry) => events.push(JSON.parse(entry)));
assert.equal(result, 42);
assert.equal(events.length, 1);
assert.equal(events[0].event, "dependency_timing");
assert.equal(events[0].service, "razorpay");
assert.equal(events[0].operation, "payment_links");
assert.equal(events[0].outcome, "ok");
assert.equal(typeof events[0].duration_ms, "number");
assert.equal("status_code" in events[0], false);

const httpEvents = [];
const response = await measureDependency("google_drive", "list_files", async () => new Response("{}", { status: 503 }), (entry) => httpEvents.push(JSON.parse(entry)));
assert.equal(response.status, 503);
assert.equal(httpEvents[0].outcome, "http_error");
assert.equal(httpEvents[0].status_code, 503);

const errorEvents = [];
await assert.rejects(
  measureDependency("workers_ai", "ask_primary", async () => { throw new Error("sensitive details must not be logged"); }, (entry) => errorEvents.push(JSON.parse(entry))),
);
assert.equal(errorEvents[0].outcome, "error");
assert.equal(JSON.stringify(errorEvents[0]).includes("sensitive details"), false);
console.log("Dependency telemetry tests: 3 assertion groups passed.");
