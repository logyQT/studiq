import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// #1921: DESIGN.md §Palette defines no violet, indigo, cyan, purple or blue, so a product surface
// takes a token instead of a step of the default Tailwind palette.

/** Generates avatar and organisation gradients from a full hue set, on purpose. */
const EXCEPTIONS = ['apps/web/src/lib/color-utils.ts'];

const OFF_BRAND = /-(violet|indigo|cyan|purple|blue)-\d{2,3}/;

const sources = ['apps/web/src', 'packages/ui/src'].flatMap((root) =>
  readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.(tsx?|css)$/.test(file))
    .map((file) => join(root, file)),
);

describe('brand palette (#1921)', () => {
  it('paints product surfaces with no off-brand Tailwind hue', () => {
    expect(sources.length).toBeGreaterThan(100);

    const offenders = sources.filter(
      (file) => !EXCEPTIONS.includes(file) && OFF_BRAND.test(readFileSync(file, 'utf8')),
    );

    expect(offenders).toEqual([]);
  });
});
