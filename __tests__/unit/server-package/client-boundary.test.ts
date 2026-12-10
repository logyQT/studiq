import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.join(process.cwd(), 'packages/server/src');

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
