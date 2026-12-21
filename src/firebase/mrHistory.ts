import {
  collection,
  doc,
  type Firestore,
  getDocs,
  query,
  runTransaction,
  where,
} from "firebase/firestore/lite";
import { keyOf, preferIncoming, readSample, type Sample } from "../domain/buckler/mrHistory";

export async function loadHistory(db: Firestore, owner: number, ids: number[]) {
  if (!ids.length) return [];
  const entries = await getDocs(
    query(collection(db, "players", String(owner), "opponentMrActs"), where("opponent", "in", ids)),
  );
  return entries.docs.map((d) => readSample(d.id, d.data()));
}

export async function saveHistory(
  db: Firestore,
  owner: number,
  records: Sample[],
  signal?: AbortSignal,
) {
  for (let i = 0; i < records.length; i += 20) {
    const group = records.slice(i, i + 20);
    await runTransaction(db, async (tx) => {
      signal?.throwIfAborted();
      const docs = await Promise.all(
        group.map((v) => tx.get(doc(db, "players", String(owner), "opponentMrActs", keyOf(v)))),
      );
      signal?.throwIfAborted();
      docs.forEach((d, index) => {
        const v = group[index];
        if (!d.exists() || preferIncoming(readSample(d.id, d.data()), v)) tx.set(d.ref, v);
      });
    });
  }
}
