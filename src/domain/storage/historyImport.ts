import {
  keyOf,
  preferIncoming,
  type Sample,
  sample,
  supportsPeak,
  validId,
} from "../buckler/mrHistory";
import { validateFirestoreArchive } from "./validateArchive";

// A historical sync observed a then-current Act. Never mark these as closed samples.
export function extractObservedPeaks(value: unknown, owner: number, opponents: Set<number>) {
  const archive = validateFirestoreArchive(value);
  if (archive.userCode !== owner) throw Error("Wrong backup owner");
  const parts = new Map<string, { index: number; data: string }[]>();
  for (const { path, data } of archive.documents) {
    const split = path.indexOf("/parts/");
    if (split < 0) continue;
    const page = path.slice(0, split);
    const group = parts.get(page) ?? [];
    group.push({ index: Number(data.index), data: String(data.data) });
    parts.set(page, group);
  }
  const records = new Map<string, Sample>();
  let skipped = 0;
  for (const { path, data } of archive.documents) {
    if (
      !/\/snapshots\/[^/]+\/pages\/opponent_peak_\d+$/.test(path) ||
      data.sourceType !== "opponent-peak"
    )
      continue;
    const opponent = Number(data.opponentUserCode);
    const act = Number(data.actId);
    if (!supportsPeak(act) || !validId(opponent) || !opponents.has(opponent) || opponent === owner)
      continue;
    try {
      const raw =
        data.storage === "parts"
          ? (parts.get(path) ?? [])
              .sort((a, b) => a.index - b.index)
              .map((p) => p.data)
              .join("")
          : JSON.stringify(data.raw);
      const record = sample({ opponent, act, metric: "peak" }, act, String(data.fetchedAt), raw);
      const prev = records.get(keyOf(record));
      if (!prev || preferIncoming(prev, record)) records.set(keyOf(record), record);
    } catch {
      skipped++;
    }
  }
  return { records: [...records.values()], skipped };
}
