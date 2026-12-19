import { sha256Hex } from "../storage/jsonIntegrity";

export type Metric = "peak" | "latest";
export type Task = { opponent: number; act: number; metric: Metric };
export type Sample = Task & {
  observedAct: number;
  fetchedAt: string;
  raw: string;
  digest: string;
  schema: 1;
};
export const limit = 28;
// Legacy archives may contain earlier peak responses. Keep them readable.
export const supportsPeak = (act: number) => act >= 11;
export const keyOf = (t: Task) => [t.opponent, t.act, t.metric].join("_");
export const validId = (id: number) => Number.isSafeInteger(id) && id > 0;
export function validTask(t: Task) {
  return (
    !!t &&
    validId(t.opponent) &&
    validId(t.act) &&
    t.act <= 999 &&
    (t.metric === "peak" || t.metric === "latest")
  );
}
export function ratings(raw: string, task: Task) {
  if (typeof raw !== "string" || new TextEncoder().encode(raw).length > 200000)
    throw Error("Invalid MR size");
  const data = JSON.parse(raw);
  const rows = data?.response?.character_league_infos;
  for (const obj of [data, data?.common, data?.response]) {
    if (
      (obj?.statusCode !== undefined && obj.statusCode !== 200) ||
      obj?.success === false ||
      (obj?.short_id !== undefined && Number(obj.short_id) !== task.opponent) ||
      (obj?.season_id !== undefined && Number(obj.season_id) !== task.act)
    )
      throw Error("Unexpected MR response");
  }
  if (!Array.isArray(rows) || !rows.length) throw Error("Missing MR entries");
  const seen = new Set<number>();
  return rows.map((row) => {
    const id: number = row?.character_id;
    const mr: number = row?.league_info?.master_rating;
    const name: string = row?.character_name;
    if (
      !Number.isSafeInteger(id) ||
      id < 0 ||
      seen.has(id) ||
      typeof name !== "string" ||
      !Number.isSafeInteger(mr) ||
      mr < 0
    )
      throw Error("Invalid MR entry");
    seen.add(id);
    return { id, name, mr: mr || null };
  });
}
export function sample(task: Task, observedAct: number, fetchedAt: string, raw: string): Sample {
  const { opponent, act, metric } = task;
  const fields = { opponent, act, metric, observedAct, fetchedAt, raw };
  if (
    !validTask(task) ||
    !validId(observedAct) ||
    observedAct < act ||
    typeof fetchedAt !== "string" ||
    new Date(fetchedAt).toISOString() !== fetchedAt
  )
    throw Error("Invalid MR metadata");
  ratings(raw, task);
  return { ...fields, schema: 1, digest: sha256Hex(JSON.stringify(fields)) };
}
export function readSample(id: string, value: unknown) {
  const v = value as Sample;
  const checked = sample(v, v.observedAct, v.fetchedAt, v.raw);
  if (v.schema !== 1 || checked.digest !== v.digest || id !== keyOf(v))
    throw Error("Invalid MR cache");
  return checked;
}
export function preferIncoming(old: Sample, next: Sample) {
  if (old.observedAct > old.act && next.observedAct === next.act) return false;
  return next.fetchedAt > old.fetchedAt;
}
export function pending(opponents: number[], current: number, cache: Sample[], now = Date.now()) {
  const byKey = new Map(cache.map((v) => [keyOf(v), v]));
  const tasks: Task[] = [];
  if (!validId(current) || current > 999) return tasks;
  const unique = new Set(opponents);
  for (let act = current; act >= 1; act--) {
    for (const opponent of unique) {
      for (const metric of ["peak", "latest"] as const) {
        if (metric === "peak" && !supportsPeak(act)) continue;
        const t = { opponent, act, metric };
        const saved = byKey.get(keyOf(t));
        if (
          saved &&
          (saved.observedAct > act ||
            (act === current && now - Date.parse(saved.fetchedAt) < 86400000))
        )
          continue;
        tasks.push(t);
      }
    }
  }
  return tasks;
}
export function summarize(samples: Sample[], opponent: number) {
  type Value = { id: number; name: string; mr: number; act: number };
  const peaks = new Map<number, Value>();
  let bestLatest: Value | undefined;
  const acts = new Map<
    number,
    Map<number, { name: string; peak?: number | null; latest?: number | null }>
  >();
  for (const s of samples) {
    if (s.opponent !== opponent || (s.metric === "peak" && !supportsPeak(s.act))) continue;
    const chars =
      acts.get(s.act) ??
      new Map<number, { name: string; peak?: number | null; latest?: number | null }>();
    acts.set(s.act, chars);
    for (const { id, name, mr } of ratings(s.raw, s)) {
      chars.set(id, { ...chars.get(id), name, [s.metric]: mr });
      if (
        s.metric === "latest" &&
        mr !== null &&
        (!bestLatest || mr > bestLatest.mr || (mr === bestLatest.mr && s.act > bestLatest.act))
      )
        bestLatest = { id, name, mr, act: s.act };
      const prev = peaks.get(id);
      if (
        s.metric === "peak" &&
        mr !== null &&
        (!prev || mr > prev.mr || (mr === prev.mr && s.act > prev.act))
      )
        peaks.set(id, { id, name, mr, act: s.act });
    }
  }
  return {
    acts,
    peaks,
    bestLatest,
    best: [...peaks.values()].sort((a, b) => b.mr - a.mr || b.act - a.act || a.id - b.id)[0],
  };
}
