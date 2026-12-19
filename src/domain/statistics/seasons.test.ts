import { describe, expect, it } from "vitest";
import {
  addSeason,
  isOpenEnded,
  matchesInPeriod,
  nextSeasonName,
  parseSeasons,
  parseTokyoDateTime,
  removeSeason,
  type Season,
  selectedPeriod,
} from "./seasons";

const s1: Season = { id: "a", name: "シーズン1", startsAtEpoch: 100 };
const s2: Season = { id: "b", name: "シーズン2", startsAtEpoch: 200 };
const matches = [50, 100, 150, 199, 200, 300].map((playedAtEpoch) => ({ playedAtEpoch }));

describe("seasons", () => {
  it("parses stored seasons in start order, skipping malformed entries and keeping extra fields", () => {
    expect(
      parseSeasons({
        seasons: [s2, { id: "", name: "x", startsAtEpoch: 1 }, { ...s1, note: "keep" }, "bad"],
      }),
    ).toEqual([{ ...s1, note: "keep" }, s2]);
    expect(parseSeasons(undefined)).toEqual([]);
    expect(parseSeasons({ seasons: "x" })).toEqual([]);
  });

  it("selects each season until the next one starts", () => {
    const seasons = [s2, s1];
    expect(selectedPeriod(seasons, "current")).toEqual({ from: 200, to: undefined });
    expect(selectedPeriod(seasons, { seasonId: "a" })).toEqual({ from: 100, to: 200 });
    expect(selectedPeriod(seasons, "before")).toEqual({ to: 100 });
    expect(selectedPeriod(seasons, "all")).toEqual({});
    expect(selectedPeriod([], "current")).toEqual({});
    // A season deleted elsewhere falls back to the latest one.
    expect(selectedPeriod(seasons, { seasonId: "gone" })).toEqual({ from: 200, to: undefined });
  });

  it("filters matches with an inclusive start and exclusive end", () => {
    const at = (period: ReturnType<typeof selectedPeriod>) =>
      matchesInPeriod(matches, period).map((match) => match.playedAtEpoch);
    expect(at({ from: 100, to: 200 })).toEqual([100, 150, 199]);
    expect(at({ to: 100 })).toEqual([50]);
    expect(at({})).toEqual([50, 100, 150, 199, 200, 300]);
    expect(isOpenEnded({ from: 200 })).toBe(true);
    expect(isOpenEnded({ from: 100, to: 200 })).toBe(false);
  });

  it("adds and removes seasons", () => {
    expect(addSeason([s2], s1)).toEqual([s1, s2]);
    expect(() => addSeason([s1], { ...s2, startsAtEpoch: 100 })).toThrow(/already starts/);
    expect(() => addSeason([s1], { ...s2, id: "a" })).toThrow(/already exists/);
    expect(removeSeason([s1, s2], "a")).toEqual([s2]);
  });

  it("suggests the next numbered name", () => {
    expect(nextSeasonName([], "シーズン")).toBe("シーズン1");
    expect(nextSeasonName([s1, s2], "シーズン")).toBe("シーズン3");
    expect(nextSeasonName([{ ...s1, name: "Season 5" }], "Season ")).toBe("Season 6");
    expect(nextSeasonName([{ ...s1, name: "新キャラ" }], "シーズン")).toBe("シーズン2");
  });

  it("parses Japan time input", () => {
    expect(parseTokyoDateTime("2026-12-19 09:00")).toBe(Date.UTC(2026, 11, 19, 0, 0) / 1000);
    expect(parseTokyoDateTime("2026-12-19T0:30")).toBe(Date.UTC(2026, 11, 18, 15, 30) / 1000);
    expect(parseTokyoDateTime("2026/12/19 8:04")).toBe(Date.UTC(2026, 11, 18, 23, 4) / 1000);
    expect(parseTokyoDateTime(" 2026/1/5 23:59 ")).toBe(Date.UTC(2026, 0, 5, 14, 59) / 1000);
    expect(parseTokyoDateTime("2026-02-30 10:00")).toBeNull();
    expect(parseTokyoDateTime("2026/12/19 24:00")).toBeNull();
    expect(parseTokyoDateTime("yesterday")).toBeNull();
  });
});
