import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.join(process.cwd(), 'packages/server/src');

/** The client module that shows the next interval by importing the scheduler (#1336). */
const CLIENT_ENTRY = path.join(process.cwd(), 'apps/web/src/lib/rating-hints.ts');

/** A module a browser bundle cannot carry: it needs Node, the request, or a secret. */
const SERVER_ONLY = [
  /^node:/,
  /^server-only$/,
  /^next\/(headers|server|cache)$/,
  /^@supabase\/supabase-js$/,
  /^@studiq\/server\/lib\/supabase\//,
];

const IMPORT_SPECIFIER = /(?:from\s+|import[\s(]+)['"]([^'"]+)['"]/g;

function importSpecifiers(file: string): string[] {
  const source = fs.readFileSync(file, 'utf8');
  return [...source.matchAll(IMPORT_SPECIFIER)].map(([, specifier]) => specifier!);
}

/** The file a specifier names, or null for a package the guard does not follow. */
function resolveImport(fromFile: string, specifier: string): string | null {
  const base = specifier.startsWith('@studiq/server/')
    ? path.join(ROOT, specifier.slice('@studiq/server/'.length))
    : specifier.startsWith('@/')
      ? path.join(process.cwd(), 'apps/web/src', specifier.slice(2))
      : specifier.startsWith('.')
        ? path.resolve(path.dirname(fromFile), specifier)
        : null;
  if (!base) return null;
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function sourceFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(target);
    return entry.name.endsWith('.ts') ? [target] : [];
  });
}

/**
 * `@studiq/server` is a server package: a `'use client'` directive turns a
 * module into a client boundary, and a server route that imports it then calls a
 * reference the client graph cannot serialize. That shipped once as a 500 on
 * invitation accept, which the unit and integration runs could not see because
 * they import the module directly. This guard fails on the directive itself.
 */
describe('@studiq/server is not a client boundary', () => {
  it('has no `use client` directive in any source file', () => {
    const offenders = sourceFiles(ROOT).filter((file) =>
      /^\s*['"]use client['"];?\s*$/m.test(fs.readFileSync(file, 'utf8')),
    );

    expect(offenders.map((file) => path.relative(process.cwd(), file))).toEqual([]);
  });
});

/**
 * The rating hints import the scheduler on the client, so the scheduler and
 * everything it reaches ship to the browser. That is safe only while the graph
 * stays free of server-only code; a Supabase or `next/headers` import would break
 * the client bundle, and the unit run imports the module directly so it would
 * not see it.
 */
describe('the server code a client imports stays pure', () => {
  it('has no server-only module in the graph behind rating-hints', () => {
    const visited = new Set<string>();
    const pending = [CLIENT_ENTRY];
    const offenders: string[] = [];

    while (pending.length > 0) {
      const file = pending.pop()!;
      if (visited.has(file)) continue;
      visited.add(file);
      for (const specifier of importSpecifiers(file)) {
        if (SERVER_ONLY.some((pattern) => pattern.test(specifier))) {
          offenders.push(`${path.relative(process.cwd(), file)} → ${specifier}`);
        }
        const target = resolveImport(file, specifier);
        if (target) pending.push(target);
      }
    }

    // A moved entry must fail here rather than pass on an empty graph.
    expect(visited).toContain(path.join(ROOT, 'services/flashcard-spaced-repetition.service.ts'));
    expect(offenders).toEqual([]);
  });
});
