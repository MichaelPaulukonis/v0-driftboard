import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as admin from "firebase-admin";
import { getFirestore } from "firebase-admin/firestore";
import {
  deserialize,
  dumpDatabase,
  restoreDatabase,
  type DumpFile,
} from "@/scripts/lib/firestore-dump";

// Round trip of scripts/backup-all.ts + scripts/restore-all.ts against the Firestore emulator:
// seed -> dump -> JSON -> wipe -> restore -> dump again, compare.
// Uses its own emulator project so other integration tests' data never mixes in.

const PROJECT = "demo-backup-restore";
const host = process.env.FIRESTORE_EMULATOR_HOST;

let app: admin.app.App;
let db: admin.firestore.Firestore;

async function wipe() {
  const res = await fetch(
    `http://${host}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`,
    { method: "DELETE" },
  );
  expect(res.ok).toBe(true);
}

const created = admin.firestore.Timestamp.fromMillis(1_700_000_000_123);

async function seed() {
  const board = db.doc("boards_current/b1");
  await board.set({
    title: "Board One",
    status: "active",
    createdAt: created,
    updatedAt: created,
    location: new admin.firestore.GeoPoint(41.8, -71.4),
    tags: ["a", { nested: created }],
    meta: { owner: "u1", count: 3, nothing: null },
  });
  await board
    .collection("history")
    .doc("h1")
    .set({
      changeType: "create",
      snapshot: { title: "Board One", createdAt: created },
      at: created,
    });
  await board
    .collection("history")
    .doc("h2")
    .set({
      changeType: "update",
      snapshot: { title: "Board One" },
      at: admin.firestore.Timestamp.fromMillis(1_700_000_100_000),
    });
  await db.doc("cards_current/c1").set({
    title: "Card",
    boardRef: board,
    createdAt: created,
  });
  await db.doc("cards_current/c1/history/h1").set({ changeType: "create" });
  // > 500 docs forces multiple batches.
  const batch = db.batch();
  for (let i = 0; i < 520; i++) {
    batch.set(db.doc(`activities/a${String(i).padStart(3, "0")}`), { i });
  }
  await batch.commit();
}

beforeAll(async () => {
  if (!host)
    throw new Error(
      "FIRESTORE_EMULATOR_HOST not set - run via pnpm test:integration",
    );
  app = admin.initializeApp({ projectId: PROJECT }, "backup-restore-test");
  db = getFirestore(app);
  await wipe();
  await seed();
});

afterAll(async () => {
  await app?.delete();
});

describe("backup-all / restore-all round trip", () => {
  it("restores every doc, subcollection and Firestore type", async () => {
    const before = await dumpDatabase(db, PROJECT);
    expect(before.counts).toEqual({
      activities: 520,
      boards_current: 1,
      "boards_current/{id}/history": 2,
      cards_current: 1,
      "cards_current/{id}/history": 1,
    });

    // Through JSON, exactly as backup-all writes it to disk.
    const fromDisk = JSON.parse(JSON.stringify(before)) as DumpFile;

    await wipe();
    expect((await db.listCollections()).length).toBe(0);

    const restoredCounts = await restoreDatabase(db, fromDisk);
    expect(restoredCounts).toEqual(before.counts);

    const after = await dumpDatabase(db, PROJECT);
    expect(after.collections).toEqual(before.collections);

    const board = (await db.doc("boards_current/b1").get()).data()!;
    expect(board.createdAt).toBeInstanceOf(admin.firestore.Timestamp);
    expect(board.createdAt.isEqual(created)).toBe(true);
    expect(board.location).toBeInstanceOf(admin.firestore.GeoPoint);
    expect(board.tags[1].nested).toBeInstanceOf(admin.firestore.Timestamp);
    expect(board.meta).toEqual({ owner: "u1", count: 3, nothing: null });

    const h1 = (await db.doc("boards_current/b1/history/h1").get()).data()!;
    expect(h1.snapshot.createdAt.isEqual(created)).toBe(true);

    const card = (await db.doc("cards_current/c1").get()).data()!;
    expect(card.boardRef).toBeInstanceOf(admin.firestore.DocumentReference);
    expect(card.boardRef.path).toBe("boards_current/b1");
  });

  it("deserialize leaves plain objects without __type untouched", () => {
    expect(deserialize({ a: [1, "x", { b: null }] }, db)).toEqual({
      a: [1, "x", { b: null }],
    });
  });
});
