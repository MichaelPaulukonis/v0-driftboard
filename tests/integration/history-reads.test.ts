import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  collection,
  getDocs,
  orderBy,
  query,
  type Firestore,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { activityService, getHistoryForDocument } from "@/lib/firebase-service";
import {
  seedMultiUserScenario,
  signInAsSeedUser,
  signOutSeedUser,
  type SeedRole,
  type SeedScenario,
} from "./seed";

// Real read paths behind DocumentHistoryViewer (getHistoryForDocument) and ActivityLog
// (activityService.getBoardActivities) under the deployed rules.
// getHistoryForDocument swallows errors and returns [], so denial is asserted on the raw
// query it runs as well.

let seeded: SeedScenario;

beforeAll(async () => {
  seeded = await seedMultiUserScenario();
});

afterAll(async () => {
  await signOutSeedUser();
});

const rawHistory = (collectionName: string, documentId: string) =>
  getDocs(
    query(
      collection(db as Firestore, `${collectionName}/${documentId}/history`),
      orderBy("createdAt", "desc"),
    ),
  );

const targets = () => {
  const { sharedBoard } = seeded;
  return [
    ["boards_current", sharedBoard.boardId],
    ["lists_current", sharedBoard.todoListId],
    ["cards_current", sharedBoard.activeCard1Id],
    ["comments_current", sharedBoard.ownerCommentId],
  ] as const;
};

describe("history and activity reads under rules", () => {
  for (const role of ["owner", "editor", "viewer"] as SeedRole[]) {
    it(`${role} reads history (DocumentHistoryViewer) and activities (ActivityLog)`, async () => {
      await signInAsSeedUser(role);
      for (const [coll, id] of targets()) {
        const history = await getHistoryForDocument(coll, id);
        expect(history.length, `${coll}/${id}`).toBeGreaterThan(0);
      }
      const activities = await activityService.getBoardActivities(
        seeded.sharedBoard.boardId,
      );
      expect(activities.length).toBeGreaterThan(0);
    });
  }

  it("outsider is denied history and activities on a board they are not on", async () => {
    await signInAsSeedUser("outsider");
    for (const [coll, id] of targets()) {
      await expect(rawHistory(coll, id), `${coll}/${id}`).rejects.toMatchObject(
        { code: "permission-denied" },
      );
      expect(await getHistoryForDocument(coll, id)).toEqual([]);
    }
    await expect(
      activityService.getBoardActivities(seeded.sharedBoard.boardId),
    ).rejects.toMatchObject({ code: "permission-denied" });
  });

  it("outsider still reads history on their own board", async () => {
    await signInAsSeedUser("outsider");
    const { outsiderBoard } = seeded;
    expect(
      (await getHistoryForDocument("cards_current", outsiderBoard.cardId))
        .length,
    ).toBeGreaterThan(0);
  });
});
