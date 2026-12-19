import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keyOf, pending, type Sample, sample, type Task } from "../domain/buckler/mrHistory";
import { backfillHistory } from "./backfillHistory";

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
  it("skips a cached first page and limits batches on a partial last page", async () => {
    const { options, stored, make } = setup();
    stored.push(...pending(options.opponents.slice(0, 5), 14, []).map(make));
    const run = backfillHistory(options);
    await vi.advanceTimersByTimeAsync(2999);
    expect(options.request).toHaveBeenCalledTimes(1);
    await vi.runAllTimersAsync();
    await run;
    expect(options.request.mock.calls.map(([tasks]) => tasks.length)).toEqual([15, 3]);
    expect(options.progress).toHaveBeenLastCalledWith(2, 108, 108, 0);
    await backfillHistory(options);
    expect(options.request).toHaveBeenCalledTimes(2);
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
    expect(options.request.mock.calls[1][0]).toHaveLength(8);
    expect(stored).toHaveLength(108);
    expect(new Set(stored.map(keyOf)).size).toBe(108);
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
    expect(stored).toHaveLength(15);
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
  it("stops before the next request if persistence fails", async () => {
    const { options } = setup();
    options.save.mockRejectedValue(Error("write failed"));
    await expect(backfillHistory(options)).rejects.toThrow("write failed");
    expect(options.request).toHaveBeenCalledTimes(1);
  });
});
