import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The four first-run routes `/app/join`, `/setup/org`, `/setup/join` and
 * `/setup/classroom` are deleted (ADR-0016 §4.9). Every internal link and
 * navigation target now goes to `/setup`; this guard fails on any quoted
 * literal naming a removed route in app or package source. Comments are
 * stripped first, so an explanation may still name history; only source code
 * counts, and no old page file is exempt.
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

const REMOVED_ROUTE_TARGETS = [
  '/app/join',
  '/setup/org',
  '/setup/join',
  '/setup/classroom',
] as const;

const OLD_TARGET = /(['"`])\/(?:app\/join|setup\/(?:org|join|classroom))(?=[/?#`'"\s])/;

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

function oldTargetViolations(): Array<{ file: string; match: string }> {
  const violations: Array<{ file: string; match: string }> = [];
  for (const file of sourceFiles()) {
    const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const match = stripComments(source).match(OLD_TARGET);
    if (match) violations.push({ file, match: match[0] });
  }
  return violations;
}

describe('removed route targets', () => {
  it('scans every app and package source file', () => {
    const files = sourceFiles();

    expect(files).toContain('apps/web/src/components/layout/org-switcher.tsx');
    expect(files).toContain('apps/web/src/lib/breadcrumbs.ts');
    expect(files).toContain('packages/server/src/config/routes.config.ts');
  });

  it('has no quoted literal or navigation target on a removed route', () => {
    expect(oldTargetViolations()).toEqual([]);
  });

  it.each(REMOVED_ROUTE_TARGETS)(
    'catches a quoted literal or navigation target for %s',
    (route) => {
      for (const source of [
        `const target = '${route}';`,
        `const target = "${route}?intent=join";`,
        `const target = \`${route}/\`;`,
      ]) {
        expect(stripComments(source).match(OLD_TARGET)?.[0], source).toBeTruthy();
      }
    },
  );
});
