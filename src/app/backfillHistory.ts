import { keyOf, pending, type Sample, type Task } from "../domain/buckler/mrHistory";

export const pageSize = 5;
const batchSize = 8;
const retryDelays = [10000, 30000];

export function historyPlan(
  ids: number[],
  current: number,
  cache: Sample[],
  refreshCurrent: boolean,
  now = Date.now(),
) {
  const keys = new Set(cache.map(keyOf));
  const missing: Task[] = [];
  const closed: Task[] = [];
  const refresh: Task[] = [];
  const tasks = pending(ids, current, cache, now).filter((task) => {
    if (!keys.has(keyOf(task))) missing.push(task);
    else if (task.act < current) closed.push(task);
    else {
      refresh.push(task);
      return refreshCurrent;
    }
    return true;
  });
  return { tasks, missing, closed, refresh };
}

interface Options {
  refreshCurrent?: boolean;
  opponents: number[];
  current: number;
  signal: AbortSignal;
  load: (ids: number[]) => Promise<Sample[]>;
  request: (tasks: Task[]) => Promise<{ records: Sample[]; error: string | null }>;
  save: (records: Sample[]) => Promise<void>;
  stage?: (phase: "load" | "request" | "save" | "wait", count: number) => void;
  progress: (page: number, done: number, total: number, retry: number) => void;
}

// The Firestore Lite SDK cannot cancel a submitted commit. Stop the loop and
// re-read on resume, and prevent late transaction callbacks from staging writes.
export async function historyDeadline<T>(operation: (signal: AbortSignal) => Promise<T>) {
  const control = new AbortController();
  const timer = setTimeout(() => control.abort(), 60000);
  try {
    const timeout = new Promise<never>((_, reject) => {
      control.signal.addEventListener("abort", () => reject(Error("Firestore timeout (60s)")), {
        once: true,
      });
    });
    return await Promise.race([operation(control.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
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
  refreshCurrent = false,
  current,
  signal,
  load,
  request,
  save,
  stage,
  progress,
}: Options) {
  const ids = [...new Set(opponents)];
  const perPerson = pending(ids.slice(0, 1), current, []).length;
  const total = ids.length * perPerson;
  let sent = false;
  for (let offset = 0; offset < ids.length && !signal.aborted; offset += pageSize) {
    const group = ids.slice(offset, offset + pageSize);
    stage?.("load", offset / pageSize + 1);
    let queue = historyPlan(group, current, await load(group), refreshCurrent).tasks;
    const pageEnd = (offset + group.length) * perPerson;
    let retries = 0;
    const report = () => progress(offset / pageSize + 1, pageEnd - queue.length, total, retries);
    report();
    while (queue.length && !signal.aborted) {
      if (sent) {
        const delay = retryDelays[retries - 1] ?? 3000;
        stage?.("wait", delay / 1000);
        await wait(delay, signal);
      }
      if (signal.aborted) return;
      const batch = queue.slice(0, Math.ceil(batchSize / 2 ** retries));
      stage?.("request", batch.length);
      sent = true;
      const { records, error } = await request(batch);
      if (records.length) {
        stage?.("save", records.length);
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
        (!records.length && retries >= retryDelays.length)
      ) {
        report();
        stage?.("request", batch.length);
        throw Error(error || "Incomplete MR response");
      }
      retries = records.length ? 1 : retries + 1;
      report();
    }
  }
}
