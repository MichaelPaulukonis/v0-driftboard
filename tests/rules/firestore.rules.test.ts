import { readFileSync } from "node:fs";
import path from "node:path";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  writeBatch,
  updateDoc,
  where,
} from "firebase/firestore";
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";

// Run with `pnpm test:rules` (needs Java + Firebase CLI; starts the Firestore emulator).

let env: RulesTestEnvironment;

const ALICE = "alice"; // board owner
const BOB = "bob"; // editor
const CAROL = "carol"; // viewer
const DAVE = "dave"; // stranger, no membership
const MALLORY = "mallory"; // owns a different board (bA), attacker in escalation tests

const db = (uid: string) => env.authenticatedContext(uid).firestore();

const createFields = (uid: string) => ({
  status: "active",
  createdAt: serverTimestamp(),
  updatedAt: serverTimestamp(),
  createdBy: uid,
  updatedBy: uid,
});

const updateFields = (uid: string) => ({
  status: "active",
  updatedAt: serverTimestamp(),
  updatedBy: uid,
});

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-driftboard",
    firestore: {
      rules: readFileSync(
        path.resolve(__dirname, "../../firestore.rules"),
        "utf8",
      ),
    },
  });
});

afterAll(async () => {
  await env?.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const admin = ctx.firestore();
    const base = { status: "active" };

    await setDoc(doc(admin, "boards_current/b1"), {
      ...base,
      userId: ALICE,
      ownerId: ALICE,
      name: "B1",
    });
    await setDoc(doc(admin, "boards_current/bA"), {
      ...base,
      userId: MALLORY,
      ownerId: MALLORY,
      name: "BA",
    });

    await setDoc(doc(admin, `board_memberships/b1_${ALICE}`), {
      boardId: "b1",
      userId: ALICE,
      role: "owner",
    });
    await setDoc(doc(admin, `board_memberships/b1_${BOB}`), {
      boardId: "b1",
      userId: BOB,
      role: "editor",
    });
    await setDoc(doc(admin, `board_memberships/b1_${CAROL}`), {
      boardId: "b1",
      userId: CAROL,
      role: "viewer",
    });

    await setDoc(doc(admin, "lists_current/l1"), {
      ...base,
      boardId: "b1",
      createdBy: ALICE,
      title: "L1",
    });
    await setDoc(doc(admin, "cards_current/c1"), {
      ...base,
      listId: "l1",
      createdBy: ALICE,
      title: "C1",
    });
    await setDoc(doc(admin, "comments_current/m1"), {
      ...base,
      cardId: "c1",
      userId: ALICE,
      createdBy: ALICE,
      text: "hi",
    });

    // A second board (bA, owned by MALLORY) where BOB is also an editor: lets us test cross-board moves.
    await setDoc(doc(admin, `board_memberships/bA_${MALLORY}`), {
      boardId: "bA",
      userId: MALLORY,
      role: "owner",
    });
    await setDoc(doc(admin, `board_memberships/bA_${BOB}`), {
      boardId: "bA",
      userId: BOB,
      role: "editor",
    });
    await setDoc(doc(admin, "lists_current/lA"), {
      ...base,
      boardId: "bA",
      createdBy: MALLORY,
      title: "LA",
    });

    await setDoc(doc(admin, `users/${ALICE}`), {
      uid: ALICE,
      email: "alice@example.com",
      displayName: "Alice",
    });
    await setDoc(doc(admin, `users/${BOB}`), {
      uid: BOB,
      email: "bob@example.com",
      displayName: "Bob",
    });

    // Legacy-shaped board: owned only via boards_current.userId, no owner membership doc.
    await setDoc(doc(admin, "boards_current/bL"), {
      ...base,
      userId: ALICE,
      ownerId: ALICE,
      name: "Legacy",
    });

    await setDoc(doc(admin, `profiles/${ALICE}`), { displayName: "Alice" });

    await setDoc(doc(admin, "boards_current/b1/history/h1"), {
      changeType: "create",
    });
    await setDoc(doc(admin, "lists_current/l1/history/h1"), {
      changeType: "create",
    });
    await setDoc(doc(admin, "cards_current/c1/history/h1"), {
      changeType: "create",
    });
    await setDoc(doc(admin, "comments_current/m1/history/h1"), {
      changeType: "create",
    });
  });
});

describe("unauthenticated", () => {
  it("cannot read anything", async () => {
    const anon = env.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anon, "boards_current/b1")));
    await assertFails(getDoc(doc(anon, "lists_current/l1")));
    await assertFails(getDoc(doc(anon, "cards_current/c1")));
    await assertFails(getDoc(doc(anon, `board_memberships/b1_${ALICE}`)));
  });
});

describe("board_memberships", () => {
  it("member can read own membership", async () => {
    await assertSucceeds(getDoc(doc(db(BOB), `board_memberships/b1_${BOB}`)));
  });

  it("owner can read other members' memberships", async () => {
    await assertSucceeds(getDoc(doc(db(ALICE), `board_memberships/b1_${BOB}`)));
  });

  it("stranger cannot read another board's memberships", async () => {
    await assertFails(getDoc(doc(db(DAVE), `board_memberships/b1_${BOB}`)));
  });

  // The app probes `{boardId}_{uid}` with getDoc to ask "do I have a membership?". For legacy
  // boards owned only via boards_current.userId the doc does not exist: that must read as
  // not-found, not permission-denied (a denied probe broke invite for every legacy owner).
  it("probing your own nonexistent membership reads as not-found, not denied", async () => {
    const snap = await assertSucceeds(
      getDoc(doc(db(DAVE), `board_memberships/b1_${DAVE}`)),
    );
    if (snap.exists()) throw new Error("expected a nonexistent doc");
  });

  it("probing someone else's nonexistent membership is still denied (no existence oracle)", async () => {
    await assertFails(getDoc(doc(db(DAVE), `board_memberships/b1_${MALLORY}`)));
  });

  it("stranger cannot create a membership on a board they do not own", async () => {
    await assertFails(
      setDoc(doc(db(DAVE), `board_memberships/b1_${DAVE}`), {
        boardId: "b1",
        userId: DAVE,
        role: "editor",
      }),
    );
  });

  it("owner can add a member", async () => {
    await assertSucceeds(
      setDoc(doc(db(ALICE), `board_memberships/b1_${DAVE}`), {
        boardId: "b1",
        userId: DAVE,
        role: "viewer",
      }),
    );
  });

  it("editor cannot change roles", async () => {
    await assertFails(
      updateDoc(doc(db(BOB), `board_memberships/b1_${CAROL}`), {
        role: "editor",
      }),
    );
  });

  it("owner can change roles", async () => {
    await assertSucceeds(
      updateDoc(doc(db(ALICE), `board_memberships/b1_${CAROL}`), {
        role: "editor",
      }),
    );
  });

  it("owner can remove a member", async () => {
    await assertSucceeds(
      deleteDoc(doc(db(ALICE), `board_memberships/b1_${CAROL}`)),
    );
  });

  it("editor cannot remove a member", async () => {
    await assertFails(deleteDoc(doc(db(BOB), `board_memberships/b1_${CAROL}`)));
  });

  it("owner of another board cannot forge a membership via mismatched doc id / boardId", async () => {
    await assertFails(
      setDoc(doc(db(MALLORY), `board_memberships/b1_${MALLORY}`), {
        boardId: "bA",
        userId: MALLORY,
        role: "editor",
      }),
    );
  });

  it("owner of another board cannot update a foreign membership by re-pointing boardId", async () => {
    await assertFails(
      updateDoc(doc(db(MALLORY), `board_memberships/b1_${CAROL}`), {
        boardId: "bA",
        role: "owner",
      }),
    );
  });
});

describe("boards_current", () => {
  it("owner can read", async () => {
    await assertSucceeds(getDoc(doc(db(ALICE), "boards_current/b1")));
  });

  it("member can read", async () => {
    await assertSucceeds(getDoc(doc(db(CAROL), "boards_current/b1")));
  });

  it("stranger cannot read", async () => {
    await assertFails(getDoc(doc(db(DAVE), "boards_current/b1")));
  });

  it("owner can update", async () => {
    await assertSucceeds(
      updateDoc(doc(db(ALICE), "boards_current/b1"), {
        name: "renamed",
        ...updateFields(ALICE),
      }),
    );
  });

  it("editor can update", async () => {
    await assertSucceeds(
      updateDoc(doc(db(BOB), "boards_current/b1"), {
        name: "renamed",
        ...updateFields(BOB),
      }),
    );
  });

  it("viewer cannot update", async () => {
    await assertFails(
      updateDoc(doc(db(CAROL), "boards_current/b1"), {
        name: "renamed",
        ...updateFields(CAROL),
      }),
    );
  });

  it("stranger cannot update", async () => {
    await assertFails(
      updateDoc(doc(db(DAVE), "boards_current/b1"), {
        name: "renamed",
        ...updateFields(DAVE),
      }),
    );
  });

  it("nobody can hard-delete", async () => {
    await assertFails(deleteDoc(doc(db(ALICE), "boards_current/b1")));
  });

  it("user can create a board as themselves", async () => {
    await assertSucceeds(
      setDoc(doc(db(DAVE), "boards_current/b2"), {
        userId: DAVE,
        name: "mine",
        ...createFields(DAVE),
      }),
    );
  });

  it("user cannot create a board attributed to someone else", async () => {
    await assertFails(
      setDoc(doc(db(DAVE), "boards_current/b3"), {
        userId: ALICE,
        name: "x",
        ...createFields(ALICE),
      }),
    );
  });
});

describe("lists_current", () => {
  it("owner, editor and viewer can read", async () => {
    await assertSucceeds(getDoc(doc(db(ALICE), "lists_current/l1")));
    await assertSucceeds(getDoc(doc(db(BOB), "lists_current/l1")));
    await assertSucceeds(getDoc(doc(db(CAROL), "lists_current/l1")));
  });

  it("stranger cannot read", async () => {
    await assertFails(getDoc(doc(db(DAVE), "lists_current/l1")));
  });

  it("owner and editor can create; stranger cannot", async () => {
    await assertSucceeds(
      setDoc(doc(db(ALICE), "lists_current/l2"), {
        boardId: "b1",
        title: "a",
        ...createFields(ALICE),
      }),
    );
    await assertSucceeds(
      setDoc(doc(db(BOB), "lists_current/l3"), {
        boardId: "b1",
        title: "b",
        ...createFields(BOB),
      }),
    );
    await assertFails(
      setDoc(doc(db(DAVE), "lists_current/l5"), {
        boardId: "b1",
        title: "d",
        ...createFields(DAVE),
      }),
    );
  });

  it("viewer cannot create (role-checked)", async () => {
    await assertFails(
      setDoc(doc(db(CAROL), "lists_current/l6"), {
        boardId: "b1",
        title: "c",
        ...createFields(CAROL),
      }),
    );
  });

  it("owner and editor can update; viewer and stranger cannot", async () => {
    await assertSucceeds(
      updateDoc(doc(db(ALICE), "lists_current/l1"), {
        title: "x",
        ...updateFields(ALICE),
      }),
    );
    await assertSucceeds(
      updateDoc(doc(db(BOB), "lists_current/l1"), {
        title: "y",
        ...updateFields(BOB),
      }),
    );
    await assertFails(
      updateDoc(doc(db(CAROL), "lists_current/l1"), {
        title: "z",
        ...updateFields(CAROL),
      }),
    );
    await assertFails(
      updateDoc(doc(db(DAVE), "lists_current/l1"), {
        title: "w",
        ...updateFields(DAVE),
      }),
    );
  });

  it("nobody can hard-delete", async () => {
    await assertFails(deleteDoc(doc(db(ALICE), "lists_current/l1")));
  });
});

describe("cards_current", () => {
  it("owner, editor and viewer can read; stranger cannot", async () => {
    await assertSucceeds(getDoc(doc(db(ALICE), "cards_current/c1")));
    await assertSucceeds(getDoc(doc(db(BOB), "cards_current/c1")));
    await assertSucceeds(getDoc(doc(db(CAROL), "cards_current/c1")));
    await assertFails(getDoc(doc(db(DAVE), "cards_current/c1")));
  });

  it("owner and editor can create; stranger cannot", async () => {
    await assertSucceeds(
      setDoc(doc(db(ALICE), "cards_current/c2"), {
        listId: "l1",
        title: "a",
        ...createFields(ALICE),
      }),
    );
    await assertSucceeds(
      setDoc(doc(db(BOB), "cards_current/c3"), {
        listId: "l1",
        title: "b",
        ...createFields(BOB),
      }),
    );
    await assertFails(
      setDoc(doc(db(DAVE), "cards_current/c4"), {
        listId: "l1",
        title: "d",
        ...createFields(DAVE),
      }),
    );
  });

  it("viewer cannot create (role-checked)", async () => {
    await assertFails(
      setDoc(doc(db(CAROL), "cards_current/c5"), {
        listId: "l1",
        title: "c",
        ...createFields(CAROL),
      }),
    );
  });

  it("owner and editor can update; viewer and stranger cannot", async () => {
    await assertSucceeds(
      updateDoc(doc(db(ALICE), "cards_current/c1"), {
        title: "x",
        ...updateFields(ALICE),
      }),
    );
    await assertSucceeds(
      updateDoc(doc(db(BOB), "cards_current/c1"), {
        title: "y",
        ...updateFields(BOB),
      }),
    );
    await assertFails(
      updateDoc(doc(db(CAROL), "cards_current/c1"), {
        title: "z",
        ...updateFields(CAROL),
      }),
    );
    await assertFails(
      updateDoc(doc(db(DAVE), "cards_current/c1"), {
        title: "w",
        ...updateFields(DAVE),
      }),
    );
  });

  it("nobody can hard-delete", async () => {
    await assertFails(deleteDoc(doc(db(ALICE), "cards_current/c1")));
  });
});

describe("cards_current: moves stay within a board", () => {
  it("moving a card to a list on another board is denied, even for a user who edits both", async () => {
    // BOB is an editor on b1 and bA
    await assertFails(
      updateDoc(doc(db(BOB), "cards_current/c1"), {
        listId: "lA",
        position: 1,
        ...updateFields(BOB),
      }),
    );
  });

  it("moving a card to another list on the same board is allowed", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "lists_current/l2"), {
        status: "active",
        boardId: "b1",
        createdBy: ALICE,
      });
    });
    await assertSucceeds(
      updateDoc(doc(db(BOB), "cards_current/c1"), {
        listId: "l2",
        position: 1,
        ...updateFields(BOB),
      }),
    );
  });

  it("creating a card in a list of a board the user cannot edit is denied", async () => {
    await assertFails(
      setDoc(doc(db(MALLORY), "cards_current/cz"), {
        listId: "l1",
        title: "z",
        ...createFields(MALLORY),
      }),
    );
  });
});

describe("cards_current: attribution", () => {
  it("an editor cannot change createdBy", async () => {
    await assertFails(
      updateDoc(doc(db(BOB), "cards_current/c1"), {
        createdBy: BOB,
        ...updateFields(BOB),
      }),
    );
  });

  it("a legacy card without createdBy is still updatable", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "cards_current/legacy"), {
        status: "active",
        listId: "l1",
        title: "Old",
      });
    });
    await assertSucceeds(
      updateDoc(doc(db(BOB), "cards_current/legacy"), {
        title: "Renamed",
        ...updateFields(BOB),
      }),
    );
  });

  it("an editor can set assigneeIds to a list", async () => {
    await assertSucceeds(
      updateDoc(doc(db(BOB), "cards_current/c1"), {
        assigneeIds: [BOB, CAROL],
        ...updateFields(BOB),
      }),
    );
  });

  it("a non-list assigneeIds is rejected", async () => {
    await assertFails(
      updateDoc(doc(db(BOB), "cards_current/c1"), {
        assigneeIds: BOB,
        ...updateFields(BOB),
      }),
    );
  });

  it("createdBy cannot be deleted", async () => {
    await assertFails(
      updateDoc(doc(db(BOB), "cards_current/c1"), {
        createdBy: deleteField(),
        ...updateFields(BOB),
      }),
    );
  });

  it("creating a card with a non-list assigneeIds is rejected", async () => {
    await assertFails(
      setDoc(doc(db(BOB), "cards_current/cn"), {
        listId: "l1",
        title: "n",
        assigneeIds: "bob",
        ...createFields(BOB),
      }),
    );
    await assertSucceeds(
      setDoc(doc(db(BOB), "cards_current/cl"), {
        listId: "l1",
        title: "l",
        assigneeIds: [BOB],
        ...createFields(BOB),
      }),
    );
  });

  it("a viewer cannot change assignees", async () => {
    await assertFails(
      updateDoc(doc(db(CAROL), "cards_current/c1"), {
        assigneeIds: [CAROL],
        ...updateFields(CAROL),
      }),
    );
  });
});

describe("comments_current: create and update", () => {
  const comment = (uid: string) => ({
    cardId: "c1",
    userId: uid,
    content: "x",
    ...createFields(uid),
  });

  it("owner and editor can comment", async () => {
    await assertSucceeds(
      setDoc(doc(db(ALICE), "comments_current/n1"), comment(ALICE)),
    );
    await assertSucceeds(
      setDoc(doc(db(BOB), "comments_current/n2"), comment(BOB)),
    );
  });

  it("viewer, stranger and owner of an unrelated board cannot comment", async () => {
    await assertFails(
      setDoc(doc(db(CAROL), "comments_current/n3"), comment(CAROL)),
    );
    await assertFails(
      setDoc(doc(db(DAVE), "comments_current/n4"), comment(DAVE)),
    );
    await assertFails(
      setDoc(doc(db(MALLORY), "comments_current/n5"), comment(MALLORY)),
    );
  });

  it("a comment cannot be re-pointed at another card", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "cards_current/c2"), {
        status: "active",
        listId: "lA",
        createdBy: MALLORY,
      });
    });
    await assertFails(
      updateDoc(doc(db(ALICE), "comments_current/m1"), {
        cardId: "c2",
        ...updateFields(ALICE),
      }),
    );
  });
});

describe("comments_current", () => {
  it("author can update own comment", async () => {
    await assertSucceeds(
      updateDoc(doc(db(ALICE), "comments_current/m1"), {
        text: "edit",
        ...updateFields(ALICE),
      }),
    );
  });

  it("other user cannot update someone's comment", async () => {
    await assertFails(
      updateDoc(doc(db(BOB), "comments_current/m1"), {
        text: "edit",
        ...updateFields(BOB),
      }),
    );
  });

  it("nobody can hard-delete", async () => {
    await assertFails(deleteDoc(doc(db(ALICE), "comments_current/m1")));
  });

  it("stranger cannot read comments on a board they are not in", async () => {
    await assertFails(getDoc(doc(db(DAVE), "comments_current/m1")));
  });
});

describe("history subcollections are immutable", () => {
  const paths = [
    "boards_current/b1/history/h1",
    "lists_current/l1/history/h1",
    "cards_current/c1/history/h1",
    "comments_current/m1/history/h1",
  ];

  for (const p of paths) {
    it(`${p}: update and delete denied for everyone`, async () => {
      await assertFails(
        updateDoc(doc(db(ALICE), p), { changeType: "tampered" }),
      );
      await assertFails(deleteDoc(doc(db(ALICE), p)));
    });
  }
});

describe("history create is tied to an authorized parent write", () => {
  const parents = [
    "boards_current/b1",
    "lists_current/l1",
    "cards_current/c1",
  ] as const;

  const entry = (uid: string) => ({
    changeType: "update",
    createdAt: serverTimestamp(),
    createdBy: uid,
    snapshot: {},
  });

  // Mirrors the service: parent update + history entry in one commit.
  const updateWithHistory = (uid: string, parent: string, by = uid) => {
    const fs = db(uid);
    const batch = writeBatch(fs);
    batch.update(doc(fs, parent), updateFields(uid));
    batch.set(doc(collection(fs, `${parent}/history`)), entry(by));
    return batch.commit();
  };

  for (const parent of [...parents, "comments_current/m1"]) {
    it(`${parent}: standalone history create denied, even for the owner`, async () => {
      await assertFails(
        setDoc(doc(db(ALICE), `${parent}/history/x`), entry(ALICE)),
      );
    });

    it(`${parent}: stranger cannot append history`, async () => {
      await assertFails(
        setDoc(doc(db(DAVE), `${parent}/history/x`), entry(DAVE)),
      );
      await assertFails(updateWithHistory(DAVE, parent));
    });

    it(`${parent}: viewer cannot append history`, async () => {
      await assertFails(updateWithHistory(CAROL, parent));
    });

    it(`${parent}: owner can append history alongside a parent write`, async () => {
      await assertSucceeds(updateWithHistory(ALICE, parent));
    });

    it(`${parent}: forged createdBy rejected`, async () => {
      await assertFails(updateWithHistory(ALICE, parent, BOB));
    });
  }

  for (const parent of parents) {
    it(`${parent}: editor can append history alongside a parent write`, async () => {
      await assertSucceeds(updateWithHistory(BOB, parent));
    });
  }

  it("comments: editor who is not the author cannot (comment edits are author-only)", async () => {
    await assertFails(updateWithHistory(BOB, "comments_current/m1"));
  });

  it("owner creates a new board with its first history entry in one batch", async () => {
    const fs = db(ALICE);
    const boardRef = doc(collection(fs, "boards_current"));
    const batch = writeBatch(fs);
    batch.set(boardRef, {
      ...createFields(ALICE),
      userId: ALICE,
      ownerId: ALICE,
    });
    batch.set(doc(collection(boardRef, "history")), {
      ...entry(ALICE),
      changeType: "create",
    });
    batch.set(doc(fs, `board_memberships/${boardRef.id}_${ALICE}`), {
      id: `${boardRef.id}_${ALICE}`,
      boardId: boardRef.id,
      userId: ALICE,
      role: "owner",
    });
    await assertSucceeds(batch.commit());
  });

  const createWithHistory = (
    uid: string,
    coll: string,
    data: Record<string, unknown>,
    by = uid,
  ) => {
    const fs = db(uid);
    const ref = doc(collection(fs, coll));
    const batch = writeBatch(fs);
    batch.set(ref, { ...createFields(uid), ...data });
    batch.set(doc(collection(ref, "history")), {
      ...entry(by),
      changeType: "create",
    });
    return batch.commit();
  };

  const children = [
    ["lists_current", { boardId: "b1", title: "L", position: 0 }],
    ["cards_current", { listId: "l1", title: "C", position: 0 }],
    ["comments_current", { cardId: "c1", userId: BOB, content: "x" }],
  ] as const;

  for (const [coll, data] of children) {
    it(`${coll}: editor creates a new doc with its first history entry in one batch`, async () => {
      await assertSucceeds(createWithHistory(BOB, coll, data));
    });

    it(`${coll}: first history entry with forged createdBy rejected`, async () => {
      await assertFails(createWithHistory(BOB, coll, data, ALICE));
    });

    it(`${coll}: viewer and stranger cannot create doc + history`, async () => {
      await assertFails(createWithHistory(CAROL, coll, data));
      await assertFails(createWithHistory(DAVE, coll, data));
    });
  }
});

// History snapshots carry full parent contents, so history reads mirror the parent's read rule.
describe("history read mirrors parent read", () => {
  const parents = [
    "boards_current/b1",
    "lists_current/l1",
    "cards_current/c1",
    "comments_current/m1",
  ];
  // Same shape as getHistoryForDocument (DocumentHistoryViewer).
  const listHistory = (uid: string, parent: string) =>
    getDocs(
      query(
        collection(db(uid), `${parent}/history`),
        orderBy("createdAt", "desc"),
      ),
    );

  for (const parent of parents) {
    it(`${parent}: owner, editor and viewer can get and list history`, async () => {
      for (const uid of [ALICE, BOB, CAROL]) {
        await assertSucceeds(getDoc(doc(db(uid), `${parent}/history/h1`)));
        await assertSucceeds(listHistory(uid, parent));
      }
    });

    it(`${parent}: non-member cannot get or list history`, async () => {
      for (const uid of [DAVE, MALLORY]) {
        await assertFails(getDoc(doc(db(uid), `${parent}/history/h1`)));
        await assertFails(listHistory(uid, parent));
      }
    });
  }

  it("legacy owner (no membership doc) can read board history; stranger cannot", async () => {
    await assertSucceeds(listHistory(ALICE, "boards_current/bL"));
    await assertFails(listHistory(DAVE, "boards_current/bL"));
  });

  it("non-active parents: members still read history, strangers still denied", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const admin = ctx.firestore();
      await updateDoc(doc(admin, "cards_current/c1"), { status: "deleted" });
      await updateDoc(doc(admin, "lists_current/l1"), { status: "archived" });
    });
    for (const parent of ["cards_current/c1", "lists_current/l1"]) {
      await assertSucceeds(listHistory(CAROL, parent));
      await assertFails(listHistory(DAVE, parent));
    }
  });

  it("history of a missing parent is denied", async () => {
    await assertFails(listHistory(ALICE, "cards_current/nope"));
  });

  it("comment author keeps history access to their own comment, like the parent rule", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "comments_current/mD"), {
        status: "active",
        cardId: "c1",
        userId: DAVE,
        createdBy: DAVE,
        text: "left the board",
      });
    });
    await assertSucceeds(getDoc(doc(db(DAVE), "comments_current/mD")));
    await assertSucceeds(listHistory(DAVE, "comments_current/mD"));
    await assertFails(listHistory(DAVE, "comments_current/m1"));
  });
});

describe("activities create", () => {
  const activity = (uid: string, boardId: string, action = "CREATE_LIST") => ({
    boardId,
    userId: uid,
    action,
    details: {},
    createdAt: serverTimestamp(),
  });
  const add = (uid: string, data: Record<string, unknown>) =>
    setDoc(doc(collection(db(uid), "activities")), data);

  it("owner and editor can log on their board", async () => {
    await assertSucceeds(add(ALICE, activity(ALICE, "b1")));
    await assertSucceeds(add(BOB, activity(BOB, "b1")));
  });

  it("legacy owner (no membership doc) can log", async () => {
    await assertSucceeds(add(ALICE, activity(ALICE, "bL")));
  });

  it("stranger cannot log on a board they are not on", async () => {
    await assertFails(add(DAVE, activity(DAVE, "b1")));
    await assertFails(add(MALLORY, activity(MALLORY, "b1")));
  });

  it("viewer cannot log ordinary activity", async () => {
    await assertFails(add(CAROL, activity(CAROL, "b1", "COMMENT")));
  });

  it("viewer can log their own JOIN_BOARD; a non-member cannot", async () => {
    await assertSucceeds(add(CAROL, activity(CAROL, "b1", "JOIN_BOARD")));
    await assertFails(add(DAVE, activity(DAVE, "b1", "JOIN_BOARD")));
  });

  it("forged author id rejected", async () => {
    await assertFails(add(BOB, activity(ALICE, "b1")));
    await assertFails(add(CAROL, activity(ALICE, "b1", "JOIN_BOARD")));
  });

  it("client-supplied createdAt rejected", async () => {
    await assertFails(
      add(BOB, { ...activity(BOB, "b1"), createdAt: Timestamp.now() }),
    );
  });
});

// Rules are not filters: these mirror the exact queries in lib/firebase-service.ts and must stay
// provably readable under the read rules, or the app breaks even though single-doc reads pass.
describe("app queries under read rules", () => {
  it("getUserBoards: own memberships query", async () => {
    await assertSucceeds(
      getDocs(
        query(
          collection(db(BOB), "board_memberships"),
          where("userId", "==", BOB),
        ),
      ),
    );
  });

  it("getUserBoards: legacy owner query on boards_current", async () => {
    await assertSucceeds(
      getDocs(
        query(
          collection(db(ALICE), "boards_current"),
          where("userId", "==", ALICE),
          where("status", "==", "active"),
        ),
      ),
    );
  });

  it("getUserBoards: member fetches boards by id chunk", async () => {
    await assertSucceeds(
      getDocs(
        query(
          collection(db(BOB), "boards_current"),
          where("__name__", "in", ["b1"]),
          where("status", "==", "active"),
        ),
      ),
    );
  });

  it("getBoardMembers: member lists memberships for a board", async () => {
    await assertSucceeds(
      getDocs(
        query(
          collection(db(CAROL), "board_memberships"),
          where("boardId", "==", "b1"),
        ),
      ),
    );
  });

  it("getBoardMembers: stranger cannot list memberships for a board", async () => {
    await assertFails(
      getDocs(
        query(
          collection(db(DAVE), "board_memberships"),
          where("boardId", "==", "b1"),
        ),
      ),
    );
  });

  it("getCardComments: member lists comments for a card", async () => {
    await assertSucceeds(
      getDocs(
        query(
          collection(db(CAROL), "comments_current"),
          where("cardId", "==", "c1"),
          where("status", "==", "active"),
          orderBy("createdAt", "asc"),
        ),
      ),
    );
  });

  it("getListCards: member lists cards for a list", async () => {
    await assertSucceeds(
      getDocs(
        query(
          collection(db(CAROL), "cards_current"),
          where("listId", "==", "l1"),
          where("status", "==", "active"),
          orderBy("position", "asc"),
        ),
      ),
    );
  });

  it("getCardComments: stranger cannot list comments for a card", async () => {
    await assertFails(
      getDocs(
        query(
          collection(db(DAVE), "comments_current"),
          where("cardId", "==", "c1"),
          where("status", "==", "active"),
        ),
      ),
    );
  });
});

describe("users: own document only", () => {
  it("can read and update own doc", async () => {
    await assertSucceeds(getDoc(doc(db(ALICE), `users/${ALICE}`)));
    await assertSucceeds(
      updateDoc(doc(db(ALICE), `users/${ALICE}`), { displayName: "A" }),
    );
  });

  it("can create own doc (login upsert)", async () => {
    await assertSucceeds(
      setDoc(
        doc(db(DAVE), `users/${DAVE}`),
        { uid: DAVE, email: "d@example.com" },
        { merge: true },
      ),
    );
  });

  it("cannot read another user's doc, even a co-member", async () => {
    await assertFails(getDoc(doc(db(ALICE), `users/${BOB}`)));
    await assertFails(getDoc(doc(db(DAVE), `users/${ALICE}`)));
  });

  it("cannot list users or search by email", async () => {
    await assertFails(getDocs(collection(db(DAVE), "users")));
    await assertFails(
      getDocs(
        query(
          collection(db(DAVE), "users"),
          where("email", "==", "alice@example.com"),
        ),
      ),
    );
  });

  it("cannot create or update another user's doc", async () => {
    await assertFails(
      setDoc(doc(db(DAVE), "users/someone"), {
        uid: "someone",
        email: "x@example.com",
      }),
    );
    await assertFails(
      updateDoc(doc(db(DAVE), `users/${ALICE}`), { displayName: "pwned" }),
    );
  });

  it("unauthenticated cannot read", async () => {
    await assertFails(
      getDoc(doc(env.unauthenticatedContext().firestore(), `users/${ALICE}`)),
    );
  });
});

describe("profiles: name-only, get-by-uid", () => {
  it("any signed-in user can get a profile by uid", async () => {
    await assertSucceeds(getDoc(doc(db(DAVE), `profiles/${ALICE}`)));
  });

  it("unauthenticated cannot get a profile", async () => {
    await assertFails(
      getDoc(
        doc(env.unauthenticatedContext().firestore(), `profiles/${ALICE}`),
      ),
    );
  });

  it("nobody can list or query profiles", async () => {
    await assertFails(getDocs(collection(db(DAVE), "profiles")));
    await assertFails(
      getDocs(
        query(
          collection(db(DAVE), "profiles"),
          where("displayName", "==", "Alice"),
        ),
      ),
    );
  });

  it("owner can create and update their own profile", async () => {
    await assertSucceeds(
      setDoc(
        doc(db(DAVE), `profiles/${DAVE}`),
        { displayName: "dave" },
        { merge: true },
      ),
    );
    await assertSucceeds(
      updateDoc(doc(db(ALICE), `profiles/${ALICE}`), {
        displayName: "Alice B",
      }),
    );
  });

  it("cannot write someone else's profile", async () => {
    await assertFails(
      setDoc(doc(db(DAVE), `profiles/${ALICE}`), { displayName: "pwned" }),
    );
    await assertFails(
      updateDoc(doc(db(DAVE), `profiles/${ALICE}`), { displayName: "pwned" }),
    );
  });

  it("only displayName is allowed, as a non-empty string up to 100 chars (no email leak)", async () => {
    await assertFails(
      setDoc(doc(db(DAVE), `profiles/${DAVE}`), {
        displayName: "d",
        email: "d@example.com",
      }),
    );
    await assertFails(
      setDoc(doc(db(DAVE), `profiles/${DAVE}`), { displayName: "" }),
    );
    await assertFails(
      setDoc(doc(db(DAVE), `profiles/${DAVE}`), {
        displayName: "x".repeat(101),
      }),
    );
    await assertFails(
      setDoc(doc(db(DAVE), `profiles/${DAVE}`), { displayName: 42 }),
    );
  });

  it("cannot be deleted", async () => {
    await assertFails(deleteDoc(doc(db(ALICE), `profiles/${ALICE}`)));
  });
});

describe("invite links", () => {
  const TOKEN = "t".repeat(32);
  const days = (n: number) => Timestamp.fromMillis(Date.now() + n * 86_400_000);
  const invite = (uid: string, over: Record<string, unknown> = {}) => ({
    boardId: "b1",
    role: "editor",
    createdBy: uid,
    createdAt: serverTimestamp(),
    expiresAt: days(7),
    ...over,
  });
  const seedInvite = async (
    token: string,
    over: Record<string, unknown> = {},
  ) =>
    env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `invites/${token}`), {
        boardId: "b1",
        role: "editor",
        createdBy: ALICE,
        createdAt: Timestamp.now(),
        expiresAt: days(7),
        ...over,
      });
    });
  // The redeemer's batch: write own membership with the invite's board/role and consume the invite.
  const redeem = (
    uid: string,
    token: string,
    over: Record<string, unknown> = {},
    consume = true,
  ) => {
    const fs = db(uid);
    const batch = writeBatch(fs);
    batch.set(doc(fs, `board_memberships/b1_${uid}`), {
      id: `b1_${uid}`,
      boardId: "b1",
      userId: uid,
      role: "editor",
      addedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      inviteToken: token,
      ...over,
    });
    if (consume) batch.delete(doc(fs, `invites/${token}`));
    return batch.commit();
  };

  describe("creating", () => {
    it("board owner can create an editor or viewer invite", async () => {
      await assertSucceeds(
        setDoc(doc(db(ALICE), `invites/${TOKEN}`), invite(ALICE)),
      );
      await assertSucceeds(
        setDoc(
          doc(db(ALICE), `invites/${"v".repeat(32)}`),
          invite(ALICE, { role: "viewer" }),
        ),
      );
    });

    it("owner of a legacy board (no membership doc) can create an invite", async () => {
      await assertSucceeds(
        setDoc(
          doc(db(ALICE), `invites/${TOKEN}`),
          invite(ALICE, { boardId: "bL" }),
        ),
      );
    });

    it("editor, viewer and stranger cannot create invites", async () => {
      await assertFails(setDoc(doc(db(BOB), `invites/${TOKEN}`), invite(BOB)));
      await assertFails(
        setDoc(doc(db(CAROL), `invites/${TOKEN}`), invite(CAROL)),
      );
      await assertFails(
        setDoc(doc(db(DAVE), `invites/${TOKEN}`), invite(DAVE)),
      );
    });

    it("cannot invite as owner, or with a forged creator", async () => {
      await assertFails(
        setDoc(
          doc(db(ALICE), `invites/${TOKEN}`),
          invite(ALICE, { role: "owner" }),
        ),
      );
      await assertFails(
        setDoc(
          doc(db(ALICE), `invites/${TOKEN}`),
          invite(ALICE, { createdBy: BOB }),
        ),
      );
    });

    it("rejects short tokens, long expiry, past expiry and extra fields", async () => {
      await assertFails(setDoc(doc(db(ALICE), "invites/short"), invite(ALICE)));
      await assertFails(
        setDoc(
          doc(db(ALICE), `invites/${TOKEN}`),
          invite(ALICE, { expiresAt: days(30) }),
        ),
      );
      await assertFails(
        setDoc(
          doc(db(ALICE), `invites/${TOKEN}`),
          invite(ALICE, { expiresAt: days(-1) }),
        ),
      );
      await assertFails(
        setDoc(
          doc(db(ALICE), `invites/${TOKEN}`),
          invite(ALICE, { extra: true }),
        ),
      );
    });

    it("owner of another board cannot invite to this one", async () => {
      await assertFails(
        setDoc(doc(db(MALLORY), `invites/${TOKEN}`), invite(MALLORY)),
      );
    });

    it("invites cannot be updated", async () => {
      await seedInvite(TOKEN);
      await assertFails(
        updateDoc(doc(db(ALICE), `invites/${TOKEN}`), { role: "viewer" }),
      );
    });
  });

  describe("reading and revoking", () => {
    beforeEach(() => seedInvite(TOKEN));

    it("any signed-in user holding the token can get it; anonymous cannot", async () => {
      await assertSucceeds(getDoc(doc(db(DAVE), `invites/${TOKEN}`)));
      await assertFails(
        getDoc(
          doc(env.unauthenticatedContext().firestore(), `invites/${TOKEN}`),
        ),
      );
    });

    it("owner can list the board's invites; others cannot", async () => {
      const q = (uid: string) =>
        getDocs(
          query(collection(db(uid), "invites"), where("boardId", "==", "b1")),
        );
      await assertSucceeds(q(ALICE));
      await assertFails(q(BOB));
      await assertFails(q(DAVE));
      await assertFails(getDocs(collection(db(ALICE), "invites")));
    });

    it("owner can revoke; others cannot delete without joining", async () => {
      await assertFails(deleteDoc(doc(db(DAVE), `invites/${TOKEN}`)));
      await assertFails(deleteDoc(doc(db(CAROL), `invites/${TOKEN}`)));
      await assertSucceeds(deleteDoc(doc(db(ALICE), `invites/${TOKEN}`)));
    });
  });

  describe("redeeming", () => {
    it("a signed-in user can redeem with the invite's role, and is then a member", async () => {
      await seedInvite(TOKEN, { role: "viewer" });
      await assertSucceeds(redeem(DAVE, TOKEN, { role: "viewer" }));
      await assertSucceeds(getDoc(doc(db(DAVE), "boards_current/b1")));
      await assertSucceeds(getDoc(doc(db(DAVE), "lists_current/l1")));
      await assertFails(
        updateDoc(doc(db(DAVE), "lists_current/l1"), {
          title: "x",
          ...updateFields(DAVE),
        }),
      );
    });

    it("an editor invite lets the invitee edit", async () => {
      await seedInvite(TOKEN);
      await assertSucceeds(redeem(DAVE, TOKEN));
      await assertSucceeds(
        updateDoc(doc(db(DAVE), "lists_current/l1"), {
          title: "x",
          ...updateFields(DAVE),
        }),
      );
    });

    it("is single-use: the invite must be consumed in the same batch", async () => {
      await seedInvite(TOKEN);
      await assertFails(redeem(DAVE, TOKEN, {}, false));
    });

    it("a consumed or unknown token cannot be redeemed", async () => {
      await seedInvite(TOKEN);
      await assertSucceeds(redeem(DAVE, TOKEN));
      await assertFails(redeem(MALLORY, TOKEN));
      await assertFails(redeem(MALLORY, "z".repeat(32)));
    });

    it("cannot claim a higher role than the invite grants", async () => {
      await seedInvite(TOKEN, { role: "viewer" });
      await assertFails(redeem(DAVE, TOKEN, { role: "editor" }));
      await assertFails(redeem(DAVE, TOKEN, { role: "owner" }));
    });

    it("an invite for one board cannot be used on another", async () => {
      await seedInvite(TOKEN);
      await assertFails(
        redeem(MALLORY, TOKEN, { boardId: "bA", id: `bA_${MALLORY}` }),
      );
    });

    it("cannot redeem for someone else, or forge the doc id", async () => {
      await seedInvite(TOKEN);
      const fs = db(DAVE);
      const batch = writeBatch(fs);
      batch.set(doc(fs, `board_memberships/b1_${MALLORY}`), {
        id: `b1_${MALLORY}`,
        boardId: "b1",
        userId: MALLORY,
        role: "editor",
        addedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        inviteToken: TOKEN,
      });
      batch.delete(doc(fs, `invites/${TOKEN}`));
      await assertFails(batch.commit());
    });

    it("an expired invite cannot be redeemed", async () => {
      await seedInvite(TOKEN, { expiresAt: days(-1) });
      await assertFails(redeem(DAVE, TOKEN));
    });

    it("a membership without an invite token is still denied", async () => {
      await assertFails(
        setDoc(doc(db(DAVE), `board_memberships/b1_${DAVE}`), {
          id: `b1_${DAVE}`,
          boardId: "b1",
          userId: DAVE,
          role: "editor",
        }),
      );
    });
  });
});
