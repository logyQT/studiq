import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Both surfaces stay in the DOM and CSS picks one at `lg` — the operator's
// breakpoint for the list and the add-members picker. This suite has no
// component harness, so the switch is pinned at the source level, the same
// contract style `__tests__/unit/lib/org-scoped-list-gate.test.ts` uses.

const SOURCE = readFileSync('apps/web/src/components/groups/group-management-screen.tsx', 'utf8');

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

  it('renders the delete confirmation once, outside the rows', () => {
    // Both surfaces stay in the DOM, so a confirmation inside `GroupRowActions`
    // mounts once per surface; Radix then hides each copy from the other.
    const rowActions = SOURCE.slice(SOURCE.indexOf('function GroupRowActions('));
    expect(
      SOURCE.match(/open=\{deleting !== null\}/g),
      'one screen-level confirmation',
    ).toHaveLength(1);
    expect(rowActions, 'a row opens the confirmation and owns none').not.toContain(
      "t('delete_title')",
    );
  });
});
