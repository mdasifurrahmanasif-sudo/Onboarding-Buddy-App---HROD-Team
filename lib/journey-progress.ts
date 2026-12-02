// Pure helpers for the admin Progress page: which journeys a program has, and
// each person's progress in one journey. No imports, so the self-check can run
// with plain node.

export type JourneyStatus = "not_started" | "in_progress" | "completed";

export type Journey = { key: string; name: string; taskIds: string[] };

/**
 * Journeys of one program, in order. A task's `phase` is either "30"/"60"/"90"
 * (the default program) or the id of an onboarding_phases row (other programs).
 * A journey with no active tasks is left out.
 */
export function programJourneys(
  tasks: { id: string; phase: string }[],
  phases: { id: string; name: string; sequence: number | null }[],
  phaseTitles: Record<string, string>,
): Journey[] {
  const order = new Map(phases.map((p, i) => [p.id, p.sequence ?? i]));
  const names = new Map(phases.map((p) => [p.id, p.name]));
  const byKey = new Map<string, string[]>();
  for (const t of tasks) byKey.set(t.phase, [...(byKey.get(t.phase) ?? []), t.id]);
  return [...byKey.entries()]
    .map(([key, taskIds]) => ({ key, name: names.get(key) ?? phaseTitles[key] ?? "Journey", taskIds }))
    .sort((a, b) => (order.get(a.key) ?? (Number(a.key) || 0)) - (order.get(b.key) ?? (Number(b.key) || 0)));
}

/** One person's progress in a journey, from their task-status rows for it. */
export function personProgress(
  total: number,
  rows: { done: boolean; updated_at: string | null }[],
): { done: number; pct: number; status: JourneyStatus; lastDone: string | null } {
  const doneRows = rows.filter((r) => r.done);
  const done = doneRows.length;
  const lastDone = doneRows.reduce<string | null>((m, r) => (r.updated_at && (!m || r.updated_at > m) ? r.updated_at : m), null);
  const status: JourneyStatus = done === 0 ? "not_started" : done >= total ? "completed" : "in_progress";
  return { done, pct: total ? Math.round((done / total) * 100) : 0, status, lastDone };
}
