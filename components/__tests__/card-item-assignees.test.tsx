import { describe, it, expect, vi } from "vitest";
import { screen } from "@testing-library/react";
import { CardItem } from "../card-item";
import type { BoardMembers, Card } from "@/lib/types";
import {
  renderWithProviders,
  mockBoardContextValue,
} from "@/lib/__tests__/test-utils";

vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ user: { uid: "test-user", email: "t@example.com" } }),
}));

vi.mock("@/lib/firebase-service", () => ({
  commentService: {
    getCardComments: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock("@atlaskit/pragmatic-drag-and-drop/element/adapter", () => ({
  draggable: vi.fn(() => vi.fn()),
  dropTargetForElements: vi.fn(() => vi.fn()),
}));

vi.mock("@atlaskit/pragmatic-drag-and-drop-hitbox/closest-edge", () => ({
  attachClosestEdge: vi.fn(),
  extractClosestEdge: vi.fn(),
}));

vi.mock("../card-detail-dialog", () => ({
  CardDetailDialog: () => <div />,
}));

const members: BoardMembers = {
  a: { displayName: "Alice Smith", role: "owner" },
  b: { displayName: "Bob Jones", role: "editor" },
  c: { displayName: "Carol King", role: "editor" },
  d: { displayName: "Dan Brown", role: "viewer" },
  e: { displayName: "Eve Adams", role: "viewer" },
};

const card = (assigneeIds?: string[]): Card => ({
  id: "c1",
  title: "Card",
  listId: "l1",
  position: 1,
  status: "active",
  createdAt: new Date(),
  updatedAt: new Date(),
  assigneeIds,
});

const props = {
  boardId: "b1",
  onCardUpdated: vi.fn(),
  onCardDeleted: vi.fn(),
};

const shared = {
  ...mockBoardContextValue,
  isShared: true,
  boardMembers: members,
};

const assigneeList = () => screen.queryByRole("list", { name: /assignees/i });

describe("CardItem assignee badges", () => {
  it("shows nothing on a personal board", () => {
    renderWithProviders(<CardItem card={card(["a"])} {...props} />, {
      boardContextValue: { ...mockBoardContextValue, boardMembers: members },
    });
    expect(assigneeList()).toBeNull();
  });

  it("shows initials badges on a shared board with zero comments", () => {
    renderWithProviders(<CardItem card={card(["a", "b"])} {...props} />, {
      boardContextValue: shared,
    });
    const list = assigneeList();
    expect(list).not.toBeNull();
    expect(screen.getByTitle("Alice Smith")).toHaveTextContent("AS");
    expect(screen.getByTitle("Bob Jones")).toHaveTextContent("BJ");
  });

  it("caps at 3 badges plus +N overflow", () => {
    renderWithProviders(
      <CardItem card={card(["a", "b", "c", "d", "e"])} {...props} />,
      { boardContextValue: shared },
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(4);
    expect(screen.getByTitle("Dan Brown, Eve Adams")).toHaveTextContent("+2");
  });

  it("shows former members as ?", () => {
    renderWithProviders(<CardItem card={card(["gone"])} {...props} />, {
      boardContextValue: shared,
    });
    expect(screen.getByTitle("Former member")).toHaveTextContent("?");
  });

  it("shows nothing when unassigned", () => {
    renderWithProviders(<CardItem card={card()} {...props} />, {
      boardContextValue: shared,
    });
    expect(assigneeList()).toBeNull();
    renderWithProviders(<CardItem card={card([])} {...props} />, {
      boardContextValue: shared,
    });
    expect(assigneeList()).toBeNull();
  });
});
