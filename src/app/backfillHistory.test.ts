import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keyOf, pending, type Sample, sample, type Task } from "../domain/buckler/mrHistory";
import { backfillHistory, historyDeadline, historyPlan } from "./backfillHistory";

function setup() {
  const control = new AbortController();
  const opponents = [2, 3, 4, 5, 6, 7, 7];
  const stored: Sample[] = [];
  const make = (task: Task) =>
    sample(
      task,
      14,
      new Date().toISOString(),
      JSON.stringify({
        response: {
          character_league_infos: [
            { character_id: 1, character_name: "A", league_info: { master_rating: 0 } },
          ],
        },
      }),
    );
  const options = {
    opponents,
    current: 14,
    signal: control.signal,
    load: vi.fn(async (ids: number[]) => stored.filter((s) => ids.includes(s.opponent))),
    request: vi.fn(
      async (tasks: Task[]): Promise<{ records: Sample[]; error: string | null }> => ({
        records: tasks.map(make),
        error: null,
      }),
    ),
    save: vi.fn(async (records: Sample[]) => {
      stored.push(...records);
    }),
    progress: vi.fn(),
  };
  return { options, stored, control, make };
}

describe("automatic MR backfill", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  it("keeps a complete page complete after 24 hours and offers exactly ten optional refreshes", async () => {
    const { options, make, stored } = setup();
    const ids = options.opponents.slice(0, 5);
    stored.push(...pending(ids, 14, []).map(make));
    vi.setSystemTime(Date.now() + 86400000);
    const plan = historyPlan(ids, 14, stored, false);
    expect(plan.tasks).toHaveLength(0);
    expect(plan.missing).toHaveLength(0);
    expect(plan.closed).toHaveLength(0);
    expect(plan.refresh).toHaveLength(10);
    await backfillHistory({ ...options, opponents: ids });
    expect(options.request).not.toHaveBeenCalled();
    const run = backfillHistory({ ...options, opponents: ids, refreshCurrent: true });
    await vi.runAllTimersAsync();
    await run;
    expect(options.request.mock.calls.flatMap(([tasks]) => tasks)).toEqual(plan.refresh);
  });
  it("separates missing samples from previous Act observations needing a recheck", () => {
    const { make } = setup();
    const records = pending([2], 14, []).map(make);
    const plan = historyPlan([2], 15, records, false);
    expect(plan.tasks).toHaveLength(4);
    expect(plan.missing.map((t) => t.act)).toEqual([15, 15]);
    expect(plan.closed.map((t) => t.act)).toEqual([14, 14]);
    expect(plan.refresh).toHaveLength(0);
  });
  it("skips a cached first page and limits batches on a partial last page", async () => {
    const { options, stored, make } = setup();
    stored.push(...pending(options.opponents.slice(0, 5), 14, []).map(make));
    const run = backfillHistory(options);
    await vi.advanceTimersByTimeAsync(2999);
    expect(options.request).toHaveBeenCalledTimes(1);
    await vi.runAllTimersAsync();
    await run;
    expect(options.request.mock.calls.map(([tasks]) => tasks.length)).toEqual([8, 8, 2]);
    expect(options.progress).toHaveBeenLastCalledWith(2, 108, 108, 0);
    await backfillHistory(options);
    expect(options.request).toHaveBeenCalledTimes(3);
  });
  it("saves partial results, backs off and retries only missing tasks", async () => {
    const { options, stored, make } = setup();
    options.request.mockImplementationOnce(async (tasks) => ({
      records: tasks.slice(0, 5).map(make),
      error: "Timeout",
    }));
    const run = backfillHistory(options);
    await vi.advanceTimersByTimeAsync(9999);
    expect(stored).toHaveLength(5);
    expect(options.request).toHaveBeenCalledTimes(1);
    await vi.runAllTimersAsync();
    await run;
    expect(options.request.mock.calls[1][0]).toHaveLength(4);
    expect(stored).toHaveLength(108);
    expect(new Set(stored.map(keyOf)).size).toBe(108);
  });
  it("finishes a full page without sending ten tasks to a single tab", async () => {
    const { options, stored, make } = setup();
    const stage = vi.fn();
    options.request.mockImplementation(async (tasks) => {
      if (tasks.length >= 10) throw Error("tab closed");
      return { records: tasks.map(make), error: null };
    });
    const run = backfillHistory({ ...options, opponents: options.opponents.slice(0, 5), stage });
    await vi.runAllTimersAsync();
    await run;
    expect(stored).toHaveLength(90);
    expect(stage.mock.calls.slice(0, 4)).toEqual([
      ["load", 1],
      ["request", 8],
      ["save", 8],
      ["wait", 3],
    ]);
    expect(options.progress).toHaveBeenLastCalledWith(1, 90, 90, 0);
  });
  it("continues when timeouts keep returning saved progress", async () => {
    const { options, stored, make } = setup();
    options.request.mockImplementation(async (tasks) => ({
      records: [make(tasks[0])],
      error: tasks.length > 1 ? "Timeout" : null,
    }));
    const run = backfillHistory({ ...options, opponents: [2] });
    await vi.runAllTimersAsync();
    await run;
    expect(new Set(stored.map(keyOf)).size).toBe(18);
  });
  it.each([
    ["Timeout", 3],
    ["Invalid response or network error", 3],
    ["HTTP 429", 1],
    ["HTTP 403", 1],
    ["Invalid MR response", 1],
  ] as const)("stops on %s", async (error, calls) => {
    const { options } = setup();
    options.request.mockResolvedValue({ records: [], error });
    const run = expect(backfillHistory(options)).rejects.toThrow(error);
    await vi.runAllTimersAsync();
    await run;
    expect(options.request).toHaveBeenCalledTimes(calls);
    expect(options.save).not.toHaveBeenCalled();
  });
  it("finishes the active batch on pause and resumes from saved history", async () => {
    const { options, control, stored, make } = setup();
    options.request.mockImplementationOnce(async (tasks) => {
      control.abort();
      return { records: tasks.map(make), error: null };
    });
    await backfillHistory(options);
    expect(stored).toHaveLength(8);
    const resumed = backfillHistory({ ...options, signal: new AbortController().signal });
    await vi.runAllTimersAsync();
    await resumed;
    expect(stored).toHaveLength(108);
    expect(new Set(stored.map(keyOf)).size).toBe(108);
  });
  it("interrupts a retry delay immediately", async () => {
    const { options, control } = setup();
    options.request.mockResolvedValue({ records: [], error: "Timeout" });
    const run = backfillHistory(options);
    await vi.advanceTimersByTimeAsync(1);
    control.abort();
    await run;
    expect(options.request).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("bounds an unresponsive store operation and signals late callbacks", async () => {
    const run = vi.fn((_signal: AbortSignal) => new Promise<void>(() => {}));
    const result = expect(historyDeadline(run)).rejects.toThrow("Firestore timeout");
    await vi.advanceTimersByTimeAsync(60000);
    await result;
    expect(run.mock.calls[0][0].aborted).toBe(true);
    expect(await historyDeadline(async () => 1)).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("stops before the next request if persistence fails", async () => {
    const { options } = setup();
    options.save.mockRejectedValue(Error("write failed"));
    await expect(backfillHistory(options)).rejects.toThrow("write failed");
    expect(options.request).toHaveBeenCalledTimes(1);
  });
});
