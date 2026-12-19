import { keyOf, pending, type Sample, type Task } from "../domain/buckler/mrHistory";

export const pageSize = 5;
const batchSize = 15;
const retryDelays = [10000, 30000];

interface Options {
  opponents: number[];
  current: number;
  signal: AbortSignal;
  load: (ids: number[]) => Promise<Sample[]>;
  request: (tasks: Task[]) => Promise<{ records: Sample[]; error: string | null }>;
  save: (records: Sample[]) => Promise<void>;
  progress: (page: number, done: number, total: number, retry: number) => void;
}

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    }
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
  });
}

// Firestore is the checkpoint. Keep only one page of raw responses in memory.
export async function backfillHistory({
  opponents,
  current,
  signal,
  load,
  request,
  save,
  progress,
}: Options) {
  const ids = [...new Set(opponents)];
  const perPerson = pending(ids.slice(0, 1), current, []).length;
  const total = ids.length * perPerson;
  let sent = false;
  for (let offset = 0; offset < ids.length && !signal.aborted; offset += pageSize) {
    const group = ids.slice(offset, offset + pageSize);
    let queue = pending(group, current, await load(group));
    const pageEnd = (offset + group.length) * perPerson;
    let retries = 0;
    const report = () => progress(offset / pageSize + 1, pageEnd - queue.length, total, retries);
    report();
    while (queue.length && !signal.aborted) {
      if (sent) await wait(retryDelays[retries - 1] ?? 3000, signal);
      if (signal.aborted) return;
      const batch = queue.slice(0, Math.ceil(batchSize / 2 ** retries));
      sent = true;
      const { records, error } = await request(batch);
      if (records.length) {
        await save(records);
        const saved = new Set(records.map(keyOf));
        queue = queue.filter((t) => !saved.has(keyOf(t)));
      }
      if (!error && records.length === batch.length) {
        retries = 0;
        report();
        continue;
      }
      if (
        (error !== "Timeout" && error !== "Invalid response or network error") ||
        retries >= retryDelays.length
      ) {
        throw Error(error || "Incomplete MR response");
      }
      retries++;
      report();
    }
  }
}
