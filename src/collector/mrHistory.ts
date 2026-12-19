import {
  keyOf,
  limit,
  type Sample,
  sample,
  type Task,
  validId,
  validTask,
} from "../domain/buckler/mrHistory";

export const historyParam = "sf6-mr-history";
export type Job = { token: string; owner: number; current: number; tasks: Task[] };
export type Result = { token: string; owner: number; records: Sample[]; error: string | null };
export async function collectHistory(
  job: Job,
  userCode: number,
  locale: string,
  fetcher: typeof fetch,
  pause = () => new Promise((resolve) => setTimeout(resolve, 750)),
): Promise<Result> {
  if (
    !job ||
    job.owner !== userCode ||
    !validId(job.current) ||
    !Array.isArray(job.tasks) ||
    !job.tasks.length ||
    job.tasks.length > limit ||
    job.tasks.some((t) => !validTask(t) || t.act > job.current || t.opponent === userCode) ||
    new Set(job.tasks.map(keyOf)).size !== job.tasks.length
  )
    throw Error("Invalid history request");
  const records: Sample[] = [];
  const start = Date.now();
  let error: string | null = null;
  for (const [index, task] of job.tasks.entries()) {
    if (Date.now() - start > 90000) {
      error = "Timeout";
      break;
    }
    if (index) await pause();
    try {
      const path = task.metric === "peak" ? "highest/master_rating_info" : "leagueinfo";
      const response = await fetcher(`/6/buckler/api/profile/play/act/${path}`, {
        method: "POST",
        credentials: "same-origin",
        signal: AbortSignal.timeout(12000),
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({
          targetShortId: task.opponent,
          targetSeasonId: task.act,
          locale,
          peak: false,
        }),
      });
      if (!response.ok) {
        error = `HTTP ${response.status}`;
        if (response.status === 404 || response.status === 400) continue;
        break;
      }
      const raw = await response.text();
      try {
        records.push(sample(task, job.current, new Date().toISOString(), raw));
      } catch {
        error = "Invalid MR response";
        if (!raw.trimStart().startsWith("{")) break;
      }
    } catch {
      error = "Invalid response or network error";
      break;
    }
  }
  return { token: job.token, owner: userCode, records, error };
}
