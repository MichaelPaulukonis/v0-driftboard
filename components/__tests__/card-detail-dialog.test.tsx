import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CardDetailDialog } from "../card-detail-dialog";
import { AuthProvider } from "@/contexts/auth-context";
import { Toaster } from "@/components/ui/toaster";
import { mockUser as testMockUser } from "@/lib/__tests__/test-utils";
import type { Card } from "@/lib/types";
import { getAuth, onAuthStateChanged } from "firebase/auth";

// Mock ActivityLog
vi.mock("../activity-log", () => ({
  ActivityLog: () => <div data-testid="mock-activity-log">Activity Log</div>,
}));

vi.mock("../document-history-viewer", () => ({
  DocumentHistoryViewer: () => (
    <div data-testid="mock-history-viewer">History Viewer</div>
  ),
}));

// Mock the firebase service
vi.mock("@/lib/firebase-service", () => ({
  cardService: {
    updateCard: vi.fn(),
    deleteCard: vi.fn(),
  },
  commentService: {
    getCardComments: vi.fn().mockResolvedValue([]),
  },
  userService: {
    getUserById: vi.fn(),
  },
}));

const mockUser = { uid: "123", email: "test@example.com" };
const mockCard: Card = {
  id: "card1",
  title: "Test Card",
  description: "Test Description",
  position: 1,
  listId: "list1",
  status: "active",
  createdAt: new Date(),
  updatedAt: new Date(),
};

import { MockBoardProvider } from "@/lib/__tests__/test-utils";

const renderComponent = (
  card: Card = mockCard,
  onCardUpdated?: (updatedCard: Card) => void,
) => {
  return render(
    <AuthProvider>
      <MockBoardProvider>
        <CardDetailDialog
          card={card}
          boardId="board1"
          open={true}
          onOpenChange={vi.fn()}
          onCardUpdated={onCardUpdated}
        />
      </MockBoardProvider>
      <Toaster />
    </AuthProvider>,
  );
};

describe("CardDetailDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default to logged-out state
    (onAuthStateChanged as any).setMockUser(null);
    localStorage.clear();
  });

  describe("activity & history panel", () => {
    const openMenu = async (
      user: ReturnType<typeof userEvent.setup>,
      label = "Show activity",
    ) => {
      await user.click(screen.getByRole("button", { name: "Card actions" }));
      return screen.findByRole("menuitem", { name: label });
    };

    it("is hidden by default and does not mount ActivityLog", async () => {
      const user = userEvent.setup();
      renderComponent();
      expect(screen.queryByTestId("mock-activity-log")).not.toBeInTheDocument();
      expect(
        screen.queryByTestId("mock-history-viewer"),
      ).not.toBeInTheDocument();
      expect(await openMenu(user)).toBeInTheDocument();
    });

    it("menu item shows both ActivityLog and history viewer, then hides them", async () => {
      const user = userEvent.setup();
      renderComponent();
      await user.click(await openMenu(user));

      const panel = screen.getByRole("region", { name: "Card activity" });
      expect(panel).toContainElement(screen.getByTestId("mock-activity-log"));
      expect(panel).toContainElement(screen.getByTestId("mock-history-viewer"));

      await user.click(await openMenu(user, "Hide activity"));
      expect(screen.queryByTestId("mock-activity-log")).not.toBeInTheDocument();
    });

    it("moves focus into the region when shown from the menu", async () => {
      const user = userEvent.setup();
      renderComponent();
      await user.click(await openMenu(user));

      await waitFor(() =>
        expect(
          screen.getByRole("region", { name: "Card activity" }),
        ).toHaveFocus(),
      );
    });

    it("does not steal focus when restoring the panel from localStorage", () => {
      localStorage.setItem("driftboard:card-show-activity", "true");
      renderComponent();
      const panel = screen.getByRole("region", { name: "Card activity" });
      expect(panel).not.toHaveFocus();
      expect(panel).not.toContainElement(document.activeElement as HTMLElement);
    });

    it("panel close button hides it and returns focus to the actions menu", async () => {
      const user = userEvent.setup();
      renderComponent();
      await user.click(await openMenu(user));

      await user.click(screen.getByRole("button", { name: "Hide activity" }));
      expect(screen.queryByTestId("mock-activity-log")).not.toBeInTheDocument();
      expect(localStorage.getItem("driftboard:card-show-activity")).toBe(
        "false",
      );
      expect(
        screen.getByRole("button", { name: "Card actions" }),
      ).toHaveFocus();
    });

    it("persists the choice in localStorage and restores it", async () => {
      const user = userEvent.setup();
      const { unmount } = renderComponent();
      await user.click(await openMenu(user));
      expect(localStorage.getItem("driftboard:card-show-activity")).toBe(
        "true",
      );
      unmount();

      renderComponent();
      expect(screen.getByTestId("mock-activity-log")).toBeInTheDocument();
    });
  });

  it("renders card title and description", () => {
    (onAuthStateChanged as any).setMockUser(mockUser);
    renderComponent();
    expect(screen.getByText("Test Card")).toBeInTheDocument();
    expect(screen.getByText("Test Description")).toBeInTheDocument();
  });

  it("does not show edit controls for logged-out users", () => {
    renderComponent(); // User is null by default
    expect(screen.queryByText("Archive")).not.toBeInTheDocument();
    expect(screen.queryByText("Delete")).not.toBeInTheDocument();
    expect(screen.queryByText("Mark as Done")).not.toBeInTheDocument();
  });

  it("allows title editing on click", async () => {
    (onAuthStateChanged as any).setMockUser(mockUser);
    renderComponent();
    const titleElement = screen.getByText("Test Card");
    fireEvent.click(titleElement);

    const input = await screen.findByDisplayValue("Test Card");
    expect(input).toBeInTheDocument();

    fireEvent.change(input, { target: { value: "Updated Title" } });
    fireEvent.blur(input);

    const { cardService } = await import("@/lib/firebase-service");
    expect(cardService.updateCard).toHaveBeenCalledWith(
      "card1",
      testMockUser.uid,
      { title: "Updated Title" },
    );
  });

  it("notifies onCardUpdated after a successful edit when provided", async () => {
    (onAuthStateChanged as any).setMockUser(mockUser);
    const onCardUpdated = vi.fn();
    renderComponent(mockCard, onCardUpdated);
    fireEvent.click(screen.getByText("Test Card"));
    const input = await screen.findByDisplayValue("Test Card");
    fireEvent.change(input, { target: { value: "Updated Title" } });
    fireEvent.blur(input);

    await waitFor(() =>
      expect(onCardUpdated).toHaveBeenCalledWith(
        expect.objectContaining({ id: "card1", title: "Updated Title" }),
      ),
    );
  });

  it("allows description editing on click", async () => {
    (onAuthStateChanged as any).setMockUser(mockUser);
    renderComponent();
    const descriptionElement = screen.getByText("Test Description");
    fireEvent.click(descriptionElement);

    const textarea = await screen.findByDisplayValue("Test Description");
    expect(textarea).toBeInTheDocument();

    fireEvent.change(textarea, { target: { value: "Updated Description" } });
    const saveButton = screen.getByText("Save");
    fireEvent.click(saveButton);

    const { cardService } = await import("@/lib/firebase-service");
    expect(cardService.updateCard).toHaveBeenCalledWith(
      "card1",
      testMockUser.uid,
      { description: "Updated Description" },
    );
  });

  it("preserves input on failed update", async () => {
    (onAuthStateChanged as any).setMockUser(mockUser);
    const { cardService } = await import("@/lib/firebase-service");
    (cardService.updateCard as any).mockRejectedValueOnce(
      new Error("Update failed"),
    );

    renderComponent();
    const titleElement = screen.getByText("Test Card");
    fireEvent.click(titleElement);

    const input = await screen.findByDisplayValue("Test Card");
    fireEvent.change(input, { target: { value: "Failed Title Update" } });
    fireEvent.blur(input);

    expect(
      await screen.findByDisplayValue("Failed Title Update"),
    ).toBeInTheDocument();
  });

  it("keeps in-progress title typing when a snapshot re-supplies the same card", async () => {
    (onAuthStateChanged as any).setMockUser(mockUser);
    const ui = (card: Card) => (
      <AuthProvider>
        <MockBoardProvider>
          <CardDetailDialog
            card={card}
            boardId="board1"
            open={true}
            onOpenChange={vi.fn()}
          />
        </MockBoardProvider>
      </AuthProvider>
    );
    const { rerender } = render(ui(mockCard));
    fireEvent.click(screen.getByText("Test Card"));
    const input = await screen.findByDisplayValue("Test Card");
    fireEvent.change(input, { target: { value: "Typing in progress" } });

    rerender(ui({ ...mockCard, title: "Remote title", updatedAt: new Date() }));

    expect(screen.getByDisplayValue("Typing in progress")).toBeInTheDocument();
  });
});
