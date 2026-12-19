import type { FirestoreArchive } from "./exportArchive";

/** Firestore allows 500 writes per batch; deletes stay below it like restore writes do. */
export const MAX_RESET_DELETES_PER_BATCH = 450;

export interface ResetPlan {
  userCode: number;
  /** Every stored document of the player, manifest first and the player document last. */
  deletePaths: string[];
  /** False when an earlier reset already removed the manifest and only leftovers remain. */
  hasManifest: boolean;
}

export interface ResetDeletePort {
  delete(paths: string[]): Promise<void>;
}

function depth(path: string) {
  return path.split("/").length;
}

/**
 * Plans the removal of everything stored for one player. Deployment settings and
 * administrators live outside the player and are kept.
 */
export function buildResetPlan(archive: FirestoreArchive): ResetPlan {
  const base = `players/${archive.userCode}`;
  const manifestPath = `${base}/manifests/matches`;
  const paths = archive.documents
    .map((document) => document.path)
    .filter((path) => path === base || path.startsWith(`${base}/`));
  const hasManifest = paths.includes(manifestPath);
  const rest = paths
    .filter((path) => path !== manifestPath)
    .sort((left, right) => depth(right) - depth(left) || left.localeCompare(right));
  return {
    userCode: archive.userCode,
    // Removing the manifest first stops readers from loading a half-deleted generation.
    deletePaths: hasManifest ? [manifestPath, ...rest] : rest,
    hasManifest,
  };
}

export async function executeResetPlan(
  port: ResetDeletePort,
  plan: ResetPlan,
  onProgress?: (completed: number, total: number) => void,
): Promise<void> {
  const total = plan.deletePaths.length;
  let completed = 0;
  for (let offset = 0; offset < total; offset += MAX_RESET_DELETES_PER_BATCH) {
    const paths = plan.deletePaths.slice(offset, offset + MAX_RESET_DELETES_PER_BATCH);
    await port.delete(paths);
    completed += paths.length;
    onProgress?.(completed, total);
  }
}
