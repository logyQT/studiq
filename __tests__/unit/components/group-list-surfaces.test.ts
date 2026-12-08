import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Both surfaces stay in the DOM and CSS picks one at `lg` — the operator's
// breakpoint for the list and the add-members picker. This suite has no
// component harness, so the switch is pinned at the source level, the same
// contract style `__tests__/unit/lib/org-scoped-list-gate.test.ts` uses.

const SOURCE = readFileSync('apps/web/src/components/groups/group-management-screen.tsx', 'utf8');
const ROW_MENU = readFileSync('apps/web/src/components/groups/group-row-menu.tsx', 'utf8');

describe('groups list surfaces', () => {
  it('stacks below lg and shows the table from lg, never at md', () => {
    expect(SOURCE, 'the stacked rows are the below-lg surface').toContain(
      '<div className="lg:hidden">',
    );
    expect(SOURCE, 'the table container is the lg surface').toContain(
      'containerClassName="hidden lg:block"',
    );
    expect(SOURCE, 'the stacked rows do not switch at md').not.toMatch(/\bmd:hidden\b/);
    expect(SOURCE, 'the table does not switch at md').not.toMatch(/\bmd:block\b/);
  });

  it('renders the same row menu on both surfaces', () => {
    // One component, two call sites: the item set and the order cannot drift.
    expect(SOURCE.match(/<GroupRowMenu/g) ?? [], 'a menu on each surface').toHaveLength(2);
  });

  it('opens the edit and delete dialogs from screen state, not from a row', () => {
    // A dialog inside a row mounts once per surface, and Radix then hides each
    // copy from the other; a `DialogTrigger` cannot be a menu item either.
    expect(SOURCE.match(/open=\{editing !== null\}/g), 'one edit dialog').toHaveLength(1);
    expect(SOURCE.match(/open=\{deleting !== null\}/g), 'one delete dialog').toHaveLength(1);
    expect(ROW_MENU, 'a row owns no dialog').not.toContain('Dialog');
  });
});
