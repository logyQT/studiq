import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// #1859: one owner for the org query and the scope switch. A second `useQuery`
// on `/me/orgs`, or a second switch, would be a second owner.
const ROOT = 'apps/web/src';
const sources = readdirSync(ROOT, { recursive: true, encoding: 'utf8' })
  .filter((file) => /\.tsx?$/.test(file))
  .map((file) => ({ file, code: readFileSync(join(ROOT, file), 'utf8') }));

const using = (pattern: RegExp) =>
  sources
    .filter(({ code }) => pattern.test(code))
    .map(({ file }) => file)
    .toSorted();

describe('the org state has one owner', () => {
  it('reads /me/orgs through fetchOrgs only', () => {
    expect(using(/['"`]\/api\/v1\/me\/orgs['"`]/)).toEqual(['lib/orgs.ts']);
    expect(using(/\bfetchOrgs\b/)).toEqual(['hooks/use-orgs.ts', 'lib/orgs.ts']);
  });

  it('posts the switch from the hook and its awaited form only', () => {
    expect(using(/['"`]\/api\/v1\/me\/orgs\/switch['"`]/)).toEqual([
      'hooks/use-orgs.ts',
      'lib/orgs.ts',
    ]);
    // The awaited form needs the owner's record, so only the hook can call it.
    expect(using(/import \{[^}]*\bswitchScope\b[^}]*\} from '@\/lib\/orgs'/)).toEqual([
      'hooks/use-orgs.ts',
    ]);
  });
});
