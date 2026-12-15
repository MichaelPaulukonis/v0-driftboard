import {
  boardService,
  listService,
  cardService,
  commentService,
} from "@/lib/firebase-service";
import type { Board, BoardMembers, BoardRole, Card } from "@/lib/types";
import { resolveMember } from "@/lib/members";
import type {
  BoardDetail,
  BoardSummary,
  CardDetail,
  CardHit,
  CardSummary,
  DriftboardReader,
  MemberRef,
  SearchOptions,
} from "./reader";
import { findVisibleList } from "./visibility";

export interface ReaderServices {
  boardService: Pick<
    typeof boardService,
    "getUserBoards" | "getBoardSharingData"
  >;
  listService: Pick<typeof listService, "getBoardLists">;
  cardService: Pick<typeof cardService, "getBoardCards" | "getCard">;
  commentService: Pick<typeof commentService, "getCardComments">;
}

const defaultServices: ReaderServices = {
  boardService,
  listService,
  cardService,
  commentService,
};

const DEFAULT_SEARCH_LIMIT = 50;
const VISIBLE_CARD_STATUSES: readonly Card["status"][] = [
  "active",
  "done",
  "archived",
];

function toBoardSummary(board: Board): BoardSummary {
  return {
    id: board.id,
    title: board.title,
    description: board.description || undefined,
    role: board.userRole,
    isShared: board.isShared,
    updatedAt: board.updatedAt,
  };
}

/**
 * Card output for tools. With `members`, adds createdBy/assignees resolved to
 * display names; without (unknown members), those fields are omitted.
 */
export function toCardSummary(card: Card, members?: BoardMembers): CardSummary {
  const summary: CardSummary = {
    id: card.id,
    title: card.title,
    description: card.description || undefined,
    status: card.status,
    position: card.position,
    updatedAt: card.updatedAt,
  };
  if (members) {
    const ref = (uid: string): MemberRef => {
      const { id, displayName } = resolveMember(uid, members);
      return { id, displayName };
    };
    summary.createdBy = card.createdBy ? ref(card.createdBy) : null;
    summary.assignees = (card.assigneeIds ?? []).map(ref);
  }
  return summary;
}

function isPermissionDenied(error: unknown): boolean {
  return (error as { code?: string })?.code === "permission-denied";
}

/**
 * DriftboardReader backed by the Firebase client SDK, acting as `userId`.
 * Access control is enforced by Firestore security rules; the caller must
 * already be signed in as that user.
 */
export function createFirebaseReader(
  userId: string,
  services: ReaderServices = defaultServices,
): DriftboardReader {
  const listBoards = async (): Promise<BoardSummary[]> => {
    const boards = await services.boardService.getUserBoards(userId);
    return boards.map(toBoardSummary);
  };

  // Undefined on failure: cards are returned without attribution.
  const loadMembers = async (
    boardId: string,
  ): Promise<BoardMembers | undefined> => {
    try {
      const { members } =
        await services.boardService.getBoardSharingData(boardId);
      return Object.fromEntries(
        members.map((m) => [
          m.userId,
          { displayName: m.displayName, role: m.role as BoardRole },
        ]),
      );
    } catch (error) {
      console.error("[driftboard-mcp] loading board members failed", error);
      return undefined;
    }
  };

  // Active lists in position order, each with its active cards in position order.
  const loadBoardContent = async (board: Board) => {
    const lists = await services.listService.getBoardLists(board.id);
    const cards = await services.cardService.getBoardCards(
      lists.map((l) => l.id),
    );
    return lists
      .sort((a, b) => a.position - b.position)
      .map((list) => ({
        list,
        cards: cards
          .filter((c) => c.listId === list.id)
          .sort((a, b) => a.position - b.position),
      }));
  };

  const loadBoardDetail = async (board: Board): Promise<BoardDetail> => {
    const [content, members] = await Promise.all([
      loadBoardContent(board),
      loadMembers(board.id),
    ]);
    return {
      board: toBoardSummary(board),
      lists: content.map(({ list, cards }) => ({
        id: list.id,
        title: list.title,
        position: list.position,
        cards: cards.map((c) => toCardSummary(c, members)),
      })),
    };
  };

  const getBoard = async (boardId: string): Promise<BoardDetail | null> => {
    // Same approach as the board page: only boards the user can see are returned.
    const boards = await services.boardService.getUserBoards(userId);
    const board = boards.find((b) => b.id === boardId);
    return board ? loadBoardDetail(board) : null;
  };

  const getCard = async (cardId: string): Promise<CardDetail | null> => {
    try {
      const card = await services.cardService.getCard(cardId);
      if (!card || !VISIBLE_CARD_STATUSES.includes(card.status)) return null;
      const location = await findVisibleList(services, userId, card.listId);
      if (!location) return null;

      const comments = await services.commentService.getCardComments(cardId);
      const members = await loadMembers(location.board.id);
      return {
        card: {
          ...toCardSummary(card, members),
          listId: card.listId,
          createdAt: card.createdAt,
        },
        comments: comments.map((c) => ({
          id: c.id,
          content: c.content,
          author: c.user.displayName || c.user.email,
          createdAt: c.createdAt,
        })),
      };
    } catch (error) {
      // Rules deny reads of cards on boards the user can't see; report as not found.
      if (isPermissionDenied(error)) return null;
      throw error;
    }
  };

  const searchCards = async (
    query: string,
    options: SearchOptions = {},
  ): Promise<CardHit[]> => {
    const needle = query.trim().toLowerCase();
    const max = options.limit ?? DEFAULT_SEARCH_LIMIT;
    if (!needle || max <= 0) return [];

    const boards = await services.boardService.getUserBoards(userId);
    const targets = options.boardId
      ? boards.filter((b) => b.id === options.boardId)
      : boards;

    const hits: CardHit[] = [];
    for (const board of targets) {
      // Members are looked up only for boards with a match.
      let members: Promise<BoardMembers | undefined> | undefined;
      for (const { list, cards } of await loadBoardContent(board)) {
        for (const card of cards) {
          const haystack =
            `${card.title}\n${card.description ?? ""}`.toLowerCase();
          if (!haystack.includes(needle)) continue;
          members ??= loadMembers(board.id);
          hits.push({
            boardId: board.id,
            boardTitle: board.title,
            listId: list.id,
            listTitle: list.title,
            card: toCardSummary(card, await members),
          });
          if (hits.length >= max) return hits;
        }
      }
    }
    return hits;
  };

  return { listBoards, getBoard, getCard, searchCards };
}
