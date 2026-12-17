import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { ActivityLog } from "../activity-log";
import { DocumentHistoryViewer } from "../document-history-viewer";
import {
  activityService,
  userService,
  getHistoryForDocument,
} from "@/lib/firebase-service";

vi.mock("@/lib/firebase-service", () => ({
  activityService: { getBoardActivities: vi.fn() },
  userService: { getUserById: vi.fn() },
  getHistoryForDocument: vi.fn(),
}));

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe("loading state is exposed to assistive tech", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(userService.getUserById).mockResolvedValue({
      displayName: "Ann",
      email: "ann@example.com",
    } as any);
  });

  it("ActivityLog: aria-busy + polite status while loading, cleared after", async () => {
    const d = deferred<any[]>();
    vi.mocked(activityService.getBoardActivities).mockReturnValue(d.promise);

    const { container } = render(<ActivityLog boardId="b1" cardId="c1" />);
    const root = container.firstElementChild as HTMLElement;

    expect(root).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("status")).toHaveTextContent("Loading activity...");

    d.resolve([
      {
        id: "a1",
        boardId: "b1",
        userId: "u1",
        action: "CREATE_CARD",
        details: { cardId: "c1", title: "My card" },
        createdAt: new Date(),
      },
    ]);

    expect(await screen.findByText(/created card "My card"/)).toBeVisible();
    expect(root).toHaveAttribute("aria-busy", "false");
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("DocumentHistoryViewer: aria-busy + polite status while loading, cleared after", async () => {
    const d = deferred<any[]>();
    vi.mocked(getHistoryForDocument).mockReturnValue(d.promise);

    const { container } = render(
      <DocumentHistoryViewer collectionName="cards_current" documentId="c1" />,
    );
    const root = container.firstElementChild as HTMLElement;

    expect(root).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("status")).toHaveTextContent("Loading history...");

    d.resolve([
      {
        id: "h1",
        changeType: "create",
        createdBy: "u1",
        createdAt: { toDate: () => new Date() },
        snapshot: {},
      },
    ]);

    await waitFor(() =>
      expect(screen.getByText("Document History")).toBeInTheDocument(),
    );
    expect(screen.getByText("create")).toBeInTheDocument();
    expect(root).toHaveAttribute("aria-busy", "false");
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });
});
