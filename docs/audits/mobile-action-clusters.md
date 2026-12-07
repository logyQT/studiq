# Audit: mobile action clusters at 390

Date: 2026-12-07
Status: **open** — this slice replaces the page-level cluster; the rest stay with the
reasons below.
Related: #1802 (slice M), #1718 (keyboard focus), #1792 (the action-menu kit)

---

## 1. What this slice changed

The radial speed dial (`components/shared/speed-dial.tsx`) burst up to three
icon-only buttons out of a floating FAB on four surfaces: the deck, topic and
question-bank collections and the deck detail. Its actions were the same ones the
kit renders elsewhere, and its DOM order put the actions **before** the trigger,
so Tab left the dial (#1718).

The replacement separates the two jobs the dial mixed:

- **One action** is a floating button (`components/shared/mobile-create-fab.tsx`):
  56 px, bottom-right, below `sm`, one tap. The three collections use it for the
  collection's create action (New deck / New topic / New bank), and the deck
  detail uses it for Add flashcard, which opens the card drawer directly.
- **Several actions** are one trigger that opens the kit menu
  (`components/shared/action-menu/mobile-action-menu.tsx`), at the top-right of
  the count line, aligned with its title, 44 px, each item at least 44 px. Tab and
  the arrow keys reach the actions in order, Escape closes the menu, and the focus
  returns to the trigger. The deck collection keeps Import and Select there;
  topics and banks keep Select only. On the deck detail Create with Agent joins
  Import in the header menu below `sm`, under the same `ai.chat` entitlement, deck
  update permission and flashcard create permission as the toolbar button, because
  that button is out of reach there.

Both controls hide while a selection is active, so neither stacks on the bulk bar.

## 2. Clusters that stay

| #   | Surface                                                      | Control                                  | Why it stays                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --- | ------------------------------------------------------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Collection toolbar (`PageToolbar`, `max-sm:hidden`)          | Search, scope/group filter, sort         | Not an action cluster: these are filters, and this slice adds no filter surface. Below `sm` the list is short and the phone keeps the create button and the action menu.                                                                                                                                                                                                                                                             |
| 2   | Grid card rows (`CardRow`, `CardActionMenu placement="row"`) | One three-dot trigger per row, 32 px box | Already one kit trigger, not a burst (#1792). The whole row is the card's own target (open or select), so the menu is the row's secondary action and a 44 px box would take width from the title.                                                                                                                                                                                                                                    |
| 3   | Deck detail header (`ActionMenu`)                            | One kit trigger, 32 px box               | One trigger for deck-level actions; on the phone it also carries Create with Agent under the toolbar button's own gate (the `ai.chat` entitlement, the deck update permission and the flashcard create permission), so the generator is reachable for exactly the people who have it on desktop. Its geometry, and the long-title overlap beside it, belong to the mobile detail header slice (slice E), which is out of scope here. |
| 4   | Flashcard card rows inside a deck                            | One kit trigger per row                  | Same as #2.                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 5   | Bulk action bar (`BulkActionBar`)                            | Named buttons in a bottom bar            | It shows only while the user selects, and both floating controls are hidden for that time, so they never stack. Its buttons carry text, not icons alone.                                                                                                                                                                                                                                                                             |
| 6   | Mobile navigation and the user drawer                        | Nav and account panels                   | Identity and navigation, not page actions; out of scope for this slice.                                                                                                                                                                                                                                                                                                                                                              |

## 3. Clusters that did not exist

- The cram deck picker (`CramDeckCard`) has no action cluster: the row starts the
  session.
- The student assignments page hides only its loading skeleton at `max-sm`; it
  has no action cluster.
