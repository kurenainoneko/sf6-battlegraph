import { describe, expect, it, vi } from "vitest";
import { validateResult } from "../app/requestHistory";
import {
  keyOf,
  pending,
  preferIncoming,
  ratings,
  readSample,
  sample,
  summarize,
  type Task,
} from "../domain/buckler/mrHistory";
import { exportFirestoreArchive } from "../domain/storage/exportArchive";
import { extractObservedPeaks } from "../domain/storage/historyImport";
import { buildRestorePlan } from "../domain/storage/restoreArchive";
import { collectHistory } from "./mrHistory";

const peak: Task = { opponent: 200, act: 13, metric: "peak" };
const latest: Task = { ...peak, metric: "latest" };
const job = { token: "test", owner: 100, current: 14, tasks: [peak, latest] };
const time = "2026-11-02T00:00:00.000Z";
const raw = (values: number[]) =>
  JSON.stringify({
    response: {
      character_league_infos: values.map((mr, id) => ({
        character_id: id + 1,
        character_name: `C${id}`,
        league_info: { master_rating: mr },
        is_played: true,
      })),
    },
  });
const saved = sample(peak, 14, time, raw([1532, 1600, 0]));
const pause = async () => {};
describe("opponent MR history", () => {
  it("requests latest for all Acts and peak only from Act 11", async () => {
    const tasks = pending([200], 14, []);
    expect(tasks).toHaveLength(18);
    expect(tasks.filter((t) => t.metric === "peak").map((t) => t.act)).toEqual([14, 13, 12, 11]);
    expect(pending([200], 10, []).every((t) => t.metric === "latest")).toBe(true);
    const fetcher = vi.fn(async () => new Response(raw([0])));
    const result = await collectHistory({ ...job, tasks }, 100, "ja-jp", fetcher, pause);
    expect(fetcher).toHaveBeenCalledTimes(18);
    expect(pending([200], 14, result.records)).toEqual([]);
    expect(pending([200], 14, result.records.slice(0, -1))).toEqual([{ ...latest, act: 1 }]);
  });
  it("keeps legacy data readable without mixing early values into peak MR", () => {
    const legacy = sample({ ...peak, act: 10 }, 14, time, raw([2000]));
    const old = sample({ ...latest, act: 10 }, 14, time, raw([1800]));
    const data = summarize([readSample(keyOf(legacy), legacy), old, saved], 200);
    expect(data.best?.mr).toBe(1600);
    expect(data.bestLatest).toMatchObject({ mr: 1800, act: 10 });
    expect(data.acts.get(10)?.get(1)?.peak).toBeUndefined();
    expect(summarize([old], 200).best).toBeUndefined();
  });
  it("uses independent endpoints with the same Act and peak flag", async () => {
    const fetcher = vi.fn(
      async (url: RequestInfo | URL, _init?: RequestInit) =>
        new Response(String(url).endsWith("leagueinfo") ? raw([1514]) : raw([1532])),
    );
    const result = await collectHistory(job, 100, "ja-jp", fetcher, pause);
    expect(fetcher.mock.calls.map(([path]) => path)).toEqual([
      "/6/buckler/api/profile/play/act/highest/master_rating_info",
      "/6/buckler/api/profile/play/act/leagueinfo",
    ]);
    for (const [, init] of fetcher.mock.calls)
      expect(JSON.parse(String(init?.body))).toEqual({
        targetShortId: 200,
        targetSeasonId: 13,
        locale: "ja-jp",
        peak: false,
      });
    expect(summarize(validateResult(job, result), 200).acts.get(13)?.get(1)).toMatchObject({
      peak: 1532,
      latest: 1514,
    });
  });
  it("keeps partial successes and stops at rate limits", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response(raw([1532])))
      .mockResolvedValueOnce(new Response("", { status: 429 }));
    const result = await collectHistory(
      { ...job, tasks: [peak, latest, { ...peak, act: 12 }] },
      100,
      "ja-jp",
      fetcher,
      pause,
    );
    expect(result.records).toHaveLength(1);
    expect(result.error).toBe("HTTP 429");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("does not infer participation from zero and rejects malformed data", () => {
    expect(ratings(raw([0]), peak)[0].mr).toBeNull();
    for (const text of ["{}", raw([]), raw([-2]), '{"statusCode":401}'])
      expect(() => ratings(text, peak)).toThrow();
  });
  it("ranks only peaks, separately by opponent and character", () => {
    const result = summarize(
      [
        saved,
        sample({ ...peak, act: 12 }, 14, time, raw([1570])),
        sample(latest, 14, time, raw([1850])),
        sample({ ...peak, opponent: 201 }, 14, time, raw([2100])),
      ],
      200,
    );
    expect(result.best).toMatchObject({ mr: 1600, act: 13 });
    expect(result.peaks.get(1)).toMatchObject({ mr: 1570, act: 12 });
    expect(result.peaks.has(3)).toBe(false);
  });
  it("skips closed records, rechecks after rollover and expires current records", () => {
    const observed = sample(peak, 13, time, saved.raw);
    expect(pending([200, 200], 13, [observed], Date.parse(time))).toHaveLength(15);
    expect(pending([200], 13, [observed], Date.parse(time) + 86400000)).toContainEqual(peak);
    expect(pending([200], 14, [observed])).toContainEqual(peak);
    expect(pending([200], 14, [saved])).not.toContainEqual(peak);
    expect(pending([200], 14, [saved])).toContainEqual(latest);
    expect(preferIncoming(saved, observed)).toBe(false);
  });
  it("rejects unsolicited or corrupt entries", () => {
    expect(() => readSample(keyOf(saved), { ...saved, raw: raw([1000]) })).toThrow();
    expect(() =>
      validateResult(job, { token: "wrong", owner: 100, records: [saved], error: null }),
    ).toThrow();
    expect(() => validateResult(job, { ...job, records: [saved, saved], error: null })).toThrow();
  });
  it("round trips history in a v2 archive and imports legacy observations separately", async () => {
    const doc = { path: `players/100/opponentMrActs/${keyOf(saved)}`, data: saved };
    const archive = await exportFirestoreArchive(
      {
        getDocument: async (path) => ({ path, data: {} }),
        listDocuments: async (path) => (path.endsWith("opponentMrActs") ? [doc] : []),
      },
      100,
      time,
    );
    expect(archive.version).toBe(2);
    expect(
      buildRestorePlan(JSON.parse(JSON.stringify(archive)), 100).writesBeforeManifest,
    ).toContainEqual(doc);
    expect(() => buildRestorePlan({ ...archive, version: 1 }, 100)).toThrow();
    archive.documents.push({
      path: "players/100/snapshots/S/pages/opponent_peak_000",
      data: {
        sourceType: "opponent-peak",
        actId: 13,
        opponentUserCode: 200,
        fetchedAt: time,
        raw: JSON.parse(saved.raw),
      },
    });
    archive.documentCount++;
    expect(extractObservedPeaks(archive, 100, new Set([200])).records[0].observedAct).toBe(13);
    expect(() => extractObservedPeaks(archive, 101, new Set([200]))).toThrow();
  });
});
