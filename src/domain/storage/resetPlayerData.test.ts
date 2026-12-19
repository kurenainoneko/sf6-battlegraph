import { describe, expect, it } from "vitest";
import type { FirestoreArchive } from "./exportArchive";
import { buildResetPlan, executeResetPlan, MAX_RESET_DELETES_PER_BATCH } from "./resetPlayerData";

function archive(paths: string[], userCode = 100): FirestoreArchive {
  const documents = paths.map((path) => ({ path, data: {} }));
  return {
    format: "sf6-battlegraph.firestore-archive",
    version: 1,
    userCode,
    exportedAt: "2026-08-13T00:00:00.000Z",
    documentCount: documents.length,
    documents,
  };
}

describe("player data reset", () => {
  it("removes the manifest first, children before parents and the player last", () => {
    const plan = buildResetPlan(
      archive([
        "settings/deployment",
        "players/100",
        "players/100/manifests/matches",
        "players/100/matches/M1",
        "players/100/queryChunks/C1",
        "players/100/snapshots/S1",
        "players/100/snapshots/S1/pages/P1",
        "players/100/snapshots/S1/pages/P1/parts/0001",
        "players/100/syncs/S1",
      ]),
    );
    expect(plan.hasManifest).toBe(true);
    expect(plan.deletePaths).toEqual([
      "players/100/manifests/matches",
      "players/100/snapshots/S1/pages/P1/parts/0001",
      "players/100/snapshots/S1/pages/P1",
      "players/100/matches/M1",
      "players/100/queryChunks/C1",
      "players/100/snapshots/S1",
      "players/100/syncs/S1",
      "players/100",
    ]);
  });

  it("keeps settings and other players out of the plan", () => {
    const plan = buildResetPlan(
      archive(["settings/deployment", "players/1000/matches/M1", "players/100/matches/M1"]),
    );
    expect(plan.deletePaths).toEqual(["players/100/matches/M1"]);
    expect(plan.hasManifest).toBe(false);
  });

  it("deletes in batches and reports progress", async () => {
    const paths = Array.from(
      { length: MAX_RESET_DELETES_PER_BATCH + 1 },
      (_, index) => `players/100/matches/X${index}`,
    );
    const batches: number[] = [];
    const progress: number[] = [];
    await executeResetPlan(
      { delete: async (items) => void batches.push(items.length) },
      buildResetPlan(archive(paths)),
      (completed) => progress.push(completed),
    );
    expect(batches).toEqual([MAX_RESET_DELETES_PER_BATCH, 1]);
    expect(progress).toEqual([MAX_RESET_DELETES_PER_BATCH, MAX_RESET_DELETES_PER_BATCH + 1]);
  });
});
