import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * R1-1: a document rendered from a `'use client'` module is built in the
 * browser, where `getSiteUrl()` falls back to `http://localhost:3000` — Next
 * inlines only a literal `process.env.…` read, and the browser `process` shim
 * has an empty `env`. The fleet therefore has one rule: the script component and
 * the builders are imported by server modules only. `/features` is a client page,
 * so its documents come from the segment layout beside it.
 */
const APP_SOURCE = path.join(process.cwd(), 'apps/web/src');
const SCRIPT_COMPONENT = path.join(APP_SOURCE, 'components/shared/json-ld.tsx');
const FEATURES_PAGE = path.join(APP_SOURCE, 'app/(frontend)/features/page.tsx');

const SERVER_ONLY_SPECIFIER =
  /(?:from\s*|import\s*\(?\s*|require\s*\(\s*)['"](?:@\/components\/shared\/json-ld|@\/lib\/structured-data)['"]/;

const LEADING = /^(?:\s+|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith('.ts') || entry.name.endsWith('.tsx') ? [full] : [];
  });
}

/** A comment may precede the directive; an import may not. */
function isClientModule(source: string): boolean {
  const body = source.replace(LEADING, '');
  return body.startsWith("'use client'") || body.startsWith('"use client"');
}

function importsServerOnly(file: string): boolean {
  return SERVER_ONLY_SPECIFIER.test(readFileSync(file, 'utf8'));
}

describe('structured data placement', () => {
  const clientModules = sourceFiles(APP_SOURCE).filter((file) =>
    isClientModule(readFileSync(file, 'utf8')),
  );

  it('reads the client boundary from the directive', () => {
    expect(clientModules).toContain(FEATURES_PAGE);
    expect(isClientModule(readFileSync(SCRIPT_COMPONENT, 'utf8'))).toBe(false);
  });

  it("keeps the documents out of every 'use client' module", () => {
    const offenders = clientModules
      .filter(importsServerOnly)
      .map((file) => path.relative(process.cwd(), file));

    expect(offenders).toEqual([]);
  });
});
