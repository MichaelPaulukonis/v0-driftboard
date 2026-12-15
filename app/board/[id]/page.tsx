"use client";

import { fetchBoardDataForExport } from "@/lib/firebase-service";
import { exportBoardToJson } from "@/lib/utils";
import React, {
  useEffect,
  useState,
  useRef,
  useCallback,
  useMemo,
  Fragment,
} from "react";
import { monitorForElements } from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import {
  extractClosestEdge,
  type Edge,
} from "@atlaskit/pragmatic-drag-and-drop-hitbox/closest-edge";
import { getReorderDestinationIndex } from "@atlaskit/pragmatic-drag-and-drop-hitbox/util/get-reorder-destination-index";
import { reorder } from "@atlaskit/pragmatic-drag-and-drop/reorder";
import { combine } from "@atlaskit/pragmatic-drag-and-drop/combine";
import invariant from "tiny-invariant";
import { useParams, useRouter } from "next/navigation";
import { useAuth } from "@/contexts/auth-context";
import { boardService, listService, cardService } from "@/lib/firebase-service";
import type {
  Board,
  List,
  Card,
  ColumnMap,
  BoardContextValue,
  BoardMembers,
  BoardRole,
} from "@/lib/types";
import {
  useBoardRealtime,
  type BoardState,
  type Outcome,
} from "@/hooks/use-board-realtime";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ViewStatusDialog } from "@/components/view-status-dialog";
import { ViewDeletedListsDialog } from "@/components/view-deleted-lists-dialog";
import { ArrowLeft, MoreVertical, Plus, Share2, Users } from "lucide-react";
import { CreateListDialog } from "@/components/create-list-dialog";
import { ShareBoardDialog } from "@/components/share-board-dialog";
import { ShareIndicator } from "@/components/share-indicator";
import { ListColumn } from "@/components/list-column";
import { EmptyState } from "@/components/empty-state";
import { LoadingSpinner } from "@/components/loading-spinner";
import { BoardContext } from "@/contexts/board-context";
import { Badge } from "@/components/ui/badge";
import { canPerformAction, type PermissionAction } from "@/lib/permissions";
import { isFeatureEnabled } from "@/lib/feature-flags";

const noop = () => {};

export default function BoardPage() {
  const params = useParams();
  const router = useRouter();
  const { user } = useAuth();
  const userId = user?.uid;
  const boardId = params.id as string;

  const [board, setBoard] = useState<Board | null>(null);
  const [boardLoading, setBoardLoading] = useState(true);
  // Only subscribe once access to *this* boardId is verified; after a boardId
  // change `board` still holds the previous board until metadata reloads.
  const boardReady = board?.id === boardId;
  const {
    boardState,
    setBoardState,
    loading: realtimeLoading,
    error: realtimeError,
    setDragging,
    trackPendingMove,
    resyncFromLatest,
  } = useBoardRealtime(boardId, boardReady);

  const [sharing, setSharing] = useState<{
    isShared: boolean;
    boardMembers?: BoardMembers;
  }>({ isShared: false });

  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stableBoardState = useRef<BoardState>(boardState);

  useEffect(() => {
    stableBoardState.current = boardState;
  }, [boardState]);

  const handleExport = async () => {
    setExporting(true);
    setError(null);
    try {
      const data = await fetchBoardDataForExport(boardId as string);
      if (!data) {
        setError("Board not found or export failed.");
        setExporting(false);
        return;
      }
      exportBoardToJson(data, `driftboard-board-${boardId}.json`);
    } catch (err) {
      setError("Export failed. Please try again.");
    } finally {
      setExporting(false);
    }
  };

  useEffect(() => {
    if (!userId || !boardId) return;

    let active = true;
    const loadBoardMetadata = async () => {
      setBoardLoading(true);
      try {
        const userBoards = await boardService.getUserBoards(userId);
        if (!active) return;
        const currentBoard = userBoards.find((b) => b.id === boardId);
        if (!currentBoard) {
          router.push("/");
          return;
        }
        setBoard(currentBoard);
      } catch (error) {
        if (!active) return;
        console.error("Error loading board:", error);
        router.push("/");
      } finally {
        if (active) setBoardLoading(false);
      }
    };

    loadBoardMetadata();
    return () => {
      active = false;
    };
  }, [userId, boardId, router]);

  // Members for card attribution (creator/assignees). Fetched once per board
  // load; a member who joins mid-session shows as "Former member" until refresh.
  useEffect(() => {
    if (!boardReady || !isFeatureEnabled("ENABLE_SHARED_BOARDS")) return;
    let active = true;
    boardService
      .getBoardSharingData(boardId)
      .then(({ isShared, members }) => {
        if (!active) return;
        const boardMembers: BoardMembers = {};
        for (const m of members) {
          boardMembers[m.userId] = {
            displayName: m.displayName,
            role: m.role as BoardRole,
          };
        }
        setSharing({ isShared, boardMembers });
      })
      .catch((err) => {
        // Cards render without attribution.
        console.error("Error loading board members:", err);
      });
    return () => {
      active = false;
      setSharing({ isShared: false });
    };
  }, [boardId, boardReady]);

  useEffect(() => {
    if (realtimeError) router.push("/");
  }, [realtimeError, router]);

  // Optimistic local update, then persist. Services are called outside the
  // setState updater (StrictMode double-invokes updaters). Failures resync
  // from the latest listener data rather than restoring a captured snapshot.
  const applyOptimistic = useCallback(
    (newState: BoardState) => {
      stableBoardState.current = newState;
      setBoardState(newState);
    },
    [setBoardState],
  );

  const reorderList = useCallback(
    ({
      startIndex,
      finishIndex,
    }: {
      startIndex: number;
      finishIndex: number;
    }) => {
      const prevState = stableBoardState.current;
      const outcome: Outcome = {
        type: "list-reorder",
        listId: prevState.orderedColumnIds[startIndex],
        startIndex,
        finishIndex,
      };

      const newState: BoardState = {
        ...prevState,
        orderedColumnIds: reorder({
          list: prevState.orderedColumnIds,
          startIndex,
          finishIndex,
        }),
        lastOperation: { outcome },
      };
      applyOptimistic(newState);

      if (userId) {
        const updates = newState.orderedColumnIds.map((listId, index) => ({
          id: listId,
          position: index,
        }));
        trackPendingMove(listService.reorderLists(updates, userId)).catch(
          (err) => {
            console.error("Error reordering lists:", err);
            resyncFromLatest();
          },
        );
      }
    },
    [userId, applyOptimistic, trackPendingMove, resyncFromLatest],
  );

  const reorderCard = useCallback(
    ({
      listId,
      startIndex,
      finishIndex,
    }: {
      listId: string;
      startIndex: number;
      finishIndex: number;
    }) => {
      if (startIndex === finishIndex) return;

      const prevState = stableBoardState.current;
      const sourceList = prevState.columnMap[listId];
      const updatedItems = reorder({
        list: sourceList.items,
        startIndex,
        finishIndex,
      });

      const updatedSourceList: List & { items: Card[] } = {
        ...sourceList,
        items: updatedItems,
      };

      const updatedMap: ColumnMap = {
        ...prevState.columnMap,
        [listId]: updatedSourceList,
      };

      const outcome: Outcome = {
        type: "card-reorder",
        listId,
        startIndex,
        finishIndex,
      };

      applyOptimistic({
        ...prevState,
        columnMap: updatedMap,
        lastOperation: { outcome },
      });

      if (userId) {
        trackPendingMove(
          cardService.moveCard(
            sourceList.items[startIndex].id,
            userId,
            listId,
            finishIndex,
          ),
        ).catch((err) => {
          console.error("Error reordering card:", err);
          resyncFromLatest();
        });
      }
    },
    [userId, applyOptimistic, trackPendingMove, resyncFromLatest],
  );

  const moveCard = useCallback(
    ({
      startListId,
      finishListId,
      itemIndexInStartList,
      itemIndexInFinishList,
    }: {
      startListId: string;
      finishListId: string;
      itemIndexInStartList: number;
      itemIndexInFinishList?: number;
    }) => {
      if (startListId === finishListId) return;

      const prevState = stableBoardState.current;
      const sourceList = prevState.columnMap[startListId];
      const destinationList = prevState.columnMap[finishListId];
      const item: Card = sourceList.items[itemIndexInStartList];

      const destinationItems = Array.from(destinationList.items);
      const newIndexInDestination = itemIndexInFinishList ?? 0;
      destinationItems.splice(newIndexInDestination, 0, item);

      const updatedMap: ColumnMap = {
        ...prevState.columnMap,
        [startListId]: {
          ...sourceList,
          items: sourceList.items.filter((i) => i.id !== item.id),
        },
        [finishListId]: {
          ...destinationList,
          items: destinationItems,
        },
      };

      const outcome: Outcome = {
        type: "card-move",
        finishListId,
        itemIndexInStartList,
        itemIndexInFinishList: newIndexInDestination,
      };
      applyOptimistic({
        ...prevState,
        columnMap: updatedMap,
        lastOperation: { outcome },
      });

      if (userId) {
        trackPendingMove(
          cardService.moveCard(
            item.id,
            userId,
            finishListId,
            newIndexInDestination,
          ),
        ).catch((err) => {
          console.error("Error moving card:", err);
          resyncFromLatest();
        });
      }
    },
    [userId, applyOptimistic, trackPendingMove, resyncFromLatest],
  );

  const [instanceId] = useState(() => Symbol("instance-id"));

  useEffect(() => {
    return combine(
      monitorForElements({
        canMonitor: ({ source }) => source.data.instanceId === instanceId,
        onDragStart: () => setDragging(true),
        onDrop: (args) => {
          // finally runs after any trackPendingMove() from the drop, so a
          // deferred snapshot isn't flushed over the optimistic move.
          try {
            const { location, source } = args;
            if (!location.current.dropTargets.length) return;

            const { columnMap, orderedColumnIds } = stableBoardState.current;

            if (source.data.type === "list") {
              const startIndex = orderedColumnIds.findIndex(
                (id) => id === source.data.listId,
              );
              const target = location.current.dropTargets[0];
              const indexOfTarget = orderedColumnIds.findIndex(
                (id) => id === target.data.listId,
              );
              const closestEdgeOfTarget = extractClosestEdge(target.data);

              const finishIndex = getReorderDestinationIndex({
                startIndex,
                indexOfTarget,
                closestEdgeOfTarget,
                axis: "horizontal",
              });
              reorderList({ startIndex, finishIndex });
            }

            if (source.data.type === "card") {
              const cardId = source.data.cardId;
              invariant(typeof cardId === "string");

              const startListId = source.data.listId;
              invariant(typeof startListId === "string");

              const sourceList = columnMap[startListId];
              const itemIndex = sourceList.items.findIndex(
                (item) => item.id === cardId,
              );

              // Dropped on a column
              if (location.current.dropTargets.length === 1) {
                const [destinationListRecord] = location.current.dropTargets;
                const destinationListId = destinationListRecord.data
                  .listId as string;
                const destinationList = columnMap[destinationListId];
                invariant(destinationList);

                if (sourceList === destinationList) {
                  // Reordering in same list, dropped on the list itself
                  const destinationIndex = getReorderDestinationIndex({
                    startIndex: itemIndex,
                    indexOfTarget: sourceList.items.length - 1,
                    closestEdgeOfTarget: null,
                    axis: "vertical",
                  });
                  reorderCard({
                    listId: sourceList.id,
                    startIndex: itemIndex,
                    finishIndex: destinationIndex,
                  });
                } else {
                  // Moving to a new list, dropped on the list itself
                  moveCard({
                    itemIndexInStartList: itemIndex,
                    startListId: sourceList.id,
                    finishListId: destinationList.id,
                  });
                }
                return;
              }

              // Dropped on a card
              if (location.current.dropTargets.length === 2) {
                const [destinationCardRecord, destinationListRecord] =
                  location.current.dropTargets;
                const destinationListId = destinationListRecord.data
                  .listId as string;
                invariant(typeof destinationListId === "string");
                const destinationList = columnMap[destinationListId];

                const indexOfTarget = destinationList.items.findIndex(
                  (item) => item.id === destinationCardRecord.data.cardId,
                );
                const closestEdgeOfTarget = extractClosestEdge(
                  destinationCardRecord.data,
                );

                if (sourceList === destinationList) {
                  // Reordering in same list, dropped on a card
                  const destinationIndex = getReorderDestinationIndex({
                    startIndex: itemIndex,
                    indexOfTarget,
                    closestEdgeOfTarget,
                    axis: "vertical",
                  });
                  reorderCard({
                    listId: sourceList.id,
                    startIndex: itemIndex,
                    finishIndex: destinationIndex,
                  });
                } else {
                  // Moving to a new list, dropped on a card
                  const destinationIndex =
                    closestEdgeOfTarget === "bottom"
                      ? indexOfTarget + 1
                      : indexOfTarget;
                  moveCard({
                    itemIndexInStartList: itemIndex,
                    startListId: sourceList.id,
                    finishListId: destinationList.id,
                    itemIndexInFinishList: destinationIndex,
                  });
                }
              }
            }
          } finally {
            setDragging(false);
          }
        },
      }),
    );
  }, [instanceId, reorderList, reorderCard, moveCard, setDragging]);

  const contextValue: BoardContextValue = useMemo(() => {
    return {
      reorderCard,
      reorderList,
      moveCard,
      instanceId,
      userRole: board?.userRole,
      can: (action: PermissionAction) =>
        canPerformAction(board?.userRole, action),
      isShared: sharing.isShared,
      boardMembers: sharing.boardMembers,
    };
  }, [
    reorderCard,
    reorderList,
    moveCard,
    instanceId,
    board?.userRole,
    sharing,
  ]);

  if (boardLoading || (board && (!boardReady || realtimeLoading))) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="flex flex-col items-center gap-4">
          <LoadingSpinner size="lg" />
          <div className="text-lg text-muted-foreground font-serif">
            Loading board...
          </div>
        </div>
      </div>
    );
  }

  if (!board) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="text-lg text-muted-foreground font-serif">
          Board not found
        </div>
      </div>
    );
  }

  return (
    <Fragment>
      <BoardContext.Provider value={contextValue}>
        <div className="h-screen bg-background flex flex-col">
          <header className="border-b border-border bg-card/50 backdrop-blur-sm sticky top-0 z-50 shrink-0">
            <div className="container mx-auto px-4 py-4">
              <div className="flex items-center gap-2 md:gap-4">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => router.push("/")}
                  className="gap-2 shrink-0"
                >
                  <ArrowLeft className="h-4 w-4" />
                  <span className="hidden sm:inline">Back to Boards</span>
                  <span className="sm:hidden">Back</span>
                </Button>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-3">
                    <h1 className="text-lg md:text-2xl font-bold text-foreground font-sans truncate">
                      {board.title}
                    </h1>
                    <ShareIndicator boardId={boardId} board={board} />
                  </div>
                  {board.description && (
                    <p className="text-xs md:text-sm text-muted-foreground font-serif mt-1 truncate">
                      {board.description}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {contextValue.can("inviteUsers") && (
                    <ShareBoardDialog boardId={boardId} />
                  )}
                  <Button onClick={handleExport} disabled={exporting}>
                    {exporting ? "Exporting..." : "Export Board"}
                  </Button>
                  {contextValue.can("createList") && (
                    <CreateListDialog
                      boardId={boardId}
                      listsCount={boardState.orderedColumnIds.length}
                      onListCreated={noop}
                    />
                  )}
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon">
                        <MoreVertical className="h-4 w-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuLabel>Actions</DropdownMenuLabel>
                      <DropdownMenuSeparator />
                      <ViewStatusDialog
                        boardId={boardId}
                        status="done"
                        trigger={
                          <DropdownMenuItem
                            onSelect={(e) => e.preventDefault()}
                          >
                            View Done
                          </DropdownMenuItem>
                        }
                        onCardRestored={noop}
                      />
                      <ViewStatusDialog
                        boardId={boardId}
                        status="archived"
                        trigger={
                          <DropdownMenuItem
                            onSelect={(e) => e.preventDefault()}
                          >
                            View Archived
                          </DropdownMenuItem>
                        }
                        onCardRestored={noop}
                      />
                      <ViewStatusDialog
                        boardId={boardId}
                        status="deleted"
                        trigger={
                          <DropdownMenuItem
                            onSelect={(e) => e.preventDefault()}
                          >
                            View Deleted
                          </DropdownMenuItem>
                        }
                        onCardRestored={noop}
                      />
                      <DropdownMenuSeparator />
                      <ViewDeletedListsDialog
                        boardId={boardId}
                        trigger={
                          <DropdownMenuItem
                            onSelect={(e) => e.preventDefault()}
                          >
                            View Deleted Lists
                          </DropdownMenuItem>
                        }
                        onListRestored={noop}
                      />
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
                {error && <div className="text-red-500 mb-2">{error}</div>}
              </div>
            </div>
          </header>

          <main className="flex-grow overflow-y-hidden">
            {boardState.orderedColumnIds.length === 0 ? (
              <div className="flex items-center justify-center h-full">
                <EmptyState
                  icon={<Plus className="h-12 w-12" />}
                  title="No lists yet"
                  description="Create your first list to start organizing tasks and cards"
                  action={
                    <CreateListDialog
                      boardId={boardId}
                      listsCount={0}
                      onListCreated={noop}
                    />
                  }
                />
              </div>
            ) : (
              <div className="h-full flex gap-4 md:gap-2 overflow-x-auto p-4 md:p-6">
                {boardState.orderedColumnIds.map((listId) => (
                  <ListColumn
                    key={listId}
                    list={boardState.columnMap[listId]}
                    onListUpdated={noop}
                    onListDeleted={noop}
                    onCardUpdated={noop}
                  />
                ))}
              </div>
            )}
          </main>
        </div>
      </BoardContext.Provider>
    </Fragment>
  );
}
