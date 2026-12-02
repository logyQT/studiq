import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * #1690 — a `Button` rendered as its own element inside a `Link` is a `<button>`
 * in an `<a>`: not conforming HTML, and two Tab stops for one action. `asChild`
 * makes the anchor the one interactive element (see `BackLink`, #1683).
 *
 * This is a source check, not a render test: every migrated control sits inside a
 * client page that reads React Query hooks, and the unit environment has no DOM.
 * The QA corpus drives the served screens. Reverting one site to `<Link><Button>`,
 * or dropping `asChild` from a migrated control, turns this red.
 *
 * `controls` counts every asChild Button around a Link in the screen, not only the
 * ones this issue moved: the quiz detail already had its Edit control in that shape.
 */
const SCREENS = [
  { file: 'apps/web/src/app/(frontend)/app/assignments/[id]/page.tsx', controls: 2 },
  { file: 'apps/web/src/app/(frontend)/edu/assignments/[id]/detail-client.tsx', controls: 6 },
  { file: 'apps/web/src/app/(frontend)/edu/assignments/assignments-client.tsx', controls: 2 },
  { file: 'apps/web/src/app/(frontend)/edu/quizzes/[id]/detail-client.tsx', controls: 2 },
  { file: 'apps/web/src/app/(frontend)/edu/quizzes/quizzes-client.tsx', controls: 1 },
  { file: 'apps/web/src/app/(frontend)/manage/page.tsx', controls: 2 },
] as const;

function read(relativePath: string): string {
  return readFileSync(path.join(process.cwd(), relativePath), 'utf8');
}

describe('link-buttons render one anchor (#1690)', () => {
  for (const screen of SCREENS) {
    it(`${screen.file}: no button inside an anchor, ${screen.controls} anchored controls`, () => {
      const source = read(screen.file);

      expect(
        source.match(/<Link\b[^>]*>\s*<Button\b/gs) ?? [],
        'no Link wrapping a Button',
      ).toHaveLength(0);

      // `asChild` plus a `Link` child with its `href` is what makes the anchor the control.
      expect(
        source.match(/<Button\b[^>]*\basChild\b[^>]*>\s*<Link\b[^>]*\bhref=/gs) ?? [],
        'every migrated control is an asChild Button around its Link',
      ).toHaveLength(screen.controls);
    });
  }

  it('keeps both manage quick actions on their destinations', () => {
    const manage = read('apps/web/src/app/(frontend)/manage/page.tsx');

    expect(manage).toMatch(/<Button[^>]*\basChild[^>]*>\s*<Link href="\/manage\/invites">/);
    expect(manage).toMatch(/<Button[^>]*\basChild[^>]*>\s*<Link href="\/manage\/members">/);
  });
});
