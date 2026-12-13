import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * `/app/join` is replaced by `/setup?intent=join` (ADR-0016 §4.9). The old page
 * stays until slice 8, so this guard pins the one thing that must not drift:
 * no navigation target points at the old route. A plain text search would read
 * the route out of a comment, so comments are removed first and only a quoted
 * literal counts.
 */

const ROOT = process.cwd();
const SOURCE_ROOTS = [
  'apps/web/src',
  'apps/admin/src',
  'packages/server/src',
  'packages/authz/src',
  'packages/ui/src',
];
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx']);

/** The old route's own page is the one file allowed to keep the literal. */
const ALLOWED = 'apps/web/src/app/(frontend)/app/join/page.tsx';

const OLD_TARGET = /(['"`])\/app\/join(?=[/?#`'"\s])/;

function stripComments(source: string): string {
  let stripped = '';
  let index = 0;

  while (index < source.length) {
    const char = source[index];
    const next = source[index + 1];

    if (char === '/' && next === '/') {
      index += 2;
      while (index < source.length && source[index] !== '\n') index += 1;
      continue;
    }

    if (char === '/' && next === '*') {
      index += 2;
      while (index < source.length && !(source[index] === '*' && source[index + 1] === '/')) {
        if (source[index] === '\n') stripped += '\n';
        index += 1;
      }
      index += 2;
      continue;
    }

    // A quoted string is kept whole: the guard tests literals, not comments.
    if (char === "'" || char === '"' || char === '`') {
      const quote = char;
      stripped += char;
      index += 1;
      while (index < source.length) {
        const inner = source[index];
        stripped += inner;
        if (inner === '\\') {
          stripped += source[index + 1] ?? '';
          index += 2;
          continue;
        }
        index += 1;
        if (inner === quote) break;
      }
      continue;
    }

    stripped += char;
    index += 1;
  }

  return stripped;
}

function walk(directory: string): string[] {
  const files: string[] = [];

  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      files.push(...walk(target));
    } else if (SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
      files.push(target);
    }
  }

  return files;
}

function sourceFiles(): string[] {
  return SOURCE_ROOTS.flatMap((root) =>
    walk(path.join(ROOT, root)).map((file) => path.relative(ROOT, file).split(path.sep).join('/')),
  );
}

function oldTargetViolations(): string[] {
  return sourceFiles()
    .filter((file) => file !== ALLOWED)
    .filter((file) => {
      const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
      return OLD_TARGET.test(stripComments(source));
    });
}

describe('removed route targets', () => {
  it('scans every app and package source file', () => {
    const files = sourceFiles();

    expect(files).toContain(ALLOWED);
    expect(files).toContain('apps/web/src/components/layout/org-switcher.tsx');
    expect(files).toContain('apps/web/src/lib/breadcrumbs.ts');
  });

  it('has no navigation target on the removed /app/join route', () => {
    expect(oldTargetViolations()).toEqual([]);
  });
});
