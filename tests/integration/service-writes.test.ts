import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  activityService,
  boardService,
  cardService,
  commentService,
  getHistoryForDocument,
  listService,
} from "@/lib/firebase-service";
import {
  seedMultiUserScenario,
  signInAsSeedUser,
  signOutSeedUser,
  type SeedScenario,
} from "./seed";

// Real service write paths (history + activities) under the deployed rules.
// Activity writes swallow errors in the service, so this asserts they landed.

let seeded: SeedScenario;

beforeAll(async () => {
  seeded = await seedMultiUserScenario();
});

afterAll(async () => {
  await signOutSeedUser();
});

describe("service writes under rules (history + activities)", () => {
  it("seeding logged every activity with the acting user as author", async () => {
    const owner = await signInAsSeedUser("owner");
    const { users, sharedBoard } = seeded;
    const activities = await activityService.getBoardActivities(
      sharedBoard.boardId,
      200,
    );
    const has = (action: string, uid: string) =>
      activities.some((a) => a.action === action && a.userId === uid);

    expect(has("CREATE_BOARD", owner.uid)).toBe(true);
    expect(has("CREATE_LIST", owner.uid)).toBe(true);
    expect(has("CREATE_CARD", owner.uid)).toBe(true);
    expect(has("COMMENT", owner.uid)).toBe(true);
    expect(has("JOIN_BOARD", users.editor.uid)).toBe(true);
    expect(has("JOIN_BOARD", users.viewer.uid)).toBe(true);
    expect(has("COMMENT", users.editor.uid)).toBe(true);
  });

  it("owner updates board and list, restores a deleted list", async () => {
    const owner = await signInAsSeedUser("owner");
    const { sharedBoard } = seeded;
    await boardService.updateBoard(sharedBoard.boardId, owner.uid, {
      description: "updated",
    });
    await listService.updateList(sharedBoard.todoListId, owner.uid, {
      title: "Todo!",
    });
    await listService.restoreList(sharedBoard.deletedListId, owner.uid);
    const history = await getHistoryForDocument(
      "lists_current",
      sharedBoard.deletedListId,
    );
    expect(history.length).toBeGreaterThanOrEqual(3);
  });

  it("editor updates, moves, and deletes cards; edits and deletes own comment", async () => {
    const editor = await signInAsSeedUser("editor");
    const { sharedBoard } = seeded;
    await cardService.updateCard(sharedBoard.activeCard1Id, editor.uid, {
      title: "edited",
    });
    await cardService.moveCard(
      sharedBoard.activeCard1Id,
      editor.uid,
      sharedBoard.inProgressListId,
      0,
    );
    await cardService.updateCardStatus(
      sharedBoard.activeCard2Id,
      editor.uid,
      "done",
    );
    await commentService.updateComment(
      sharedBoard.editorCommentId,
      editor.uid,
      "edited comment",
    );
    await commentService.deleteComment(sharedBoard.editorCommentId, editor.uid);
    await cardService.deleteCard(sharedBoard.inProgressCardId, editor.uid);

    const activities = await activityService.getBoardActivities(
      sharedBoard.boardId,
      200,
    );
    expect(
      activities.some(
        (a) => a.action === "MOVE_CARD" && a.userId === editor.uid,
      ),
    ).toBe(true);
  });

  it("viewer cannot write cards or comments (and so no history)", async () => {
    const viewer = await signInAsSeedUser("viewer");
    const { sharedBoard } = seeded;
    await expect(
      cardService.updateCard(sharedBoard.activeCard2Id, viewer.uid, {
        title: "nope",
      }),
    ).rejects.toThrow();
    await expect(
      commentService.createComment(sharedBoard.activeCard2Id, viewer.uid, "x"),
    ).rejects.toThrow();
  });
});
