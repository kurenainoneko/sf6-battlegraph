/**
 * Named starting points that split the stored history into seasons. Each season runs
 * until the next one starts; matches are never deleted, only grouped.
 */
export interface Season {
  id: string;
  name: string;
  /** Unix seconds; matches at or after this moment belong to the season. */
  startsAtEpoch: number;
  /** Fields written by newer versions are carried through unchanged. */
  [key: string]: unknown;
}

export interface SeasonsDocument {
  seasons: Season[];
  schemaVersion: 1;
  [key: string]: unknown;
}

export interface MatchPeriod {
  /** Inclusive lower bound in Unix seconds. */
  from?: number;
  /** Exclusive upper bound in Unix seconds. */
  to?: number;
}

/** "current" follows the latest season, "all" ignores seasons, "before" precedes the first. */
export type SeasonSelection = "current" | "all" | "before" | { seasonId: string };

function isSeason(value: unknown): value is Season {
  if (value === null || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === "string" &&
    record.id.length > 0 &&
    typeof record.name === "string" &&
    Number.isSafeInteger(record.startsAtEpoch)
  );
}

/** Reads the stored document, skipping malformed entries instead of failing the page. */
export function parseSeasons(data: unknown): Season[] {
  if (data === null || typeof data !== "object") return [];
  const seasons = (data as Record<string, unknown>).seasons;
  return Array.isArray(seasons) ? sortSeasons(seasons.filter(isSeason)) : [];
}

export function sortSeasons(seasons: Season[]): Season[] {
  return [...seasons].sort(
    (left, right) => left.startsAtEpoch - right.startsAtEpoch || left.id.localeCompare(right.id),
  );
}

export function addSeason(seasons: Season[], season: Season): Season[] {
  if (seasons.some((item) => item.id === season.id))
    throw new Error(`Season ${season.id} already exists`);
  if (seasons.some((item) => item.startsAtEpoch === season.startsAtEpoch))
    throw new Error("A season already starts at that moment");
  return sortSeasons([...seasons, season]);
}

export function removeSeason(seasons: Season[], seasonId: string): Season[] {
  return seasons.filter((season) => season.id !== seasonId);
}

export function seasonsDocument(seasons: Season[]): SeasonsDocument {
  return { seasons: sortSeasons(seasons), schemaVersion: 1 };
}

/** The period a selection covers; an unknown season falls back to the latest one. */
export function selectedPeriod(seasons: Season[], selection: SeasonSelection): MatchPeriod {
  const sorted = sortSeasons(seasons);
  if (selection === "all" || !sorted.length) return {};
  if (selection === "before") return { to: sorted[0].startsAtEpoch };
  const index =
    selection === "current"
      ? sorted.length - 1
      : sorted.findIndex((season) => season.id === selection.seasonId);
  const position = index === -1 ? sorted.length - 1 : index;
  return { from: sorted[position].startsAtEpoch, to: sorted[position + 1]?.startsAtEpoch };
}

/** True when the period reaches the present, so live values such as current LP apply. */
export function isOpenEnded(period: MatchPeriod): boolean {
  return period.to === undefined;
}

export function matchesInPeriod<T extends { playedAtEpoch: number }>(
  matches: T[],
  period: MatchPeriod,
): T[] {
  if (period.from === undefined && period.to === undefined) return matches;
  return matches.filter(
    (match) =>
      (period.from === undefined || match.playedAtEpoch >= period.from) &&
      (period.to === undefined || match.playedAtEpoch < period.to),
  );
}

/** Next default name: one past the highest "<prefix> N" already used. */
export function nextSeasonName(seasons: Season[], prefix: string): string {
  const pattern = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*(\\d+)$`);
  const highest = seasons.reduce((max, season) => {
    const number = Number(pattern.exec(season.name.trim())?.[1] ?? 0);
    return Math.max(max, number);
  }, 0);
  return `${prefix}${Math.max(highest, seasons.length) + 1}`;
}

/**
 * Parses a Japan-time date and time such as "2026/12/19 8:04" (the format shown in the
 * recent-match list) or "2026-12-19 08:04". Returns null when the text is not valid.
 */
export function parseTokyoDateTime(text: string): number | null {
  const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T]+(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  const epoch = Date.UTC(year, month - 1, day, hour - 9, minute) / 1000;
  const check = new Date((epoch + 9 * 3600) * 1000);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute
  )
    return null;
  return epoch;
}
