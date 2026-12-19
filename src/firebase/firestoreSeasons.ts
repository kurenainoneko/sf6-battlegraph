import { doc, type Firestore, getDoc, serverTimestamp, setDoc } from "firebase/firestore/lite";
import { parseSeasons, type Season, seasonsDocument } from "../domain/statistics/seasons";

export function seasonsPath(userCode: number) {
  return `players/${userCode}/settings/seasons`;
}

export async function loadSeasons(db: Firestore, userCode: number): Promise<Season[]> {
  const snapshot = await getDoc(doc(db, seasonsPath(userCode)));
  return snapshot.exists() ? parseSeasons(snapshot.data()) : [];
}

export async function saveSeasons(db: Firestore, userCode: number, seasons: Season[]) {
  // merge keeps document fields written by newer versions; the list itself is replaced.
  await setDoc(
    doc(db, seasonsPath(userCode)),
    { ...seasonsDocument(seasons), updatedAt: serverTimestamp() },
    { merge: true },
  );
}
