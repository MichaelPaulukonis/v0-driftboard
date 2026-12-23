# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Card creator and assignees on shared boards. The card detail view shows who created the card and an Assignees picker for choosing one or more board members; assignees show as initials badges on the card (up to 3, then "+N"). Owners and editors can assign; viewers see assignees but can't change them. Being assigned doesn't change who can edit a card or the card's status. People who have left the board show as "Former member". MCP read tools (`get_board`, `get_card`, `search_cards`) include `createdBy` and `assignees`.
- Lists and cards on a board now sync live across browser tabs, shared-board collaborators, and MCP writes without a reload. Board title, description, and your role still update on reload only.
- MCP write tools (opt-in with `DRIFTBOARD_MCP_WRITE=1`): create, update, move, change status of, soft-delete, and comment on cards from Claude. MCP writes are marked `source: "mcp"` in card history and the activity log.
- Invite links for shared boards: the board owner creates single-use, 7-day links for Editor or Viewer access from the Share dialog (with copy and revoke). The invitee opens `/invite/{token}`, signs in or signs up, and joins. If you already have access, the page says so up front and that the link was not used and is still valid.
- Admin dashboard fallback app for monitoring KPI metrics (users, boards, lists, cards, comments)
- `/api/kpi` endpoint returning real-time aggregated counts from Firestore
- Minimal dashboard UI with manual refresh button
- Express.js + TypeScript scaffold for standalone admin reporting
- Add standalone script for JSON data backup and user listing.
- Double-click shortcut to edit list titles for faster renaming.
- Skeleton placeholders for cards and comments to create a smoother loading experience in modals.
- Feature to view "Done", "Archived", and "Deleted" cards via a new kebab menu in the board header.
- Functionality to restore cards from non-active states back to the board.
- Card-level actions to mark cards as "Done" or "Archived".
- UI toast notifications for feedback on card status changes.
- Firestore index for querying cards by status.
- Comprehensive testing documentation (`docs/reference/testing.md`) with lessons learned and best practices
- Full test suite coverage with 43 tests passing across 7 test files
- Enhanced Firebase mocking with proper `writeBatch` and `runTransaction` support
- Authentication context mocking for component integration tests
- Intelligent word-breaking rules in global CSS (URLs break anywhere, regular text breaks normally).

### Changed

- Card activity and history are hidden by default in the card detail dialog. Open them from the card's kebab menu ("Show activity"); close them from the menu or the panel's X. The choice is remembered across cards and reloads. The history list no longer has its own scrollbar.
- Dragging a card now records the move in the card's history and the board activity log, and keeps card positions contiguous in both lists.
- New cards created without a position, and cards restored from Done/Archived/Deleted, go to the bottom of their list.
- Reclaimed internal card whitespace in `CardItem` and `BoardCard` by implementing absolute hover overlays for control elements (drag grip and kebab menu) with theme-aware gradients.
- Enhanced Vitest configuration to exclude the Playwright `tests/` directory, preventing test runner conflicts.
- Modals are now anchored to the top of the viewport to provide a more stable position and prevent vertical layout shifts.
- Improved UI consistency by implementing `Ctrl/Cmd + Enter` for submission and `Escape` for cancellation across all major data entry fields, including comments and dialog forms.
- Finalized the hybrid Firestore data model by implementing and deploying comprehensive security rules. This change enforces data integrity, ownership, and valid status transitions across all collections.
- The "Delete" action now functions as a soft-delete, moving cards to a "Deleted" view instead of permanent removal.
- The delete confirmation dialog text has been updated to reflect the new soft-delete behavior.
- Updated TypeScript interfaces to use `status` field instead of `isDeleted` boolean
- Improved Firebase service layer with proper hybrid data model support
- Enhanced test configuration with better mock patterns using `vi.importOriginal()`
- Reorganized documentation structure with dedicated `docs/reference/` folder
- Updated plan statuses to reflect current implementation progress

### Fixed

- Board export and MCP board reads no longer fail on boards with more than 30 lists.
- The board page no longer goes stale when the same board is changed in another tab.
- New and restored cards no longer collide with an existing card's position after a card was completed or deleted.
- Card detail dialog header (title, actions menu, close button) now stays pinned while the description and comments scroll, and the close button no longer overlaps the actions menu.
- A horizontal layout "blink" in modals caused by the appearance of a vertical scrollbar.
- Fixed a critical data integrity bug where deleting a list would orphan its cards or incorrectly change their status. Implemented a robust cascading soft-delete and smart restoration process.
- Bug where the UI did not automatically update to remove a card from a list after its status was changed to 'done', 'archived', or 'deleted'.
- Corrected multiple build errors related to missing component imports (`Toaster`, `DropdownMenu`) and incorrect JSX syntax, including a fix for `BoardCard` layout.
- Firebase mock configuration issues that were causing test failures
- Type inconsistencies between Comment interface and service implementations
- Authentication mocking in board card integration tests
- Document ID generation behavior in Firebase mocks
- Inviting a user to a board no longer creates a stray duplicate membership document with a random ID.

### Security

- Firestore rules: a card's `createdBy` can no longer be changed or removed after creation, so "Created by" can't be forged; `assigneeIds` must be a list.
- Firestore rules: board membership documents can no longer be forged (document ID must match `boardId_userId`) or re-pointed at another board; this closed a privilege-escalation path where the owner of one board could become an editor of another.
- Firestore rules: reads of memberships, boards, cards and comments are restricted to the board owner and its members (previously any signed-in user could read them).
- Firestore rules: viewers can no longer create lists, cards or comments; cards can only be moved between lists on the same board; comments cannot be re-pointed at another card.
- Firestore rules: the `users` collection (including email) is readable and writable only by its owner; other users' emails can no longer be read, listed or searched. Teammates' display names come from a new name-only `profiles/{uid}` collection (get-by-uid only, no listing; defaults to the part of the email before the `@`). **Behavior change:** invite-by-email is removed in favor of invite links; other users show by name, never by email.

### Completed Features

- ✅ Done, Archived, & Deleted Views
- ✅ User Comments System (moved to `docs/plans/completed/01.user-comments.md`)
- ✅ URL Linking Feature (moved to `docs/plans/completed/04.url-linking-feature.md`)

### Documentation

- Reorganized all reference documentation under `docs/reference/`
- Updated testing strategy plan with completion status
- Enhanced Copilot instructions with testing requirements
- Added comprehensive testing strategy documentation with real-world insights

### Technical Improvements

- Test coverage for Firebase service layer exceeds 95%
- All integration tests now properly handle authentication context
- Robust mock setup for complex Firebase operations (batch writes, transactions)
- Type-safe testing patterns established across the codebase

---

_This changelog tracks major changes, bug fixes, and feature completions in the Driftboard project._
