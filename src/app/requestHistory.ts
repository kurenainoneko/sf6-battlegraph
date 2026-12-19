import {
  buildBucklerLaunchUrl,
  COLLECTOR_MESSAGE_TYPE,
  createCollectorStartMessage,
  readCollectorStatusMessage,
} from "../collector/bridge";
import { historyParam, type Job, type Result } from "../collector/mrHistory";
import { keyOf, readSample, type Task } from "../domain/buckler/mrHistory";

export function validateResult(job: Job, result: Result) {
  if (
    result.owner !== job.owner ||
    result.token !== job.token ||
    !Array.isArray(result.records) ||
    result.records.length > job.tasks.length ||
    !(result.error === null || typeof result.error === "string")
  )
    throw Error("Invalid MR result");
  const expected = new Set(job.tasks.map(keyOf));
  return result.records.map((record) => {
    if (!expected.delete(keyOf(record)) || record.observedAct !== job.current)
      throw Error("Unexpected MR result");
    return readSample(keyOf(record), record);
  });
}
export function requestHistory(owner: number, current: number, tasks: Task[]) {
  const job = { owner, current, tasks, token: crypto.randomUUID() };
  const url = new URL(buildBucklerLaunchUrl(owner, window.location.origin));
  const hash = new URLSearchParams(url.hash.slice(1));
  hash.set(historyParam, JSON.stringify(job));
  url.hash = hash.toString();
  return new Promise<Result>((resolve, reject) => {
    let needsLogin = false;
    function finish() {
      window.removeEventListener("message", receive);
      window.clearTimeout(timer);
    }
    function receive(e: MessageEvent) {
      if (e.origin !== window.location.origin || e.source !== window) return;
      const status = readCollectorStatusMessage(e.origin, e.data, window.location.origin);
      if (status?.status === "authentication-required") needsLogin = true;
      if (status?.status === "error") {
        finish();
        reject(Error(status.message));
        return;
      }
      const result = e.data?.history;
      if (
        e.data?.type !== COLLECTOR_MESSAGE_TYPE ||
        e.data?.version !== 1 ||
        result?.token !== job.token
      )
        return;
      finish();
      try {
        resolve({ ...result, records: validateResult(job, result) });
      } catch (error) {
        reject(error);
      }
    }
    const timer = window.setTimeout(() => {
      finish();
      if (needsLogin) reject(Error("Buckler login required"));
      else resolve({ token: job.token, owner, records: [], error: "Timeout" });
    }, 150000);
    window.addEventListener("message", receive);
    window.postMessage(createCollectorStartMessage(url.toString()), window.location.origin);
  });
}
