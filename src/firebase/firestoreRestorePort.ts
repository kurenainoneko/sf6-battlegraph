import { doc, type Firestore, Timestamp, writeBatch } from "firebase/firestore/lite";
import { readSample, type Sample } from "../domain/buckler/mrHistory";
import type { RestoreWritePort } from "../domain/storage/restoreArchive";
import { saveHistory } from "./mrHistory";

export function reviveFirestoreData(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reviveFirestoreData);
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (
      record.type === "firestore/timestamp/1.0" &&
      Number.isSafeInteger(record.seconds) &&
      Number.isSafeInteger(record.nanoseconds)
    ) {
      return new Timestamp(Number(record.seconds), Number(record.nanoseconds));
    }
    return Object.fromEntries(
      Object.entries(record).map(([key, item]) => [key, reviveFirestoreData(item)]),
    );
  }
  return value;
}

export function createFirestoreRestorePort(db: Firestore): RestoreWritePort {
  return {
    async commit(writes) {
      const batch = writeBatch(db);
      const histories = new Map<number, Sample[]>();
      for (const write of writes) {
        const [, owner, kind, id] = write.path.split("/");
        if (kind === "opponentMrActs") {
          const records = histories.get(Number(owner)) ?? [];
          records.push(readSample(id, write.data));
          histories.set(Number(owner), records);
          continue;
        }
        batch.set(doc(db, write.path), reviveFirestoreData(write.data) as Record<string, unknown>, {
          merge: true,
        });
      }
      for (const [owner, records] of histories) await saveHistory(db, owner, records);
      if (!histories.size || writes.some((w) => w.path.split("/")[2] !== "opponentMrActs"))
        await batch.commit();
    },
  };
}
