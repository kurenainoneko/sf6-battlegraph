import { readFileSync } from "node:fs";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import { deleteApp, initializeApp } from "firebase/app";
import { deleteDoc, doc, getDoc, setDoc } from "firebase/firestore";
import * as lite from "firebase/firestore/lite";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { sample } from "../src/domain/buckler/mrHistory";
import { createFirestoreRestorePort } from "../src/firebase/firestoreRestorePort";
import { loadHistory, saveHistory } from "../src/firebase/mrHistory";

const PROJECT_ID = "demo-sf6-battlegraph";
let environment: RulesTestEnvironment;

beforeAll(async () => {
  environment = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: readFileSync("firestore.rules", "utf8") },
  });
});

afterEach(async () => environment.clearFirestore());
afterAll(async () => environment.cleanup());

async function seed(visibility: "private" | "public") {
  await environment.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "settings", "deployment"), { visibility });
    await setDoc(doc(db, "admins", "admin-user"), { createdAt: 1 });
    await setDoc(doc(db, "players", "100"), { userCode: "100" });
    await setDoc(doc(db, "players", "100", "matches", "REPLAY1"), { replayId: "REPLAY1" });
  });
}

describe("Firestore security rules", () => {
  it("denies private data reads to signed-out and non-admin users", async () => {
    await seed("private");
    await assertFails(
      getDoc(doc(environment.unauthenticatedContext().firestore(), "players", "100")),
    );
    await assertFails(
      getDoc(
        doc(
          environment.authenticatedContext("ordinary-user").firestore(),
          "players",
          "100",
          "matches",
          "REPLAY1",
        ),
      ),
    );
  });

  it("allows an administrator to read and write player data", async () => {
    await seed("private");
    const db = environment.authenticatedContext("admin-user").firestore();
    await assertSucceeds(getDoc(doc(db, "players", "100")));
    await assertSucceeds(
      setDoc(doc(db, "players", "100", "matches", "REPLAY2"), { replayId: "REPLAY2" }),
    );
    await assertSucceeds(deleteDoc(doc(db, "players", "100", "matches", "REPLAY1")));
  });

  it("allows public data reads but never public writes", async () => {
    await seed("public");
    const publicDb = environment.unauthenticatedContext().firestore();
    await assertSucceeds(getDoc(doc(publicDb, "players", "100")));
    await assertSucceeds(getDoc(doc(publicDb, "players", "100", "matches", "REPLAY1")));
    await assertFails(
      setDoc(doc(publicDb, "players", "100", "matches", "REPLAY2"), { replayId: "REPLAY2" }),
    );
  });

  it("lets users inspect only their own admin registration", async () => {
    await seed("private");
    await assertSucceeds(
      getDoc(
        doc(environment.authenticatedContext("admin-user").firestore(), "admins", "admin-user"),
      ),
    );
    await assertFails(
      getDoc(
        doc(environment.authenticatedContext("ordinary-user").firestore(), "admins", "admin-user"),
      ),
    );
    await assertFails(
      setDoc(
        doc(
          environment.authenticatedContext("ordinary-user").firestore(),
          "admins",
          "ordinary-user",
        ),
        {},
      ),
    );
    await assertFails(
      setDoc(
        doc(environment.authenticatedContext("admin-user").firestore(), "admins", "ordinary-user"),
        {},
      ),
    );
  });

  it("allows only administrators to switch a valid deployment visibility", async () => {
    await seed("private");
    const adminDb = environment.authenticatedContext("admin-user").firestore();
    await assertSucceeds(setDoc(doc(adminDb, "settings", "deployment"), { visibility: "public" }));
    await assertFails(setDoc(doc(adminDb, "settings", "deployment"), { visibility: "friends" }));
    await assertFails(
      setDoc(
        doc(
          environment.authenticatedContext("ordinary-user").firestore(),
          "settings",
          "deployment",
        ),
        { visibility: "public" },
      ),
    );
  });

  it("denies access to paths outside the application data model", async () => {
    await seed("public");
    await assertFails(
      getDoc(doc(environment.unauthenticatedContext().firestore(), "unexpected", "document")),
    );
    await assertFails(
      setDoc(
        doc(environment.authenticatedContext("admin-user").firestore(), "unexpected", "document"),
        {},
      ),
    );
  });
});

it("updates only MR documents and protects newer history during restore", async () => {
  await seed("private");
  const app = initializeApp({ projectId: PROJECT_ID }, "history-rules");
  try {
    const db = lite.getFirestore(app);
    const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080").split(":");
    lite.connectFirestoreEmulator(db, host, Number(port), { mockUserToken: { sub: "admin-user" } });
    const task = { opponent: 200, act: 13, metric: "peak" } as const;
    const raw = JSON.stringify({
      response: {
        character_league_infos: [
          { character_id: 3, character_name: "C", league_info: { master_rating: 1532 } },
        ],
      },
    });
    const record = sample(task, 14, "2026-11-03T00:00:00.000Z", raw);
    await saveHistory(db, 100, [
      record,
      sample({ ...task, metric: "latest" }, 14, record.fetchedAt, raw),
    ]);
    const path = "players/100/opponentMrActs/200_13_peak";
    await createFirestoreRestorePort(db).commit([
      { path, data: sample(task, 13, "2026-10-03T00:00:00.000Z", raw) },
    ]);
    const results = await loadHistory(db, 100, [200]);
    expect(results).toHaveLength(2);
    expect(results).toContainEqual(record);
    expect((await lite.getDoc(lite.doc(db, "players/100/matches/REPLAY1"))).data()).toEqual({
      replayId: "REPLAY1",
    });
    await assertFails(getDoc(doc(environment.unauthenticatedContext().firestore(), path)));
    await assertFails(
      setDoc(doc(environment.authenticatedContext("other").firestore(), path), record),
    );
  } finally {
    await deleteApp(app);
  }
});
