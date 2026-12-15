import type { BoardMembers } from "./types";

export const FORMER_MEMBER = "Former member";

export interface ResolvedMember {
  id: string;
  displayName: string;
  initials: string;
  isCurrentMember: boolean;
}

/**
 * Two-letter initials from a display name, or from an email when the name is
 * missing, "Unknown", or itself an email address.
 */
export function getInitials(name: string, email?: string): string {
  if (name && name !== "Unknown" && !name.includes("@")) {
    return name
      .split(" ")
      .filter(Boolean)
      .map((n) => n[0])
      .join("")
      .toUpperCase()
      .slice(0, 2);
  }
  const target = email || name;
  return target.slice(0, 2).toUpperCase();
}

/**
 * Resolves a UID against the board's current members. UIDs not in the map
 * (departed members, or an unloaded map) show as "Former member" - never the raw UID.
 */
export function resolveMember(
  uid: string,
  boardMembers: BoardMembers | undefined,
): ResolvedMember {
  const member = boardMembers?.[uid];
  if (!member) {
    return {
      id: uid,
      displayName: FORMER_MEMBER,
      initials: "?",
      isCurrentMember: false,
    };
  }
  return {
    id: uid,
    displayName: member.displayName,
    initials: getInitials(member.displayName),
    isCurrentMember: true,
  };
}
