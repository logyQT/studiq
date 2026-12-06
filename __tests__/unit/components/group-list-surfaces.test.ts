import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The groups list switched its two surfaces at `md` and moved the desktop table
// inside a JS branch, which re-indented 74 unchanged lines. It now keeps both
// surfaces in the DOM and lets CSS pick one at `lg` (the operator's breakpoint
// for the list and the add-members picker). This suite has no component harness,
// so the switch is pinned at the source level, the same contract style
// `org-scoped-list-load.test.ts` uses.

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
});
