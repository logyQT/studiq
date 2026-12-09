import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * DESIGN.md §Motion: one curve, `cubic-bezier(0.2, 0, 0, 1)`, 140 ms hover/press,
 * 220 ms entrance, 320 ms hard ceiling. A spring overshoots by construction and
 * carries its own curve, so it cannot satisfy that contract: #1881 removed the
 * five that existed and this scan is the ratchet that keeps a sixth out.
 *
 * A source check, not a render test: the unit environment has no DOM, and the
 * served behaviour is covered by `__tests__/e2e/motion.spec.ts`.
 */

const ROOTS = [
  path.join(process.cwd(), 'apps/web/src'),
  path.join(process.cwd(), 'packages/ui/src'),
] as const;

/** Extensions that can carry a Framer Motion transition or a Tailwind duration. */
const EXTENSIONS = new Set(['.ts', '.tsx']);

/**
 * Overshoot is the defect. `type: 'spring'` carries no word character after the
 * closing quote, so a trailing `\b` would never match it — that is how a bare
 * `{ type: 'spring' }` once survived this scan.
 */
const SPRING = /\b(?:type:\s*['"]spring['"]|stiffness\b|damping\b)/;
const MAX_MS = 320;

interface Offence {
  file: string;
  line: number;
  text: string;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return EXTENSIONS.has(path.extname(entry.name)) ? [full] : [];
  });
}

function scan(pattern: RegExp): Offence[] {
  return ROOTS.flatMap((root) =>
    sourceFiles(root).flatMap((file) =>
      readFileSync(file, 'utf8')
        .split('\n')
        .map((text, index) => ({ text, line: index + 1 }))
        .filter(({ text }) => pattern.test(text))
        .map(({ text, line }) => ({
          file: path.relative(process.cwd(), file),
          line,
          text: text.trim(),
        })),
    ),
  );
}

/**
 * `duration-700` is 700 ms, `duration-[220ms]` is 220 ms, `duration-[0.7s]` is 700 ms.
 * A value in seconds used to slip past because only `ms` was read.
 */
function overCeiling(): Offence[] {
  const duration = /\bduration-\[([\d.]+)(ms|s)\]|\bduration-(\d+)\b/g;
  return ROOTS.flatMap((root) =>
    sourceFiles(root).flatMap((file) =>
      readFileSync(file, 'utf8')
        .split('\n')
        .flatMap((text, index) =>
          [...text.matchAll(duration)]
            .map((match) =>
              match[3] === undefined
                ? Number(match[1]) * (match[2] === 's' ? 1000 : 1)
                : Number(match[3]),
            )
            .filter((ms) => ms > MAX_MS)
            .map((ms) => ({
              file: path.relative(process.cwd(), file),
              line: index + 1,
              text: `${ms}ms: ${text.trim()}`,
            })),
        ),
    ),
  );
}

function report(offences: Offence[]): string {
  return offences.map((o) => `${o.file}:${o.line}  ${o.text}`).join('\n');
}

describe('motion policy (#1881)', () => {
  it('has no spring config in the app or the kit', () => {
    const offences = scan(SPRING);
    expect(
      offences,
      `A spring overshoots; DESIGN.md allows one curve, cubic-bezier(0.2, 0, 0, 1). ` +
        `Replace this transition with a duration and the house curve:\n${report(offences)}`,
    ).toEqual([]);
  });

  it('has no duration over the 320 ms ceiling', () => {
    const offences = overCeiling();
    expect(
      offences,
      `DESIGN.md §Motion caps every transition at 320 ms. Shorten these:\n${report(offences)}`,
    ).toEqual([]);
  });
});
