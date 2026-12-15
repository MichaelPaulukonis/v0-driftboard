import { describe, it, expect } from "vitest";
import { getInitials, resolveMember, FORMER_MEMBER } from "../members";
import type { BoardMembers } from "../types";

const members: BoardMembers = {
  alice: { displayName: "Alice Smith", role: "owner" },
  bob: { displayName: "bob@example.com", role: "editor" },
};

describe("getInitials", () => {
  it("uses first letters of up to two words", () => {
    expect(getInitials("Alice Smith")).toBe("AS");
    expect(getInitials("Mary Jane Watson")).toBe("MJ");
  });

  it("falls back to the first two characters of an email", () => {
    expect(getInitials("bob@example.com")).toBe("BO");
    expect(getInitials("Unknown", "carol@example.com")).toBe("CA");
  });

  it("ignores repeated spaces", () => {
    expect(getInitials("  Alice   Smith ")).toBe("AS");
  });
});

describe("resolveMember", () => {
  it("resolves a current member", () => {
    expect(resolveMember("alice", members)).toEqual({
      id: "alice",
      displayName: "Alice Smith",
      initials: "AS",
      isCurrentMember: true,
    });
  });

  it("resolves an email-named member", () => {
    expect(resolveMember("bob", members).initials).toBe("BO");
  });

  it("labels a uid not in the map as a former member", () => {
    expect(resolveMember("zed", members)).toEqual({
      id: "zed",
      displayName: FORMER_MEMBER,
      initials: "?",
      isCurrentMember: false,
    });
  });

  it("treats an undefined map as unknown", () => {
    expect(resolveMember("alice", undefined).isCurrentMember).toBe(false);
  });
});
