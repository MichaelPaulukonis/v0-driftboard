import { useState, useEffect, useCallback, useId, useRef } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { CommentsSection } from "./comments-section";
import type { Card } from "@/lib/types";
import { Button } from "./ui/button";
import { DocumentHistoryViewer } from "./document-history-viewer";
import { Input } from "./ui/input";
import { useAuth } from "@/contexts/auth-context";
import { useToast } from "./ui/use-toast";
import { cardService } from "@/lib/firebase-service";
import { ConfirmationDialog } from "./ui/confirmation-dialog";
import { MoreVertical, X } from "lucide-react";
import { Textarea } from "./ui/textarea";
import { ActivityLog } from "./activity-log";
import { useBoardContext } from "@/contexts/board-context";
import { resolveMember } from "@/lib/members";

const SHOW_ACTIVITY_KEY = "driftboard:card-show-activity";

interface CardDetailDialogProps {
  card: Card;
  boardId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** For callers whose cards do not come from the realtime listener. */
  onCardUpdated?: (updatedCard: Card) => void;
}

export function CardDetailDialog({
  card,
  boardId,
  open,
  onOpenChange,
  onCardUpdated,
}: CardDetailDialogProps) {
  const { user } = useAuth();
  const { toast } = useToast();
  const { can, isShared, boardMembers } = useBoardContext();
  const assigneeHeadingId = useId();
  const assigneeValueId = useId();

  const [title, setTitle] = useState(card.title);
  const [description, setDescription] = useState(card.description || "");
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [isEditingDescription, setIsEditingDescription] = useState(false);
  const [loading, setLoading] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

  const canUpdateCard = can("updateCard");
  const canDeleteCard = can("deleteCard");
  const canEdit = !!user && canUpdateCard;

  // Restore the user's last activity-panel choice. Read in an effect (not
  // during render) so SSR and the first client render agree.
  useEffect(() => {
    try {
      setShowHistory(localStorage.getItem(SHOW_ACTIVITY_KEY) === "true");
    } catch {
      // localStorage unavailable (privacy mode, etc.) - keep default hidden
    }
  }, []);

  const actionsButtonRef = useRef<HTMLButtonElement>(null);
  const activityRegionRef = useRef<HTMLDivElement>(null);
  // Set when "Show activity" is chosen from the menu, so the menu's close
  // moves focus into the new region (screen readers announce it) instead of
  // back to the trigger. Not set on the localStorage restore at mount.
  const focusActivityOnMenuClose = useRef(false);

  const toggleHistory = () => {
    const next = !showHistory;
    setShowHistory(next);
    try {
      localStorage.setItem(SHOW_ACTIVITY_KEY, String(next));
    } catch {
      // ignore - preference just won't persist
    }
  };

  useEffect(() => {
    if (open) {
      setTitle(card.title);
      setDescription(card.description || "");
      setIsEditingTitle(false);
      setIsEditingDescription(false);
    }
    // Reset only on open / card switch; live snapshots re-create `card` and must not wipe typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, card.id]);

  const handleUpdate = useCallback(
    async (field: "title" | "description", value: string) => {
      if (!canEdit) {
        toast({
          title: "Authentication Error",
          description: "You must be logged in to edit.",
        });
        return;
      }
      setLoading(true);
      try {
        const updatedFields = { [field]: value };
        await cardService.updateCard(card.id, user.uid, updatedFields);
        const updatedCard = { ...card, ...updatedFields };
        onCardUpdated?.(updatedCard);
        toast({ title: `Card ${field} updated successfully` });

        if (field === "title") setIsEditingTitle(false);
        if (field === "description") setIsEditingDescription(false);
      } catch (error) {
        console.error(`Error updating card ${field}:`, error);
        toast({
          title: `Error updating ${field}`,
          description: "Could not save changes. Please try again.",
          variant: "destructive",
        });
      } finally {
        setLoading(false);
      }
    },
    [canEdit, card, onCardUpdated, toast, user],
  );

  // Assignees: the picker stays open for multi-select, and card.assigneeIds only
  // refreshes once a save round-trips. So clicks update `assigneeIds` at once,
  // and saves run one at a time, each applying its toggle to the last saved list.
  const [assigneeIds, setAssigneeIds] = useState<string[]>(
    card.assigneeIds ?? [],
  );
  const savedAssignees = useRef<string[]>(card.assigneeIds ?? []);
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const pendingSaves = useRef(0);
  const saveFailed = useRef(false);
  const cardAssigneesKey = (card.assigneeIds ?? []).join(",");

  useEffect(() => {
    // Take updates from the realtime listener only while no saves are queued.
    if (pendingSaves.current > 0) return;
    savedAssignees.current = card.assigneeIds ?? [];
    setAssigneeIds(card.assigneeIds ?? []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card.id, cardAssigneesKey]);

  // Current members, plus any departed assignee so they can still be removed.
  const assigneeOptions = [
    ...Object.keys(boardMembers ?? {}),
    ...assigneeIds.filter((id) => !boardMembers?.[id]),
  ].map((id) => resolveMember(id, boardMembers));

  const handleToggleAssignee = useCallback(
    (memberId: string, checked: boolean) => {
      if (!canEdit) return;
      const toggle = (ids: string[]) =>
        checked
          ? [...ids.filter((id) => id !== memberId), memberId]
          : ids.filter((id) => id !== memberId);
      setAssigneeIds(toggle);
      pendingSaves.current += 1;
      saveQueue.current = saveQueue.current.then(async () => {
        const next = toggle(savedAssignees.current);
        try {
          await cardService.updateCard(card.id, user.uid, {
            assigneeIds: next,
          });
          savedAssignees.current = next;
          onCardUpdated?.({ ...card, assigneeIds: next });
        } catch (error) {
          console.error("Error updating card assignees:", error);
          saveFailed.current = true;
          toast({
            title: "Error updating assignees",
            description: "Could not save changes. Please try again.",
            variant: "destructive",
          });
        } finally {
          pendingSaves.current -= 1;
          // Once the queue drains after a failure, show what was actually saved.
          if (pendingSaves.current === 0 && saveFailed.current) {
            saveFailed.current = false;
            setAssigneeIds(savedAssignees.current);
          }
        }
      });
    },
    [canEdit, card, onCardUpdated, toast, user],
  );

  const handleToggleDone = useCallback(async () => {
    if (!canEdit) return;
    const newStatus = card.status === "done" ? "active" : "done";
    try {
      await cardService.updateCard(card.id, user.uid, { status: newStatus });
      onCardUpdated?.({ ...card, status: newStatus });
      toast({ title: `Card marked as ${newStatus}` });
    } catch (error) {
      console.error(`Error updating card status:`, error);
    }
  }, [canEdit, card, onCardUpdated, toast, user]);

  const handleArchive = useCallback(async () => {
    if (!canEdit) return;
    try {
      await cardService.updateCard(card.id, user.uid, { status: "archived" });
      onCardUpdated?.({ ...card, status: "archived" });
      onOpenChange(false);
      toast({ title: "Card archived" });
    } catch (error) {
      console.error("Error archiving card:", error);
    }
  }, [canEdit, card, onCardUpdated, onOpenChange, toast, user]);

  const handleDelete = useCallback(async () => {
    if (!canEdit) return;
    try {
      await cardService.deleteCard(card.id, user.uid);
      onCardUpdated?.({ ...card, status: "deleted" });
      onOpenChange(false);
      toast({ title: "Card deleted" });
    } catch (error) {
      console.error("Error deleting card:", error);
    }
  }, [canEdit, card, onCardUpdated, onOpenChange, toast, user]);

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-2xl max-h-[80vh] flex flex-col overflow-hidden top-4 translate-y-0">
          <DialogHeader className="shrink-0 flex-row items-center justify-between pr-8">
            <div className="flex-1 min-w-0 overflow-hidden">
              {isEditingTitle && canEdit ? (
                <Input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  onBlur={() => handleUpdate("title", title)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                      handleUpdate("title", title);
                    }
                    if (e.key === "Escape") {
                      setIsEditingTitle(false);
                      setTitle(card.title);
                    }
                  }}
                  autoFocus
                  className="font-sans text-lg h-9"
                />
              ) : (
                <DialogTitle
                  className={`font-sans text-lg break-words whitespace-normal ${canEdit ? "cursor-pointer" : ""}`}
                  onClick={() => canEdit && setIsEditingTitle(true)}
                  title={card.title}
                >
                  {card.title}
                </DialogTitle>
              )}
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="shrink-0"
                  ref={actionsButtonRef}
                  aria-label="Card actions"
                >
                  <MoreVertical className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                onCloseAutoFocus={(e) => {
                  if (!focusActivityOnMenuClose.current) return;
                  focusActivityOnMenuClose.current = false;
                  e.preventDefault();
                  activityRegionRef.current?.focus();
                }}
              >
                <DropdownMenuItem
                  onClick={() => {
                    focusActivityOnMenuClose.current = !showHistory;
                    toggleHistory();
                  }}
                >
                  {showHistory ? "Hide activity" : "Show activity"}
                </DropdownMenuItem>
                {canUpdateCard && (
                  <>
                    <DropdownMenuItem onClick={handleToggleDone}>
                      {card.status === "done"
                        ? "Mark as Active"
                        : "Mark as Done"}
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={handleArchive}>
                      Archive
                    </DropdownMenuItem>
                  </>
                )}
                {canDeleteCard && (
                  <DropdownMenuItem
                    onClick={() => setShowDeleteConfirm(true)}
                    className="text-destructive"
                  >
                    Delete
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </DialogHeader>

          <div className="flex-1 min-h-0 overflow-y-auto [scrollbar-gutter:stable] space-y-6 pt-2">
            {isShared && (
              <div className="space-y-2">
                {card.createdBy && (
                  <p className="text-xs text-muted-foreground">
                    Created by{" "}
                    {resolveMember(card.createdBy, boardMembers).displayName}
                  </p>
                )}
                <div className="flex items-center gap-3">
                  <h3 id={assigneeHeadingId} className="text-sm font-medium">
                    Assignees
                  </h3>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild disabled={!canEdit}>
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-auto min-h-8 gap-2 py-1"
                        aria-labelledby={`${assigneeHeadingId} ${assigneeValueId}`}
                      >
                        <span id={assigneeValueId} className="text-xs">
                          {assigneeIds.length > 0
                            ? assigneeIds
                                .map(
                                  (id) =>
                                    resolveMember(id, boardMembers).displayName,
                                )
                                .join(", ")
                            : "Unassigned"}
                        </span>
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start">
                      {assigneeOptions.map((m) => (
                        <DropdownMenuCheckboxItem
                          key={m.id}
                          checked={assigneeIds.includes(m.id)}
                          onSelect={(e) => e.preventDefault()}
                          onCheckedChange={(checked) =>
                            handleToggleAssignee(m.id, checked === true)
                          }
                        >
                          {m.displayName}
                        </DropdownMenuCheckboxItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>
            )}
            <div>
              <h3 className="text-sm font-medium mb-2">Description</h3>
              {isEditingDescription && canEdit ? (
                <div className="space-y-2">
                  <Textarea
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                        handleUpdate("description", description);
                      }
                      if (e.key === "Escape") {
                        e.stopPropagation();
                        setIsEditingDescription(false);
                        setDescription(card.description || "");
                      }
                    }}
                    autoFocus
                    rows={4}
                    className="text-sm text-muted-foreground font-serif"
                  />
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      onClick={() => handleUpdate("description", description)}
                      disabled={loading}
                    >
                      {loading ? "Saving..." : "Save"}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setIsEditingDescription(false);
                        setDescription(card.description || "");
                      }}
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              ) : (
                <p
                  className={`text-sm text-muted-foreground font-serif whitespace-pre-wrap min-h-[4rem] ${canEdit ? "cursor-pointer" : ""}`}
                  onClick={() => canEdit && setIsEditingDescription(true)}
                >
                  {card.description ||
                    (canEdit
                      ? "Add a more detailed description..."
                      : "No description.")}
                </p>
              )}
            </div>

            {/* Conditional render (not CSS hide) so neither view fetches while closed.
                Toggled from the kebab menu. No inner scroll: the dialog body scrolls. */}
            {showHistory && (
              <div
                ref={activityRegionRef}
                tabIndex={-1}
                aria-label="Card activity"
                role="region"
                className="relative border-t pt-6 space-y-6 focus:outline-none"
              >
                <Button
                  variant="ghost"
                  size="icon"
                  className="absolute right-0 top-5 h-7 w-7"
                  aria-label="Hide activity"
                  onClick={() => {
                    toggleHistory();
                    // The button unmounts with the panel; keep focus in the dialog.
                    actionsButtonRef.current?.focus();
                  }}
                >
                  <X className="h-4 w-4" />
                </Button>
                <ActivityLog boardId={boardId} cardId={card.id} />
                <DocumentHistoryViewer
                  collectionName="cards_current"
                  documentId={card.id}
                />
              </div>
            )}

            <div className="border-t pt-6">
              <CommentsSection cardId={card.id} />
            </div>
          </div>
        </DialogContent>
      </Dialog>
      <ConfirmationDialog
        isOpen={showDeleteConfirm}
        onClose={() => setShowDeleteConfirm(false)}
        onConfirm={handleDelete}
        title="Delete Card"
        description="Are you sure you want to permanently delete this card?"
        confirmLabel="Delete"
      />
    </>
  );
}
