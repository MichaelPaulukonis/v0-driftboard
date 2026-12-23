import {
  collection,
  addDoc,
  getDocs,
  doc,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  serverTimestamp,
  setDoc,
  Timestamp,
  getDoc,
  writeBatch,
  runTransaction,
  limit,
  onSnapshot,
  type QueryDocumentSnapshot,
  type DocumentData,
  type Unsubscribe,
} from "firebase/firestore";
import { db } from "./firebase";
import type {
  Board,
  List,
  Card,
  Comment,
  CommentEdit,
  CommentWithUser,
  BoardRole,
  BoardMembership,
  User,
  Activity,
} from "./types";

// Pending serverTimestamp() writes surface as null in local snapshots.
const toDateOrNow = (value: unknown): Date =>
  (value as Timestamp | null | undefined)?.toDate?.() ?? new Date();

const toList = (docSnap: QueryDocumentSnapshot<DocumentData>): List => {
  const data = docSnap.data();
  return {
    id: docSnap.id,
    ...data,
    createdAt: toDateOrNow(data.createdAt),
    updatedAt: toDateOrNow(data.updatedAt),
    hasPendingWrites: docSnap.metadata?.hasPendingWrites ?? false,
  } as List;
};

const toCard = (docSnap: QueryDocumentSnapshot<DocumentData>): Card => {
  const data = docSnap.data();
  return {
    id: docSnap.id,
    ...data,
    createdAt: toDateOrNow(data.createdAt),
    updatedAt: toDateOrNow(data.updatedAt),
    hasPendingWrites: docSnap.metadata?.hasPendingWrites ?? false,
  } as Card;
};

// Firestore caps "in" filters at 30 values, so longer ID lists need one query per chunk.
const chunkIds = (ids: string[], size = 10): string[][] =>
  Array.from({ length: Math.ceil(ids.length / size) }, (_, i) =>
    ids.slice(i * size, (i + 1) * size),
  );

export interface FirebaseBoard extends Omit<Board, "createdAt" | "updatedAt"> {
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface FirebaseList extends Omit<List, "createdAt" | "updatedAt"> {
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface FirebaseCard extends Omit<Card, "createdAt" | "updatedAt"> {
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface FirebaseComment
  extends Omit<Comment, "createdAt" | "updatedAt" | "editHistory"> {
  createdAt: Timestamp;
  updatedAt: Timestamp;
  editHistory: FirebaseCommentEdit[];
}

export interface FirebaseCommentEdit extends Omit<CommentEdit, "editedAt"> {
  editedAt: Timestamp;
}

/** Optional write metadata. `source` marks writes made outside the web UI. */
export interface WriteOptions {
  source?: "mcp";
}

// Spread into history entries and activity details; adds nothing for UI writes.
const sourceField = (options?: WriteOptions) =>
  options?.source ? { source: options.source } : {};

// --- Activity Service ---
export const activityService = {
  async logActivity(
    activity: Omit<Activity, "id" | "createdAt">,
  ): Promise<string> {
    const activitiesCollection = collection(db, "activities");
    const activityData = {
      ...activity,
      createdAt: serverTimestamp(),
    };
    const docRef = await addDoc(activitiesCollection, activityData);
    return docRef.id;
  },

  async getBoardActivities(
    boardId: string,
    limitCount: number = 50,
  ): Promise<Activity[]> {
    const q = query(
      collection(db, "activities"),
      where("boardId", "==", boardId),
      orderBy("createdAt", "desc"),
      limit(limitCount),
    );
    const snapshot = await getDocs(q);
    return snapshot.docs.map((doc) => {
      const data = doc.data();
      return {
        id: doc.id,
        ...data,
        createdAt: (data.createdAt as Timestamp)?.toDate(),
      } as Activity;
    });
  },
};

// --- User Service ---
// users/{uid} (incl. email) is readable only by its owner. Other people's names come from
// the public profiles/{uid} doc (displayName only; get-by-uid, no listing), so
// getUserById returns no email. There is no email lookup: people join boards by invite link.
export const userService = {
  async getUserById(userId: string): Promise<User | null> {
    const profileSnap = await getDoc(doc(db, "profiles", userId));
    if (!profileSnap.exists()) return null;
    return {
      id: profileSnap.id,
      displayName: profileSnap.data().displayName,
    } as User;
  },
};

// --- Board Service ---
export const boardService = {
  /**
   * Creates a new board for the specified user.
   * @param userId - The ID of the user creating the board.
   * @param title - The title of the board.
   * @param description - Optional description of the board.
   * @returns The ID of the created board.
   */
  async createBoard(
    userId: string,
    title: string,
    description?: string,
  ): Promise<string> {
    const boardsCollection = collection(db, "boards_current");
    const boardRef = doc(boardsCollection);

    const boardData = {
      title,
      description: description || "",
      userId,
      ownerId: userId,
      createdBy: userId,
      updatedBy: userId,
      status: "active" as const,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    const historyRef = doc(collection(boardRef, "history"));
    const historyData = {
      changeType: "create",
      createdAt: serverTimestamp(),
      createdBy: userId,
      snapshot: boardData,
    };

    const membershipId = `${boardRef.id}_${userId}`;
    const membershipRef = doc(db, "board_memberships", membershipId);
    const membershipData = {
      id: membershipId,
      boardId: boardRef.id,
      userId: userId,
      role: "owner" as const,
      addedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    const batch = writeBatch(db);
    batch.set(boardRef, boardData);
    batch.set(historyRef, historyData);
    batch.set(membershipRef, membershipData);

    await batch.commit();

    await activityService.logActivity({
      boardId: boardRef.id,
      userId: userId,
      action: "CREATE_BOARD",
      details: { title },
    });

    return boardRef.id;
  },

  /**
   * Retrieves the membership details for a specific user on a board.
   * @param boardId - The ID of the board.
   * @param userId - The ID of the user.
   * @returns The membership object or null if not found.
   */
  async getBoardMembership(
    boardId: string,
    userId: string,
  ): Promise<BoardMembership | null> {
    const membershipId = `${boardId}_${userId}`;
    const membershipRef = doc(db, "board_memberships", membershipId);
    const membershipSnap = await getDoc(membershipRef);
    if (!membershipSnap.exists()) return null;
    const data = membershipSnap.data();
    return {
      id: membershipSnap.id,
      boardId: data.boardId,
      userId: data.userId,
      role: data.role,
      addedAt: (data.addedAt as Timestamp).toDate(),
      updatedAt: (data.updatedAt as Timestamp).toDate(),
    } as BoardMembership;
  },

  /**
   * Checks if a user is a member or owner of a board.
   * @param boardId - The ID of the board.
   * @param userId - The ID of the user.
   * @returns True if the user is a member or owner, false otherwise.
   */
  async isBoardMember(boardId: string, userId: string): Promise<boolean> {
    const membershipId = `${boardId}_${userId}`;
    const membershipRef = doc(db, "board_memberships", membershipId);
    const membershipSnap = await getDoc(membershipRef);
    if (membershipSnap.exists()) return true;
    const boardDoc = await getDoc(doc(db, "boards_current", boardId));
    return (
      boardDoc.exists() &&
      (boardDoc.data().userId === userId || boardDoc.data().ownerId === userId)
    );
  },

  /**
   * Verifies if a user is the owner of a board.
   * @param boardId - The ID of the board.
   * @param userId - The ID of the user.
   * @returns True if the user is the owner, false otherwise.
   */
  async verifyBoardOwnership(
    boardId: string,
    userId: string,
  ): Promise<boolean> {
    const role = await this.getBoardRole(boardId, userId);
    return role === "owner";
  },

  /**
   * Gets the role of a user on a board.
   * @param boardId - The ID of the board.
   * @param userId - The ID of the user.
   * @returns The role ('owner', 'editor', 'viewer') or null if not a member.
   */
  async getBoardRole(
    boardId: string,
    userId: string,
  ): Promise<BoardRole | null> {
    const membership = await this.getBoardMembership(boardId, userId);
    if (membership) return membership.role;
    const boardDoc = await getDoc(doc(db, "boards_current", boardId));
    if (
      boardDoc.exists() &&
      (boardDoc.data().ownerId === userId || boardDoc.data().userId === userId)
    ) {
      return "owner";
    }
    return null;
  },

  /**
   * Retrieves all active boards for a user.
   * @param userId - The ID of the user.
   * @returns An array of Board objects.
   */
  async getUserBoards(userId: string): Promise<Board[]> {
    const membershipsQuery = query(
      collection(db, "board_memberships"),
      where("userId", "==", userId),
    );
    const membershipsSnap = await getDocs(membershipsQuery);
    const membershipMap: Record<string, BoardRole> = {};
    membershipsSnap.docs.forEach((doc) => {
      membershipMap[doc.data().boardId] = doc.data().role;
    });

    const legacyQuery = query(
      collection(db, "boards_current"),
      where("userId", "==", userId),
      where("status", "==", "active"),
    );
    const legacySnap = await getDocs(legacyQuery);

    const allBoardIds = Array.from(
      new Set([
        ...Object.keys(membershipMap),
        ...legacySnap.docs.map((doc) => doc.id),
      ]),
    );
    if (allBoardIds.length === 0) return [];

    const boards: Board[] = [];
    for (const chunk of chunkIds(allBoardIds)) {
      const boardsQuery = query(
        collection(db, "boards_current"),
        where("__name__", "in", chunk),
        where("status", "==", "active"),
      );
      const boardsSnap = await getDocs(boardsQuery);
      boards.push(
        ...boardsSnap.docs.map((doc) => {
          const data = doc.data() as FirebaseBoard;
          const boardId = doc.id;
          let userRole = membershipMap[boardId];
          if (!userRole && (data.ownerId === userId || data.userId === userId))
            userRole = "owner";
          return {
            ...data,
            id: boardId,
            ownerId: data.ownerId || data.userId,
            createdAt: data.createdAt.toDate(),
            updatedAt: data.updatedAt.toDate(),
            userRole,
            isShared: userRole && userRole !== "owner" ? true : undefined,
          } as Board;
        }),
      );
    }
    return boards.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  },

  /**
   * Updates a board's title or description.
   * @param boardId - The ID of the board.
   * @param userId - The ID of the user performing the update.
   * @param updates - The fields to update.
   */
  async updateBoard(
    boardId: string,
    userId: string,
    updates: Partial<Pick<Board, "title" | "description">>,
  ): Promise<void> {
    const boardRef = doc(db, "boards_current", boardId);
    const membershipRef = doc(db, "board_memberships", `${boardId}_${userId}`);
    await runTransaction(db, async (transaction) => {
      const [boardDoc, membershipDoc] = await Promise.all([
        transaction.get(boardRef),
        transaction.get(membershipRef),
      ]);
      if (!boardDoc.exists()) throw new Error("Board not found");
      const boardData = boardDoc.data() as FirebaseBoard;
      const role = membershipDoc.exists()
        ? membershipDoc.data().role
        : boardData.ownerId === userId || boardData.userId === userId
          ? "owner"
          : null;
      if (role !== "owner" && role !== "editor")
        throw new Error("Unauthorized to update board");
      const newData = {
        ...boardDoc.data(),
        ...updates,
        updatedBy: userId,
        updatedAt: serverTimestamp(),
      };
      transaction.set(doc(collection(boardRef, "history")), {
        changeType: "update",
        createdAt: serverTimestamp(),
        createdBy: userId,
        snapshot: newData,
      });
      transaction.update(boardRef, {
        ...updates,
        updatedBy: userId,
        updatedAt: serverTimestamp(),
      });
    });
  },

  /**
   * Marks a board as deleted.
   * @param boardId - The ID of the board.
   * @param userId - The ID of the user performing the delete.
   */
  async deleteBoard(boardId: string, userId: string): Promise<void> {
    const boardRef = doc(db, "boards_current", boardId);
    const membershipRef = doc(db, "board_memberships", `${boardId}_${userId}`);
    await runTransaction(db, async (transaction) => {
      const [boardDoc, membershipDoc] = await Promise.all([
        transaction.get(boardRef),
        transaction.get(membershipRef),
      ]);
      if (!boardDoc.exists()) throw new Error("Board not found");
      const boardData = boardDoc.data() as FirebaseBoard;
      const role = membershipDoc.exists()
        ? membershipDoc.data().role
        : boardData.ownerId === userId || boardData.userId === userId
          ? "owner"
          : null;
      if (role !== "owner")
        throw new Error("Only the owner can delete the board");
      transaction.set(doc(collection(boardRef, "history")), {
        changeType: "delete",
        createdAt: serverTimestamp(),
        createdBy: userId,
        snapshot: boardDoc.data(),
      });
      transaction.update(boardRef, {
        status: "deleted",
        updatedBy: userId,
        updatedAt: serverTimestamp(),
      });
    });
  },

  /**
   * Exports board data to JSON string.
   * @param boardId - The ID of the board to export.
   * @returns JSON string of board data.
   */
  async exportBoardData(boardId: string): Promise<string> {
    const boardDoc = await getDoc(doc(db, "boards_current", boardId));
    if (!boardDoc.exists()) throw new Error("Board not found");
    const board = { id: boardDoc.id, ...boardDoc.data() } as Board;
    const lists = await listService.getBoardLists(boardId);
    const listIds = lists.map((l) => l.id);
    const cards = await cardService.getBoardCards(listIds);
    const cardsWithComments = await Promise.all(
      cards.map(async ({ hasPendingWrites: _pending, ...card }) => ({
        ...card,
        comments: await commentService.getCardComments(card.id),
      })),
    );
    const listsWithCards = lists.map(
      ({ hasPendingWrites: _pending, ...list }) => ({
        ...list,
        cards: cardsWithComments.filter((card) => card.listId === list.id),
      }),
    );
    return JSON.stringify({ board, lists: listsWithCards }, null, 2);
  },

  /**
   * Retrieves sharing data for a board (members and shared status).
   * @param boardId - The ID of the board.
   * @returns Object containing isShared boolean and members array.
   */
  async getBoardSharingData(boardId: string): Promise<{
    isShared: boolean;
    members: Array<{
      userId: string;
      displayName: string;
      photoURL: string | null;
      role: string;
    }>;
  }> {
    const membershipsQuery = query(
      collection(db, "board_memberships"),
      where("boardId", "==", boardId),
    );
    const membershipsSnap = await getDocs(membershipsQuery);

    // Get all unique user IDs including owner
    const boardDoc = await getDoc(doc(db, "boards_current", boardId));
    const boardData = boardDoc.data();
    const ownerId = boardData?.ownerId || boardData?.userId;

    const membersData: any[] = [];
    const memberIds = new Set<string>();

    if (ownerId) {
      memberIds.add(ownerId);
      const ownerUser = await userService.getUserById(ownerId);
      membersData.push({
        userId: ownerId,
        displayName: ownerUser?.displayName || ownerUser?.email || "Owner",
        email: ownerUser?.email,
        photoURL: null,
        role: "owner",
      });
    }

    for (const doc of membershipsSnap.docs) {
      const data = doc.data();
      if (!memberIds.has(data.userId)) {
        memberIds.add(data.userId);
        const user = await userService.getUserById(data.userId);
        membersData.push({
          userId: data.userId,
          displayName: user?.displayName || user?.email || "Unknown",
          email: user?.email,
          photoURL: null,
          role: data.role,
        });
      }
    }

    return {
      isShared: membersData.length > 1,
      members: membersData,
    };
  },
};

// --- Invite Service ---
// Single-use invite links: invites/{token}. The unguessable token is the secret; rules let
// the board owner create/list/revoke, and a signed-in holder redeem it (see firestore.rules).
export type InviteRole = "editor" | "viewer";

export interface Invite {
  token: string;
  boardId: string;
  role: InviteRole;
  createdBy: string;
  createdAt: Date;
  expiresAt: Date;
}

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** 24 random bytes -> 32 URL-safe chars (the rules require >= 32). */
function generateInviteToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function toInvite(token: string, data: any): Invite {
  return {
    token,
    boardId: data.boardId,
    role: data.role,
    createdBy: data.createdBy,
    createdAt: (data.createdAt as Timestamp)?.toDate?.() ?? new Date(),
    expiresAt: (data.expiresAt as Timestamp).toDate(),
  };
}

export const inviteService = {
  async createInvite(
    boardId: string,
    userId: string,
    role: InviteRole,
  ): Promise<Invite> {
    const token = generateInviteToken();
    const expiresAt = new Date(Date.now() + INVITE_TTL_MS);
    await setDoc(doc(db, "invites", token), {
      boardId,
      role,
      createdBy: userId,
      createdAt: serverTimestamp(),
      expiresAt: Timestamp.fromDate(expiresAt),
    });
    return {
      token,
      boardId,
      role,
      createdBy: userId,
      createdAt: new Date(),
      expiresAt,
    };
  },

  /** Pending (unexpired) invites for a board; the board owner only. */
  async listInvites(boardId: string): Promise<Invite[]> {
    const snap = await getDocs(
      query(collection(db, "invites"), where("boardId", "==", boardId)),
    );
    const now = Date.now();
    return snap.docs
      .map((d) => toInvite(d.id, d.data()))
      .filter((i) => i.expiresAt.getTime() > now)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  },

  async revokeInvite(token: string): Promise<void> {
    await deleteDoc(doc(db, "invites", token));
  },

  async getInvite(token: string): Promise<Invite | null> {
    const snap = await getDoc(doc(db, "invites", token));
    return snap.exists() ? toInvite(snap.id, snap.data()) : null;
  },

  /**
   * Whether the user already has access to the invite's board. Not boardService.isBoardMember:
   * it reads the board doc, which a non-member cannot do. The creator is the board owner
   * (rules), who may have no membership doc on legacy boards; never write them a lower role.
   */
  async hasAccess(invite: Invite, userId: string): Promise<boolean> {
    if (invite.createdBy === userId) return true;
    return !!(await boardService.getBoardMembership(invite.boardId, userId));
  },

  /**
   * Redeem an invite as the signed-in user: create their membership and consume the invite in
   * one batch. If they are already a member the invite is left unused.
   */
  async redeemInvite(
    token: string,
    userId: string,
  ): Promise<{ boardId: string; alreadyMember: boolean }> {
    const invite = await this.getInvite(token);
    if (!invite)
      throw new Error("This invite link is invalid or has already been used");
    if (invite.expiresAt.getTime() <= Date.now())
      throw new Error("This invite link has expired");

    if (await this.hasAccess(invite, userId))
      return { boardId: invite.boardId, alreadyMember: true };

    const membershipId = `${invite.boardId}_${userId}`;
    const batch = writeBatch(db);
    batch.set(doc(db, "board_memberships", membershipId), {
      id: membershipId,
      boardId: invite.boardId,
      userId,
      role: invite.role,
      addedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      inviteToken: token,
    });
    batch.delete(doc(db, "invites", token));
    await batch.commit();

    try {
      await activityService.logActivity({
        boardId: invite.boardId,
        userId,
        action: "JOIN_BOARD",
        details: { role: invite.role },
      });
    } catch (e) {
      console.error("Activity log error:", e);
    }
    return { boardId: invite.boardId, alreadyMember: false };
  },
};

// --- List Service ---
export const listService = {
  async createList(
    boardId: string,
    userId: string,
    title: string,
    position: number,
  ): Promise<string> {
    const listRef = doc(collection(db, "lists_current"));
    const listData = {
      title,
      boardId,
      position,
      status: "active" as const,
      createdBy: userId,
      updatedBy: userId,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    const batch = writeBatch(db);
    batch.set(listRef, listData);
    batch.set(doc(collection(listRef, "history")), {
      changeType: "create",
      createdAt: serverTimestamp(),
      createdBy: userId,
      snapshot: listData,
    });
    await batch.commit();
    await activityService.logActivity({
      boardId,
      userId,
      action: "CREATE_LIST",
      details: { title, listId: listRef.id },
    });
    return listRef.id;
  },

  subscribeBoardLists(
    boardId: string,
    onLists: (lists: List[]) => void,
    onError?: (error: Error) => void,
  ): Unsubscribe {
    const q = query(
      collection(db, "lists_current"),
      where("boardId", "==", boardId),
      where("status", "==", "active"),
      orderBy("position", "asc"),
    );
    // includeMetadataChanges so the pending -> committed transition emits.
    return onSnapshot(
      q,
      { includeMetadataChanges: true },
      (snap) => onLists(snap.docs.map(toList)),
      (error) => {
        console.error("Error in subscribeBoardLists:", error);
        onError?.(error);
      },
    );
  },

  async getBoardLists(boardId: string): Promise<List[]> {
    const q = query(
      collection(db, "lists_current"),
      where("boardId", "==", boardId),
      where("status", "==", "active"),
      orderBy("position", "asc"),
    );
    const snap = await getDocs(q);
    return snap.docs.map(toList);
  },

  async getListsByStatus(
    boardId: string,
    status: List["status"],
  ): Promise<List[]> {
    const q = query(
      collection(db, "lists_current"),
      where("boardId", "==", boardId),
      where("status", "==", status),
      orderBy("updatedAt", "desc"),
    );
    const snap = await getDocs(q);
    return snap.docs.map(
      (doc) =>
        ({
          id: doc.id,
          ...doc.data(),
          createdAt: (doc.data().createdAt as Timestamp).toDate(),
          updatedAt: (doc.data().updatedAt as Timestamp).toDate(),
        }) as List,
    );
  },

  async updateList(
    listId: string,
    userId: string,
    updates: Partial<Pick<List, "title" | "position">>,
  ): Promise<void> {
    const listRef = doc(db, "lists_current", listId);
    await runTransaction(db, async (transaction) => {
      const docSnap = await transaction.get(listRef);
      if (!docSnap.exists()) throw new Error("List not found");
      const newData = {
        ...docSnap.data(),
        ...updates,
        updatedBy: userId,
        updatedAt: serverTimestamp(),
      };
      transaction.set(doc(collection(listRef, "history")), {
        changeType: "update",
        createdAt: serverTimestamp(),
        createdBy: userId,
        snapshot: newData,
      });
      transaction.update(listRef, {
        ...updates,
        updatedBy: userId,
        updatedAt: serverTimestamp(),
      });
    });
  },

  async deleteList(listId: string, userId: string): Promise<void> {
    const listRef = doc(db, "lists_current", listId);
    const cardsQuery = query(
      collection(db, "cards_current"),
      where("listId", "==", listId),
      where("status", "==", "active"),
    );
    const cardsSnapshot = await getDocs(cardsQuery);
    await runTransaction(db, async (transaction) => {
      const listDoc = await transaction.get(listRef);
      if (!listDoc.exists()) throw new Error("List not found");
      cardsSnapshot.docs.forEach((cardDoc) =>
        transaction.update(cardDoc.ref, {
          status: "deleted",
          updatedBy: userId,
          updatedAt: serverTimestamp(),
        }),
      );
      transaction.set(doc(collection(listRef, "history")), {
        changeType: "delete",
        createdAt: serverTimestamp(),
        createdBy: userId,
        snapshot: listDoc.data(),
        cascadedCardIds: cardsSnapshot.docs.map((d) => d.id),
      });
      transaction.update(listRef, {
        status: "deleted",
        updatedBy: userId,
        updatedAt: serverTimestamp(),
      });
    });
  },

  async reorderLists(
    listUpdates: { id: string; position: number }[],
    userId: string,
  ): Promise<void> {
    const batch = writeBatch(db);
    listUpdates.forEach(({ id, position }) =>
      batch.update(doc(db, "lists_current", id), {
        position,
        updatedBy: userId,
        updatedAt: serverTimestamp(),
      }),
    );
    await batch.commit();
  },

  async restoreList(listId: string, userId: string): Promise<void> {
    const listRef = doc(db, "lists_current", listId);
    await runTransaction(db, async (transaction) => {
      const listDoc = await transaction.get(listRef);
      if (!listDoc.exists()) throw new Error("List not found");
      const historyQuery = query(
        collection(listRef, "history"),
        where("changeType", "==", "delete"),
        orderBy("createdAt", "desc"),
        limit(1),
      );
      const historySnapshot = await getDocs(historyQuery);
      const cascadedCardIds =
        historySnapshot.docs[0]?.data()?.cascadedCardIds || [];
      cascadedCardIds.forEach((cardId: string) =>
        transaction.update(doc(db, "cards_current", cardId), {
          status: "active",
          updatedBy: userId,
          updatedAt: serverTimestamp(),
        }),
      );
      transaction.set(doc(collection(listRef, "history")), {
        changeType: "update",
        subType: "restore",
        createdAt: serverTimestamp(),
        createdBy: userId,
        snapshot: { ...listDoc.data(), status: "active" },
      });
      transaction.update(listRef, {
        status: "active",
        updatedBy: userId,
        updatedAt: serverTimestamp(),
      });
    });
  },
};

// --- Card Service ---
export const cardService = {
  async createCard(
    listId: string,
    userId: string,
    title: string,
    description?: string,
    position?: number,
    options?: WriteOptions,
  ): Promise<string> {
    const cardRef = doc(collection(db, "cards_current"));
    const cardPosition =
      position ?? (await cardService.nextBottomPosition(listId));
    const cardData = {
      title,
      description: description || "",
      listId,
      position: cardPosition,
      status: "active" as const,
      createdBy: userId,
      updatedBy: userId,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    const batch = writeBatch(db);
    batch.set(cardRef, cardData);
    batch.set(doc(collection(cardRef, "history")), {
      changeType: "create",
      createdAt: serverTimestamp(),
      createdBy: userId,
      snapshot: cardData,
      ...sourceField(options),
    });
    await batch.commit();
    try {
      const listSnap = await getDoc(doc(db, "lists_current", listId));
      const boardId = listSnap.data()?.boardId;
      if (boardId)
        await activityService.logActivity({
          boardId,
          userId,
          action: "CREATE_CARD",
          details: {
            title,
            cardId: cardRef.id,
            listId,
            ...sourceField(options),
          },
        });
    } catch (e) {
      console.error("Activity log error:", e);
    }
    return cardRef.id;
  },

  /**
   * Position for a card appended to the bottom of a list: max active position + 1.
   * Done/archive/delete leave gaps, so the active count can collide with the last card.
   */
  async nextBottomPosition(listId: string): Promise<number> {
    const cards = await cardService.getListCards(listId);
    return cards.reduce((max, c) => Math.max(max, c.position), -1) + 1;
  },

  subscribeListCards(
    listId: string,
    onCards: (cards: Card[]) => void,
    onError?: (error: Error) => void,
  ): Unsubscribe {
    const q = query(
      collection(db, "cards_current"),
      where("listId", "==", listId),
      where("status", "==", "active"),
      orderBy("position", "asc"),
    );
    return onSnapshot(
      q,
      // Metadata changes ensure the pending -> committed transition re-emits.
      { includeMetadataChanges: true },
      (snap) => onCards(snap.docs.map(toCard)),
      (error) => {
        console.error(`Error in subscribeListCards (${listId}):`, error);
        onError?.(error);
      },
    );
  },

  async getListCards(listId: string): Promise<Card[]> {
    const q = query(
      collection(db, "cards_current"),
      where("listId", "==", listId),
      where("status", "==", "active"),
      orderBy("position", "asc"),
    );
    const snap = await getDocs(q);
    return snap.docs.map(toCard);
  },

  /**
   * Retrieves a single card by ID, regardless of status.
   * Does not check status or whether the card's list/board is still visible
   * (rules may allow reads on deleted boards) - callers must do both.
   * @param cardId - The ID of the card.
   * @returns The Card, or null if it does not exist.
   */
  async getCard(cardId: string): Promise<Card | null> {
    const docSnap = await getDoc(doc(db, "cards_current", cardId));
    if (!docSnap.exists()) return null;
    const data = docSnap.data();
    return {
      id: docSnap.id,
      ...data,
      createdAt: (data.createdAt as Timestamp).toDate(),
      updatedAt: (data.updatedAt as Timestamp).toDate(),
    } as Card;
  },

  async getBoardCards(listIds: string[]): Promise<Card[]> {
    if (listIds.length === 0) return [];
    const cards: Card[] = [];
    for (const chunk of chunkIds(listIds)) {
      const q = query(
        collection(db, "cards_current"),
        where("listId", "in", chunk),
        where("status", "==", "active"),
        orderBy("position", "asc"),
      );
      const snap = await getDocs(q);
      cards.push(
        ...snap.docs.map(
          (doc) =>
            ({
              id: doc.id,
              ...doc.data(),
              createdAt: (doc.data().createdAt as Timestamp).toDate(),
              updatedAt: (doc.data().updatedAt as Timestamp).toDate(),
            }) as Card,
        ),
      );
    }
    // Each query only orders its own chunk. Firestore breaks position ties by document ID.
    return cards.sort(
      (a, b) => a.position - b.position || (a.id < b.id ? -1 : 1),
    );
  },

  async getCardsByStatus(
    boardId: string,
    status: Card["status"],
  ): Promise<Card[]> {
    const listsQuery = query(
      collection(db, "lists_current"),
      where("boardId", "==", boardId),
      where("status", "==", "active"),
    );
    const listsSnap = await getDocs(listsQuery);
    const listIds = listsSnap.docs.map((doc) => doc.id);
    if (listIds.length === 0) return [];
    const cards: Card[] = [];
    for (const chunk of chunkIds(listIds)) {
      const q = query(
        collection(db, "cards_current"),
        where("listId", "in", chunk),
        where("status", "==", status),
        orderBy("updatedAt", "desc"),
      );
      const snap = await getDocs(q);
      cards.push(
        ...snap.docs.map(
          (doc) =>
            ({
              id: doc.id,
              ...doc.data(),
              createdAt: (doc.data().createdAt as Timestamp).toDate(),
              updatedAt: (doc.data().updatedAt as Timestamp).toDate(),
            }) as Card,
        ),
      );
    }
    return cards.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  },

  async updateCard(
    cardId: string,
    userId: string,
    updates: Partial<
      Pick<
        Card,
        | "title"
        | "description"
        | "listId"
        | "position"
        | "status"
        | "assigneeIds"
      >
    >,
    options?: WriteOptions,
  ): Promise<void> {
    const cardRef = doc(db, "cards_current", cardId);
    await runTransaction(db, async (transaction) => {
      const docSnap = await transaction.get(cardRef);
      if (!docSnap.exists()) throw new Error("Card not found");
      if (updates.assigneeIds) {
        // Set semantics: the caller sends the full list. Every assignee must be
        // the board owner or hold a membership. Rules only check it's a list.
        updates = {
          ...updates,
          assigneeIds: [...new Set(updates.assigneeIds)],
        };
        const assigneeIds = updates.assigneeIds!;
        if (assigneeIds.length > 0) {
          const listSnap = await transaction.get(
            doc(db, "lists_current", docSnap.data().listId),
          );
          const boardId = listSnap.exists()
            ? listSnap.data()?.boardId
            : undefined;
          if (!boardId) throw new Error("Card's list or board not found");
          const boardSnap = await transaction.get(
            doc(db, "boards_current", boardId),
          );
          if (!boardSnap.exists()) throw new Error("Board not found");
          const ownerId = boardSnap.data()?.ownerId || boardSnap.data()?.userId;
          for (const uid of assigneeIds) {
            if (uid === ownerId) continue;
            const membership = await transaction.get(
              doc(db, "board_memberships", `${boardId}_${uid}`),
            );
            if (!membership.exists()) {
              throw new Error(`Assignee ${uid} is not a member of this board`);
            }
          }
        }
      }
      const newData = {
        ...docSnap.data(),
        ...updates,
        updatedBy: userId,
        updatedAt: serverTimestamp(),
      };
      transaction.set(doc(collection(cardRef, "history")), {
        changeType: "update",
        createdAt: serverTimestamp(),
        createdBy: userId,
        snapshot: newData,
        ...sourceField(options),
      });
      transaction.update(cardRef, {
        ...updates,
        updatedBy: userId,
        updatedAt: serverTimestamp(),
      });
    });
  },

  async updateCardStatus(
    cardId: string,
    userId: string,
    status: Card["status"],
    options?: WriteOptions,
  ): Promise<void> {
    const cardRef = doc(db, "cards_current", cardId);
    await runTransaction(db, async (transaction) => {
      const docSnap = await transaction.get(cardRef);
      if (!docSnap.exists()) throw new Error("Card not found");
      const current = docSnap.data();
      // Restoring puts the card at the bottom of its list.
      const restoring = status === "active" && current.status !== "active";
      const placement = restoring
        ? { position: await cardService.nextBottomPosition(current.listId) }
        : {};
      const changes = {
        status,
        ...placement,
        updatedBy: userId,
        updatedAt: serverTimestamp(),
      };
      transaction.set(doc(collection(cardRef, "history")), {
        changeType: "update",
        subType: "status_change",
        createdAt: serverTimestamp(),
        createdBy: userId,
        snapshot: { ...current, ...changes },
        ...sourceField(options),
      });
      transaction.update(cardRef, changes);
    });
  },

  async deleteCard(
    cardId: string,
    userId: string,
    options?: WriteOptions,
  ): Promise<void> {
    const cardRef = doc(db, "cards_current", cardId);
    await runTransaction(db, async (transaction) => {
      const docSnap = await transaction.get(cardRef);
      if (!docSnap.exists()) throw new Error("Card not found");
      transaction.set(doc(collection(cardRef, "history")), {
        changeType: "delete",
        createdAt: serverTimestamp(),
        createdBy: userId,
        snapshot: docSnap.data(),
        ...sourceField(options),
      });
      transaction.update(cardRef, {
        status: "deleted",
        updatedBy: userId,
        updatedAt: serverTimestamp(),
      });
    });
  },

  /**
   * Moves a card to `newListId` at `position` (clamped; omitted = bottom) and
   * renumbers active cards in the source and destination lists to 0..n-1.
   * Same-list moves reorder within the list. Writes one history entry for the
   * moved card and one MOVE_CARD activity.
   */
  async moveCard(
    cardId: string,
    userId: string,
    newListId: string,
    position?: number,
    options?: WriteOptions,
  ): Promise<void> {
    const cardRef = doc(db, "cards_current", cardId);
    const moved = await runTransaction(db, async (transaction) => {
      const docSnap = await transaction.get(cardRef);
      if (!docSnap.exists()) throw new Error("Card not found");
      const current = docSnap.data();
      if (current.status !== "active")
        throw new Error("Only active cards can be moved");
      const fromListId: string = current.listId;
      // Client-SDK transactions can't run queries, so sibling positions are
      // read outside it. A concurrent move can leave a gap or a duplicate
      // position in either list; the next move in that list renumbers it.
      const others = (await cardService.getListCards(newListId)).filter(
        (c) => c.id !== cardId,
      );
      const index = Math.min(
        Math.max(position ?? others.length, 0),
        others.length,
      );
      const destination = [
        ...others.slice(0, index),
        null,
        ...others.slice(index),
      ];
      const source =
        fromListId === newListId
          ? []
          : (await cardService.getListCards(fromListId)).filter(
              (c) => c.id !== cardId,
            );

      const stamp = { updatedBy: userId, updatedAt: serverTimestamp() };
      transaction.set(doc(collection(cardRef, "history")), {
        changeType: "update",
        subType: "move",
        createdAt: serverTimestamp(),
        createdBy: userId,
        snapshot: { ...current, listId: newListId, position: index, ...stamp },
        ...sourceField(options),
      });
      transaction.update(cardRef, {
        listId: newListId,
        position: index,
        ...stamp,
      });
      const renumber = (cards: (Card | null)[]) =>
        cards.forEach((c, i) => {
          if (c && c.position !== i)
            transaction.update(doc(db, "cards_current", c.id), {
              position: i,
              ...stamp,
            });
        });
      renumber(destination);
      renumber(source);
      return { title: current.title as string, fromListId };
    });
    try {
      const listSnap = await getDoc(doc(db, "lists_current", newListId));
      if (listSnap.exists())
        await activityService.logActivity({
          boardId: listSnap.data().boardId,
          userId,
          action: "MOVE_CARD",
          details: {
            cardId,
            cardTitle: moved.title,
            fromListId: moved.fromListId,
            toListId: newListId,
            ...sourceField(options),
          },
        });
    } catch (e) {
      console.error("Activity log error:", e);
    }
  },
};

// --- Comment Service ---
export const commentService = {
  async createComment(
    cardId: string,
    userId: string,
    content: string,
    options?: WriteOptions,
  ): Promise<string> {
    const commentRef = doc(collection(db, "comments_current"));
    const commentData = {
      cardId,
      userId,
      content,
      status: "active" as const,
      createdBy: userId,
      updatedBy: userId,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    const batch = writeBatch(db);
    batch.set(commentRef, commentData);
    batch.set(doc(collection(commentRef, "history")), {
      changeType: "create",
      createdAt: serverTimestamp(),
      createdBy: userId,
      snapshot: commentData,
      ...sourceField(options),
    });
    await batch.commit();
    try {
      const cardSnap = await getDoc(doc(db, "cards_current", cardId));
      if (cardSnap.exists()) {
        const listSnap = await getDoc(
          doc(db, "lists_current", cardSnap.data().listId),
        );
        if (listSnap.exists())
          await activityService.logActivity({
            boardId: listSnap.data().boardId,
            userId,
            action: "COMMENT",
            details: {
              cardId,
              commentId: commentRef.id,
              content: content.substring(0, 50),
              ...sourceField(options),
            },
          });
      }
    } catch (e) {
      console.error("Activity log error:", e);
    }
    return commentRef.id;
  },

  async getCardComments(cardId: string): Promise<CommentWithUser[]> {
    const q = query(
      collection(db, "comments_current"),
      where("cardId", "==", cardId),
      where("status", "==", "active"),
      orderBy("createdAt", "asc"),
    );
    const snap = await getDocs(q);
    // One profile read per unique author, not per comment.
    const userIds = [...new Set(snap.docs.map((d) => d.data().userId))];
    const users = new Map(
      await Promise.all(
        userIds.map(
          async (id) => [id, await userService.getUserById(id)] as const,
        ),
      ),
    );
    return snap.docs.map((docSnap) => {
      const data = docSnap.data();
      const user = users.get(data.userId);
      return {
        id: docSnap.id,
        ...data,
        createdAt: (data.createdAt as Timestamp).toDate(),
        updatedAt: (data.updatedAt as Timestamp).toDate(),
        editHistory: [],
        user: {
          displayName: user?.displayName,
          email: user?.email || "Unknown",
        },
      } as unknown as CommentWithUser;
    });
  },

  async updateComment(
    commentId: string,
    userId: string,
    newContent: string,
  ): Promise<void> {
    const ref = doc(db, "comments_current", commentId);
    await runTransaction(db, async (transaction) => {
      const snap = await transaction.get(ref);
      if (!snap.exists()) throw new Error("Comment not found");
      const newData = {
        ...snap.data(),
        content: newContent,
        updatedBy: userId,
        updatedAt: serverTimestamp(),
      };
      transaction.set(doc(collection(ref, "history")), {
        changeType: "update",
        createdAt: serverTimestamp(),
        createdBy: userId,
        snapshot: newData,
      });
      transaction.update(ref, {
        content: newContent,
        updatedBy: userId,
        updatedAt: serverTimestamp(),
      });
    });
  },

  async deleteComment(commentId: string, userId: string): Promise<void> {
    const ref = doc(db, "comments_current", commentId);
    await runTransaction(db, async (transaction) => {
      const snap = await transaction.get(ref);
      if (!snap.exists()) throw new Error("Comment not found");
      transaction.set(doc(collection(ref, "history")), {
        changeType: "delete",
        createdAt: serverTimestamp(),
        createdBy: userId,
        snapshot: snap.data(),
      });
      transaction.update(ref, {
        status: "deleted",
        updatedBy: userId,
        updatedAt: serverTimestamp(),
      });
    });
  },
};

// --- General History Helper ---
export async function getHistoryForDocument(
  collectionName: string,
  documentId: string,
): Promise<any[]> {
  try {
    const q = query(
      collection(db, `${collectionName}/${documentId}/history`),
      orderBy("createdAt", "desc"),
    );
    const snap = await getDocs(q);
    return snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  } catch (error) {
    console.error(`History error:`, error);
    return [];
  }
}
export async function fetchBoardDataForExport(
  boardId: string,
): Promise<any | null> {
  const board = await getDoc(doc(db, "boards_current", boardId));
  if (!board.exists()) return null;
  const lists = await listService.getBoardLists(boardId);
  const data = {
    ...board.data(),
    lists: await Promise.all(
      lists.map(async (l) => ({
        ...l,
        cards: await cardService.getListCards(l.id),
      })),
    ),
    exportedAt: new Date().toISOString(),
  };
  return data;
}
