import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { ReparentCardDialog } from "../reparent-card-dialog";
import type { List } from "@/lib/types";

// Renders the real Radix Select (no mock) to check the ARIA the user actually gets.
describe("ReparentCardDialog accessibility", () => {
  const lists: List[] = [
    {
      id: "list-1",
      title: "To Do",
      position: 0,
      boardId: "board-1",
      status: "active",
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ];

  it("labels the list combobox and exposes its expanded state", () => {
    render(
      <ReparentCardDialog
        isOpen
        activeLists={lists}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );

    const combobox = screen.getByRole("combobox", {
      name: /destination list/i,
    });
    expect(combobox).toHaveAttribute("aria-expanded", "false");
    expect(combobox).toHaveAttribute("aria-controls");
  });
});
