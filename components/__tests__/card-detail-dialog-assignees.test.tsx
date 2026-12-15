import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CardDetailDialog } from "../card-detail-dialog";
import { AuthProvider } from "@/contexts/auth-context";
import {
  MockBoardProvider,
  mockBoardContextValue,
} from "@/lib/__tests__/test-utils";
import type { BoardContextValue, BoardMembers, Card } from "@/lib/types";
import { onAuthStateChanged } from "firebase/auth";
import { cardService } from "@/lib/firebase-service";

vi.mock("../activity-log", () => ({ ActivityLog: () => <div /> }));
vi.mock("../comments-section", () => ({ CommentsSection: () => <div /> }));

const mockToast = vi.fn();
vi.mock("../ui/use-toast", () => ({ useToast: () => ({ toast: mockToast }) }));

vi.mock("@/lib/firebase-service", () => ({
  cardService: { updateCard: vi.fn().mockResolvedValue(undefined) },
}));

const members: BoardMembers = {
  alice: { displayName: "Alice Smith", role: "owner" },
  bob: { displayName: "Bob Jones", role: "editor" },
  carol: { displayName: "Carol King", role: "viewer" },
  dan: { displayName: "Dan Brown", role: "editor" },
};

const baseCard: Card = {
  id: "card1",
  title: "Test Card",
  position: 1,
  listId: "list1",
  status: "active",
  createdAt: new Date(),
  updatedAt: new Date(),
  createdBy: "alice",
  assigneeIds: ["bob"],
};

const shared: BoardContextValue = {
  ...mockBoardContextValue,
  can: () => true,
  isShared: true,
  boardMembers: members,
};

const renderDialog = (card: Card = baseCard, ctx: BoardContextValue = shared) =>
  render(
    <AuthProvider>
      <MockBoardProvider value={ctx}>
        <CardDetailDialog
          card={card}
          boardId="board1"
          open={true}
          onOpenChange={vi.fn()}
          onCardUpdated={vi.fn()}
        />
      </MockBoardProvider>
    </AuthProvider>,
  );

describe("CardDetailDialog attribution", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (onAuthStateChanged as any).setMockUser({ uid: "alice", email: "a@x.com" });
  });

  it("shows creator and assignees on a shared board", () => {
    renderDialog();
    expect(screen.getByText(/created by/i)).toHaveTextContent(
      "Created by Alice Smith",
    );
    expect(
      screen.getByRole("button", { name: /assignees/i }),
    ).toHaveTextContent("Bob Jones");
  });

  it("the picker button holds no list markup", () => {
    renderDialog();
    const button = screen.getByRole("button", { name: /assignees/i });
    expect(button.querySelector("ul, li")).toBeNull();
  });

  it("shows Unassigned when nobody is assigned", () => {
    renderDialog({ ...baseCard, assigneeIds: [] });
    expect(
      screen.getByRole("button", { name: /assignees/i }),
    ).toHaveTextContent("Unassigned");
  });

  it("hides attribution on a personal board", () => {
    renderDialog(baseCard, { ...shared, isShared: false });
    expect(screen.queryByText(/created by/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /assignees/i })).toBeNull();
  });

  it("omits Created by for a legacy card without createdBy", () => {
    renderDialog({ ...baseCard, createdBy: undefined });
    expect(screen.queryByText(/created by/i)).toBeNull();
  });

  it("labels departed users as Former member", () => {
    renderDialog({ ...baseCard, createdBy: "gone", assigneeIds: ["gone2"] });
    expect(screen.getByText(/created by/i)).toHaveTextContent(
      "Created by Former member",
    );
    expect(
      screen.getByRole("button", { name: /assignees/i }),
    ).toHaveTextContent("Former member");
  });

  it("disables the assignee picker for viewers", () => {
    renderDialog(baseCard, {
      ...shared,
      userRole: "viewer",
      can: (a) => a !== "updateCard" && a !== "deleteCard",
    });
    expect(screen.getByRole("button", { name: /assignees/i })).toBeDisabled();
  });

  it("toggling a member saves the full new assignee list", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.click(screen.getByRole("button", { name: /assignees/i }));
    await user.click(
      await screen.findByRole("menuitemcheckbox", { name: /carol king/i }),
    );
    await waitFor(() =>
      expect(cardService.updateCard).toHaveBeenCalledWith(
        "card1",
        expect.any(String),
        {
          assigneeIds: ["bob", "carol"],
        },
      ),
    );
  });

  it("unchecking a member removes them", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.click(screen.getByRole("button", { name: /assignees/i }));
    const bob = await screen.findByRole("menuitemcheckbox", {
      name: /bob jones/i,
    });
    expect(bob).toHaveAttribute("aria-checked", "true");
    await user.click(bob);
    await waitFor(() =>
      expect(cardService.updateCard).toHaveBeenCalledWith(
        "card1",
        expect.any(String),
        {
          assigneeIds: [],
        },
      ),
    );
  });

  it("rapid toggles compose and save in order", async () => {
    const user = userEvent.setup();
    let release!: () => void;
    vi.mocked(cardService.updateCard).mockImplementationOnce(
      () => new Promise<void>((r) => (release = r)),
    );
    renderDialog();
    await user.click(screen.getByRole("button", { name: /assignees/i }));
    await user.click(
      await screen.findByRole("menuitemcheckbox", { name: /carol king/i }),
    );
    await user.click(
      screen.getByRole("menuitemcheckbox", { name: /dan brown/i }),
    );
    // Second save waits for the first.
    expect(cardService.updateCard).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("menuitemcheckbox", { name: /carol king/i }),
    ).toHaveAttribute("aria-checked", "true");
    release();
    await waitFor(() =>
      expect(cardService.updateCard).toHaveBeenCalledTimes(2),
    );
    expect(vi.mocked(cardService.updateCard).mock.calls[1][2]).toEqual({
      assigneeIds: ["bob", "carol", "dan"],
    });
  });

  it("reverts and reports when a save fails", async () => {
    const user = userEvent.setup();
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    vi.mocked(cardService.updateCard).mockRejectedValueOnce(new Error("no"));
    renderDialog();
    await user.click(screen.getByRole("button", { name: /assignees/i }));
    await user.click(
      await screen.findByRole("menuitemcheckbox", { name: /carol king/i }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("menuitemcheckbox", { name: /carol king/i }),
      ).toHaveAttribute("aria-checked", "false"),
    );
    expect(mockToast).toHaveBeenCalledWith(
      expect.objectContaining({ variant: "destructive" }),
    );
  });
});
