import Link from "next/link";
import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { canSeeEmployee, getAdminAccess } from "@/lib/auth/admin";
import { mapOnboardingVariant, resolveVariantForSbu } from "@/lib/onboarding-variant";
import { isTestEmployee } from "@/lib/test-employees";
import { PHASE_META } from "@/lib/types";
import { personProgress, programJourneys, type JourneyStatus } from "@/lib/journey-progress";

const PAGE_SIZE = 1000;
const STATUS_LABEL: Record<JourneyStatus, string> = {
  not_started: "Not started",
  in_progress: "In progress",
  completed: "Completed",
};
const STATUS_STYLE: Record<JourneyStatus, string> = {
  not_started: "bg-[#f0f1f3] text-muted",
  in_progress: "bg-warn-bg text-warn-tx",
  completed: "bg-ok-bg text-ok-tx",
};
const fmt = (d: string | null) =>
  d ? new Date(d).toLocaleDateString("en-GB", { timeZone: "Asia/Dhaka", day: "numeric", month: "short" }) : "—";

/**
 * Progress of every program and journey in one place. Built from the data, so a
 * new journey or program shows up here with no code change. "Enrolled" means the
 * person has task rows for that journey (sales staff are enrolled in two programs).
 */
export default async function ProgressPage({
  searchParams,
}: {
  searchParams: Promise<{ program?: string; journey?: string; status?: string; sbu?: string }>;
}) {
  const access = await getAdminAccess();
  if (!access) redirect("/home");
  const sp = await searchParams;

  // Service role: HRBPs have no RLS read on other employees; who may see whom is
  // decided by canSeeEmployee below.
  const admin = createAdminClient();
  const [{ data: variantsData }, { data: phases }, { data: tasks }, { data: employees }, { data: submissions }, { data: alerts }] =
    await Promise.all([
      admin.from("onboarding_variants").select("*").order("is_default", { ascending: false }),
      admin.from("onboarding_phases").select("id, name, sequence, active, variant_id"),
      admin.from("onboarding_tasks").select("id, phase, variant_id").eq("active", true),
      admin.from("employees").select("enroll_number, name, sbu, designation, joining_date").limit(10000),
      admin.from("journey_assessment_submissions").select("employee_enroll_number, journey_id, score, submitted_at").limit(50000),
      admin.from("hr_journey_completion_notifications").select("journey_id").eq("is_read", false).limit(50000),
    ]);

  const variants = (variantsData ?? []).map(mapOnboardingVariant);
  const emp = new Map(
    (employees ?? [])
      .filter((e) => !isTestEmployee(e.enroll_number))
      .filter((e) => canSeeEmployee(access, e, resolveVariantForSbu(e.sbu, variants).id))
      .map((e) => [e.enroll_number, e]),
  );

  const inactivePhase = new Set((phases ?? []).filter((p) => !p.active).map((p) => p.id));
  const programs = variants.map((v) => ({
    ...v,
    journeys: programJourneys(
      (tasks ?? []).filter((t) => t.variant_id === v.id && !inactivePhase.has(t.phase)),
      (phases ?? []).filter((p) => p.variant_id === v.id),
      Object.fromEntries(Object.entries(PHASE_META).map(([k, m]) => [k, m.title])),
    ),
  }));
  const program = programs.find((p) => p.id === sp.program) ?? programs[0];
  if (!program) return <p className="text-muted">No programs yet.</p>;

  // Task-status rows for this program only, paged (the table is past 1000 rows).
  const programTaskIds = program.journeys.flatMap((j) => j.taskIds);
  const rows: { employee_enroll_number: string; task_id: string; done: boolean; updated_at: string | null }[] = [];
  for (let i = 0; i < programTaskIds.length; i += 100) {
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data } = await admin
        .from("employee_task_status")
        .select("employee_enroll_number, task_id, done, updated_at")
        .in("task_id", programTaskIds.slice(i, i + 100))
        .range(from, from + PAGE_SIZE - 1);
      rows.push(...(data ?? []).filter((r) => emp.has(r.employee_enroll_number)));
      if (!data || data.length < PAGE_SIZE) break;
    }
  }

  const alertsByJourney = new Map<string, number>();
  for (const a of alerts ?? []) alertsByJourney.set(a.journey_id, (alertsByJourney.get(a.journey_id) ?? 0) + 1);

  const journeys = program.journeys.map((j) => {
    const ids = new Set(j.taskIds);
    const byPerson = new Map<string, typeof rows>();
    for (const r of rows) if (ids.has(r.task_id)) byPerson.set(r.employee_enroll_number, [...(byPerson.get(r.employee_enroll_number) ?? []), r]);
    // Latest submission per person for this journey.
    const latestSub = new Map<string, { score: string | number | null; submitted_at: string }>();
    for (const s of submissions ?? []) {
      if (s.journey_id !== j.key || !emp.has(s.employee_enroll_number)) continue;
      const cur = latestSub.get(s.employee_enroll_number);
      if (!cur || s.submitted_at > cur.submitted_at) latestSub.set(s.employee_enroll_number, s);
    }
    const people = [...byPerson.entries()].map(([enroll, rs]) => ({
      enroll,
      e: emp.get(enroll)!,
      ...personProgress(j.taskIds.length, rs),
      score: latestSub.get(enroll)?.score ?? null,
    }));
    const scores = [...latestSub.values()].map((s) => Number(s.score)).filter((n) => !Number.isNaN(n));
    const count = (s: JourneyStatus) => people.filter((p) => p.status === s).length;
    return {
      ...j,
      people,
      enrolled: people.length,
      notStarted: count("not_started"),
      inProgress: count("in_progress"),
      completed: count("completed"),
      avgPct: people.length ? Math.round(people.reduce((a, p) => a + p.pct, 0) / people.length) : 0,
      submitted: latestSub.size,
      avgScore: scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null,
      unreadAlerts: alertsByJourney.get(j.key) ?? 0,
    };
  });

  const journey = journeys.find((j) => j.key === sp.journey);
  const status = (["not_started", "in_progress", "completed"] as const).find((s) => s === sp.status);
  const sbu = sp.sbu ?? "";
  const sbus = journey ? [...new Set(journey.people.map((p) => p.e.sbu).filter((s): s is string => Boolean(s)))].sort() : [];
  const shown = (journey?.people ?? [])
    .filter((p) => !status || p.status === status)
    .filter((p) => !sbu || p.e.sbu === sbu)
    .sort((a, b) => a.pct - b.pct || (a.lastDone ?? "").localeCompare(b.lastDone ?? ""));
  const href = (q: Record<string, string | undefined>) => ({
    pathname: "/admin/progress",
    query: Object.fromEntries(Object.entries(q).filter(([, v]) => v)) as Record<string, string>,
  });

  return (
    <div>
      <h1 className="font-en text-xl font-bold text-text">Progress</h1>
      <p className="mb-4 text-sm font-medium text-muted">Every program and journey, for the people you can see.</p>

      <div className="mb-4 flex flex-wrap gap-1.5" role="tablist" aria-label="Program">
        {programs.map((p) => (
          <Link
            key={p.id}
            role="tab"
            aria-selected={p.id === program.id}
            href={href({ program: p.id })}
            className={`rounded-full border px-3.5 py-1.5 font-en text-[13px] font-semibold ${
              p.id === program.id ? "border-green bg-green-light text-green-dark" : "border-line bg-card text-text hover:bg-bg"
            }`}
          >
            {p.name}
          </Link>
        ))}
      </div>

      <div className="mb-6 grid gap-3 sm:grid-cols-2">
        {journeys.map((j) => (
          <Link
            key={j.key}
            href={href({ program: program.id, journey: j.key })}
            aria-current={journey?.key === j.key ? "true" : undefined}
            className={`block rounded-card border bg-card p-4 shadow-card hover:border-green ${journey?.key === j.key ? "border-green" : "border-line"}`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="font-en text-[15px] font-bold text-text">{j.name}</div>
              {j.unreadAlerts > 0 && (
                <span className="shrink-0 rounded-full bg-err-bg px-2 py-0.5 text-[10.5px] font-bold text-err-tx">
                  {j.unreadAlerts} new completion{j.unreadAlerts > 1 ? "s" : ""}
                </span>
              )}
            </div>
            <div className="text-[12px] font-medium text-muted">
              {j.taskIds.length} tasks · {j.enrolled} enrolled
            </div>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-bg" aria-label={`Average progress ${j.avgPct}%`}>
              <div className="h-full rounded-full bg-green" style={{ width: `${j.avgPct}%` }} />
            </div>
            <div className="mt-2.5 grid grid-cols-3 gap-2 text-center">
              {[
                ["Not started", j.notStarted],
                ["In progress", j.inProgress],
                ["Completed", j.completed],
              ].map(([label, n]) => (
                <div key={label}>
                  <div className="font-en text-lg font-extrabold text-text">{n}</div>
                  <div className="text-[11px] font-semibold text-muted">{label}</div>
                </div>
              ))}
            </div>
            <div className="mt-2 text-[12px] font-medium text-muted">
              Average progress {j.avgPct}%
              {j.submitted > 0 && ` · ${j.submitted} assessed, average score ${j.avgScore?.toFixed(1) ?? "—"}`}
            </div>
          </Link>
        ))}
        {journeys.length === 0 && (
          <div className="rounded-card border border-line bg-card p-4 text-center text-sm text-muted">This program has no journeys yet.</div>
        )}
      </div>

      {journey ? (
        <>
          <h2 className="mb-2 font-en text-lg font-bold text-text">
            {journey.name} · {shown.length} {shown.length === 1 ? "person" : "people"}
          </h2>
          <div className="mb-3 flex flex-wrap items-center gap-1.5">
            {([undefined, "not_started", "in_progress", "completed"] as const).map((s) => (
              <Link
                key={s ?? "all"}
                href={href({ program: program.id, journey: journey.key, status: s, sbu })}
                aria-current={status === s ? "true" : undefined}
                className={`rounded-full border px-3 py-1 font-en text-[12.5px] font-semibold ${
                  status === s ? "border-green bg-green-light text-green-dark" : "border-line bg-card text-text hover:bg-bg"
                }`}
              >
                {s ? STATUS_LABEL[s] : "All"}
              </Link>
            ))}
            {sbus.length > 1 && (
              <form className="ml-auto flex gap-1.5">
                <input type="hidden" name="program" value={program.id} />
                <input type="hidden" name="journey" value={journey.key} />
                {status && <input type="hidden" name="status" value={status} />}
                <select
                  name="sbu"
                  defaultValue={sbu}
                  aria-label="SBU"
                  className="rounded-lg border border-line bg-card px-2 py-1 text-[12.5px] text-text"
                >
                  <option value="">All SBUs</option>
                  {sbus.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
                <button type="submit" className="rounded-lg bg-green px-2.5 py-1 font-en text-[12.5px] font-bold text-white">
                  Filter
                </button>
              </form>
            )}
          </div>

          <div className="overflow-x-auto rounded-card border border-line bg-card shadow-card">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-line text-[12px] uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-3 py-2">Person</th>
                  <th className="px-3 py-2">Joined</th>
                  <th className="px-3 py-2 text-right">Progress</th>
                  <th className="px-3 py-2">Last task done</th>
                  <th className="px-3 py-2 text-right">Score</th>
                  <th className="px-3 py-2">Status</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((p) => (
                  <tr key={p.enroll} className="border-b border-line last:border-0">
                    <td className="px-3 py-2">
                      <Link href={`/admin/people/${p.enroll}`} className="font-semibold text-text hover:underline">
                        {p.e.name}
                      </Link>
                      <div className="text-xs text-muted">{[p.enroll, p.e.designation, p.e.sbu].filter(Boolean).join(" · ")}</div>
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap text-muted">{p.e.joining_date ?? "—"}</td>
                    <td className="px-3 py-2 text-right font-en font-bold text-green-dark">
                      {p.pct}%
                      <div className="text-xs font-medium text-muted">
                        {p.done}/{journey.taskIds.length}
                      </div>
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap text-muted">{fmt(p.lastDone)}</td>
                    <td className="px-3 py-2 text-right text-muted">{p.score ?? "—"}</td>
                    <td className="px-3 py-2">
                      <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${STATUS_STYLE[p.status]}`}>{STATUS_LABEL[p.status]}</span>
                    </td>
                  </tr>
                ))}
                {shown.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-3 py-4 text-center text-muted">
                      No one matches.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        journeys.length > 0 && <p className="text-sm font-medium text-muted">Open a journey to see its people.</p>
      )}
    </div>
  );
}
