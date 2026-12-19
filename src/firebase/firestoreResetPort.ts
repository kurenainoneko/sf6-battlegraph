import { doc, type Firestore, writeBatch } from "firebase/firestore/lite";
import type { ResetDeletePort } from "../domain/storage/resetPlayerData";

export function createFirestoreResetPort(db: Firestore): ResetDeletePort {
  return {
    async delete(paths) {
      const batch = writeBatch(db);
      for (const path of paths) batch.delete(doc(db, path));
      await batch.commit();
    },
  };
}
