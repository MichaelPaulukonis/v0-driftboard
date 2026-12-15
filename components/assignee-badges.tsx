"use client";

import type { BoardMembers } from "@/lib/types";
import { resolveMember } from "@/lib/members";
import { cn } from "@/lib/utils";

interface AssigneeBadgesProps {
  assigneeIds: string[];
  boardMembers?: BoardMembers;
  max?: number;
  className?: string;
}

const badgeClass =
  "flex h-6 w-6 items-center justify-center rounded-full border-2 border-background bg-muted text-[10px] font-medium text-muted-foreground";

export function AssigneeBadges({
  assigneeIds,
  boardMembers,
  max = 3,
  className,
}: AssigneeBadgesProps) {
  if (assigneeIds.length === 0) return null;

  const resolved = assigneeIds.map((id) => resolveMember(id, boardMembers));
  const shown = resolved.slice(0, max);
  const hidden = resolved.slice(max);

  return (
    <ul aria-label="Assignees" className={cn("flex -space-x-1.5", className)}>
      {shown.map((m) => (
        <li key={m.id} title={m.displayName} className={badgeClass}>
          <span aria-hidden="true">{m.initials}</span>
          <span className="sr-only">{m.displayName}</span>
        </li>
      ))}
      {hidden.length > 0 && (
        <li
          title={hidden.map((m) => m.displayName).join(", ")}
          className={badgeClass}
        >
          <span aria-hidden="true">+{hidden.length}</span>
          <span className="sr-only">
            and {hidden.length} more:{" "}
            {hidden.map((m) => m.displayName).join(", ")}
          </span>
        </li>
      )}
    </ul>
  );
}
