// Self-check: node --experimental-strip-types lib/journey-progress.check.mjs
import assert from "node:assert";
const m = await import("./journey-progress.ts");

// Default program: phases are "30"/"60"/"90", named from the titles, in order.
const def = m.programJourneys(
  [{ id: "a", phase: "60" }, { id: "b", phase: "30" }, { id: "c", phase: "30" }],
  [],
  { 30: "30 Days Journey", 60: "60 Days Journey" },
);
assert.deepEqual(def.map((j) => [j.name, j.taskIds.length]), [["30 Days Journey", 2], ["60 Days Journey", 1]]);

// Other programs: phase is an onboarding_phases id, ordered by sequence.
const sales = m.programJourneys(
  [{ id: "t1", phase: "p2" }, { id: "t2", phase: "p1" }],
  [{ id: "p2", name: "Advanced", sequence: 2 }, { id: "p1", name: "Sales Onboarding", sequence: 1 }],
  {},
);
assert.deepEqual(sales.map((j) => j.name), ["Sales Onboarding", "Advanced"]);

const p = m.personProgress(3, [
  { done: true, updated_at: "2026-11-02" },
  { done: true, updated_at: "2026-11-05" },
  { done: false, updated_at: "2026-11-09" },
]);
assert.deepEqual(p, { done: 2, pct: 67, status: "in_progress", lastDone: "2026-11-05" });
assert.equal(m.personProgress(2, [{ done: false, updated_at: null }]).status, "not_started");
assert.equal(m.personProgress(2, [{ done: true, updated_at: null }, { done: true, updated_at: null }]).status, "completed");
console.log("journey-progress self-check OK");
