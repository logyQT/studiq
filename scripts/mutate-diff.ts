#!/usr/bin/env bun
/**
 * Mutation gate over a pull-request diff: break a sampled added line once,
 * run the unit test that reaches it, and fail when nothing notices.
 *
 * The engine is `scripts/mutate.ts`; this file only decides *what* to break and
 * *which* test judges it. It exists for the one class no other gate can see — an
 * authorization guard that the suite passes with and without (an authorship
 * filter, a permission check) — because those merge green.
 *
 * Four limits keep a row honest. Operators are token swaps or one structural
 * swap, never generated text. A row breaks the sampled occurrence alone: its
 * `find` grows with the neighbouring lines until it occurs once in the file, so
 * a repeated line cannot borrow a kill from a copy nobody sampled. The witnesses
 * are every unit test that reaches the module, run in one invocation: a
 * `SURVIVED` means all of them passed. An integration test is out because it
 * needs a database a bare runner does not have. The run is a deterministic
 * sample, not a sweep: one mutant from every changed file before any file gets a
 * second, guard-shaped lines first within a file. A module no unit test reaches
 * is `UNCOVERED`: reported, not a failure. A row the cap cut before it ran fails
 * the run: an unjudged row is a blind spot, not a pass.
 *
 * Usage:
 *   bun scripts/mutate-diff.ts --base <ref> [--head <ref=HEAD>] [--max <n=25>]
 *                              [--pr <number>] [--json] [--summary <file>]
 *                              [--timeout <seconds=60>] [--cap <seconds=720>]
 *
 * Exit: 0 = every sampled row was judged and nothing survived, 1 = a survivor,
 * an error or a row the cap never judged, 2 = usage/precondition.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { type Dirent, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { parseFlags } from './lib/flags';
import {
  type PlannedMutation,
  type Report,
  countOccurrences,
  planMutation,
  requireCleanWorktree,
  runMutation,
} from './mutate';

/** Product code this gate reads. A witness set of unit tests: `__tests__/unit`. */
export const SCANNED_PREFIXES = ['packages/server/src/', 'apps/web/src/lib/'] as const;
export const WITNESS_PREFIX = '__tests__/unit/';
export const DEFAULT_MAX = 25;
export const DEFAULT_TIMEOUT_MS = 60_000;
export const DEFAULT_CAP_MS = 12 * 60_000;

const SOURCE_ROOTS = [
  'packages/server/src',
  'packages/authz/src',
  'packages/ui/src',
  'apps/web/src',
  '__tests__',
] as const;
const SOURCE_FILE = /\.(ts|tsx)$/;
const MUTATOR = 'mutate-diff';

/** One added line, and the one break this gate applies to it. */
export interface Candidate {
  file: string;
  line: number;
  operator: string;
  /** The exact text replaced; it occurs once in the file (see `contextualFind`). */
  find: string;
  replace: string;
}

export interface AddedLine {
  file: string;
  line: number;
}

export type DiffOutcome = Report['outcome'] | 'UNCOVERED' | 'SKIPPED';

export interface Row extends Candidate {
  test: string | null;
  outcome: DiffOutcome;
  executed: number;
  detail: string;
}

/* ── operators ─────────────────────────────────────────────────────────────── */

/** Comment, import or type-only: no behaviour a test can observe. */
export function isSkippedLine(text: string): boolean {
  const line = text.trim();
  return (
    line === '' ||
    /^(\/\/|\/\*|\*|\*\/)/.test(line) ||
    /^import\b/.test(line) ||
    /^export\s+(type|interface|declare)\b/.test(line) ||
    /^(type|interface)\s+\w/.test(line) ||
    // A continuation of a multi-line import list: `} from '@studiq/x';`
    /^[}\w\s,*]*\}\s*from\s+['"]/.test(line)
  );
}

/** The first numeric literal outside a string; `x1`, `obj.1`, `0xff` and `1n` are not it. */
export function numericLiteral(line: string): { start: number; end: number; value: number } | null {
  let quote: string | null = null;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index] ?? '';
    if (quote !== null) {
      if (char === quote && line[index - 1] !== '\\') quote = null;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char;
      continue;
    }
    if (char < '0' || char > '9') continue;
    const before = line[index - 1];
    if (before !== undefined && /[\w.$]/.test(before)) continue;
    let end = index;
    while (end < line.length && /[0-9]/.test(line[end] ?? '')) end += 1;
    const after = line[end];
    if (after !== undefined && /\w/.test(after)) continue;
    const text = line.slice(index, end);
    if (text.length > 1 && text.startsWith('0')) continue;
    return { start: index, end, value: Number(text) };
  }
  return null;
}

/** The builder calls whose removal changes which rows a query reaches. */
const ROW_FILTERS = new Set([
  'eq',
  'neq',
  'in',
  'is',
  'not',
  'or',
  'filter',
  'match',
  'like',
  'ilike',
  'contains',
  'containedBy',
  'overlaps',
  'gt',
  'gte',
  'lt',
  'lte',
]);

/**
 * A one-line chained filter call, dropped from the builder chain: the shape of
 * every authorship filter and organisation scope. Offered only when the result
 * still parses — the line ends the statement, or the next line continues it.
 */
export function droppableCall(line: string, next: string | undefined): string | null {
  const trimmed = line.trim();
  const call = /^\.([A-Za-z_$][\w$]*)\([^;]*\)\s*;?$/.exec(trimmed);
  if (call === null || !ROW_FILTERS.has(call[1] ?? '')) return null;
  let depth = 0;
  for (const char of trimmed) {
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    if (depth < 0) return null;
  }
  const continues = next !== undefined && next.trimStart().startsWith('.');
  if (depth !== 0 || (!trimmed.endsWith(';') && !continues)) return null;
  return line.slice(0, line.length - line.trimStart().length);
}

interface Swap {
  operator: string;
  replace: string;
}

/** Replace the first `token`; `null` when the line has none. */
const swap = (text: string, token: string, replacement: string): string | null =>
  text.includes(token) ? text.replace(token, replacement) : null;

/**
 * A one-line negated guard that returns or throws, with its condition replaced
 * by `false` so the guard never fires: `if (!(await can(ctx, P.X))) return …;`.
 * It is the shape a permission gate takes when #1719 adds it, and no token swap
 * can reach the condition. A block form is left alone — its own `return …;`
 * stands on a line the `return-to-null` operator already breaks.
 */
export function negatedGuard(line: string): string | null {
  const head = /^\s*(?:\}\s*)?(?:else\s+)?if\s*\(/.exec(line);
  if (head === null) return null;
  const open = head[0].length - 1;
  if (
    !line
      .slice(open + 1)
      .trimStart()
      .startsWith('!')
  )
    return null;
  let depth = 0;
  for (let index = open; index < line.length; index += 1) {
    if (line[index] === '(') depth += 1;
    else if (line[index] === ')') {
      depth -= 1;
      if (depth === 0) {
        const rest = line.slice(index + 1).trimStart();
        if (!/^(return|throw)\b/.test(rest)) return null;
        return `${line.slice(0, open + 1)}false${line.slice(index)}`;
      }
    }
  }
  return null;
}

/**
 * The one break this line offers, in table order, so a line yields one mutant
 * and the sample key `(file, line)` stays unique.
 */
export function operatorFor(line: string, next: string | undefined): Swap | null {
  const literal = numericLiteral(line);
  const swaps: Array<[string, string | null]> = [
    ['and-to-or', swap(line, '&&', '||')],
    ['or-to-and', swap(line, '||', '&&')],
    ['gte-to-gt', swap(line, '>=', '>')],
    ['lte-to-lt', swap(line, '<=', '<')],
    ['eq-to-neq', swap(line, '===', '!==')],
    ['neq-to-eq', swap(line, '!==', '===')],
    ['nullish-to-or', swap(line, '??', '||')],
    [
      'plus-to-minus',
      /\+=\s*\d/.test(line)
        ? line.replace(/\+=\s*(?=\d)/, '-= ')
        : /(?<=[\d)])\s*\+\s*(?=[\d(])/.test(line)
          ? line.replace(/(?<=[\d)])\s*\+\s*(?=[\d(])/, ' - ')
          : null,
    ],
    [
      'int-plus-one',
      literal === null
        ? null
        : line.slice(0, literal.start) + String(literal.value + 1) + line.slice(literal.end),
    ],
    [
      'return-to-null',
      /^(\s*)return\s+.+;\s*$/.exec(line) ? `${/^(\s*)/.exec(line)?.[1] ?? ''}return null;` : null,
    ],
    ['true-to-false', swap(line, 'true', 'false')],
    ['false-to-true', swap(line, 'false', 'true')],
    ['drop-chain-call', droppableCall(line, next)],
    // Last: a line that also carries a token keeps its token swap, so the rows
    // a reviewer already read do not change operator under them.
    ['negated-guard-false', negatedGuard(line)],
  ];
  for (const [operator, replace] of swaps) {
    if (replace !== null && replace !== line) return { operator, replace };
  }
  return null;
}

/* ── import graph ──────────────────────────────────────────────────────────── */

/**
 * A specifier as an extensionless repo-relative base, through the aliases
 * `tsconfig.json` and `vitest.config.ts` declare. `null` for a package.
 */
export function specifierBase(from: string, specifier: string): string | null {
  for (const [prefix, target] of [
    ['@studiq/server/', 'packages/server/src/'],
    ['@studiq/authz/', 'packages/authz/src/'],
    ['@studiq/ui/', 'packages/ui/src/'],
    ['@admin/', 'apps/admin/src/'],
    ['@/', 'apps/web/src/'],
    ['#test/', '__tests__/'],
    ['#root/', ''],
  ] as const) {
    if (specifier === prefix.slice(0, -1)) return target.replace(/\/$/, '');
    if (specifier.startsWith(prefix)) return `${target}${specifier.slice(prefix.length)}`;
  }
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    return join(dirname(from), specifier).split(sep).join('/');
  }
  return null;
}

function modulePath(root: string, from: string, specifier: string): string | null {
  const base = specifierBase(from, specifier);
  if (base === null) return null;
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
  ]) {
    if (!candidate.startsWith('..') && existsSync(join(root, candidate))) return candidate;
  }
  return null;
}

const SPECIFIER = /(?:from|import|require)\s*\(?\s*['"]([^'"]+)['"]/g;

/** The specifiers one file names, in source order. */
export function specifiersOf(source: string): string[] {
  return [...source.matchAll(SPECIFIER)].flatMap((match) =>
    match[1] === undefined ? [] : [match[1]],
  );
}

export interface ImportGraph {
  /** Module → the files that import it. */
  importers: Map<string, Set<string>>;
}

/** Every source file under the scanned roots, as repo-relative paths. */
export function sourceFiles(root: string): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(join(root, dir), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const child = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(child);
      else if (SOURCE_FILE.test(entry.name)) files.push(child);
    }
  };
  for (const start of SOURCE_ROOTS) walk(start);
  return files.sort();
}

/** Who imports whom. One pass over the tree; `null` skips a package. */
export function buildImportGraph(root: string, files = sourceFiles(root)): ImportGraph {
  const importers = new Map<string, Set<string>>();
  for (const file of files) {
    let source: string;
    try {
      source = readFileSync(join(root, file), 'utf8');
    } catch {
      continue;
    }
    for (const specifier of specifiersOf(source)) {
      const target = modulePath(root, file, specifier);
      if (target === null || target === file) continue;
      const holders = importers.get(target) ?? new Set<string>();
      holders.add(file);
      importers.set(target, holders);
    }
  }
  return { importers };
}

/** Every file that reaches `module`, transitively; the module itself excluded. */
function reachable(module: string, graph: ImportGraph): string[] {
  const seen = new Set<string>();
  const queue = [module];
  while (queue.length > 0) {
    for (const importer of graph.importers.get(queue.pop() as string) ?? []) {
      if (seen.has(importer)) continue;
      seen.add(importer);
      queue.push(importer);
    }
  }
  return [...seen].sort();
}

/**
 * Every unit test that reaches `module`, in path order so one tree always picks
 * the same witnesses. An integration test is named, never used: see the header.
 */
export interface Witnesses {
  tests: string[];
  reason: string;
}

/** A test file this gate may run: `.test`/`.spec`, `.ts`/`.tsx`. */
const UNIT_SUFFIX = /\.(test|spec)\.tsx?$/;

export function coveringTests(module: string, graph: ImportGraph): Witnesses {
  const reached = reachable(module, graph);
  const unit = reached.filter((file) => file.startsWith(WITNESS_PREFIX) && UNIT_SUFFIX.test(file));
  if (unit.length > 0) return { tests: unit, reason: '' };
  const integration = reached.find((file) => file.startsWith('__tests__/integration/'));
  if (integration !== undefined) {
    return {
      tests: [],
      reason: `only an integration test reaches it (${integration}); v1 runs unit tests`,
    };
  }
  const test = reached.find((file) => UNIT_SUFFIX.test(file));
  return test === undefined
    ? { tests: [], reason: 'no test imports this module' }
    : { tests: [], reason: `only ${test} reaches it; v1 runs unit tests` };
}

/* ── diff ──────────────────────────────────────────────────────────────────── */

/** The lines a unified diff added, with their number in the new file. */
export function parseAddedLines(diff: string): AddedLine[] {
  const lines: AddedLine[] = [];
  let file: string | null = null;
  let next = 0;
  for (const raw of diff.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.startsWith('diff --git ')) file = null;
    else if (line.startsWith('+++ ')) file = line.startsWith('+++ b/') ? line.slice(6) : null;
    else if (line.startsWith('--- ')) continue;
    else if (/^@@ /.test(line)) next = Number(/\+(\d+)/.exec(line)?.[1] ?? 0);
    else if (line.startsWith('+')) {
      if (file !== null) lines.push({ file, line: next });
      next += 1;
    } else if (line.startsWith(' ')) next += 1;
  }
  return lines;
}

/** The product surfaces this gate reads. */
export function isScanned(file: string): boolean {
  return (
    SCANNED_PREFIXES.some((prefix) => file.startsWith(prefix)) &&
    !file.includes('__tests__/') &&
    !/\.(test|spec)\.[cm]?[jt]sx?$/.test(file) &&
    SOURCE_FILE.test(file)
  );
}

/**
 * The exact text a mutant replaces: the sampled line alone when that text is
 * unique, otherwise the smallest block of neighbouring lines that is. A
 * repeated line can therefore not stand for a copy nobody sampled, which is the
 * difference between "the tests pin this line" and "a test pinned its twin".
 */
export function contextualFind(
  lines: readonly string[],
  index: number,
  mutated: string,
): { find: string; replace: string } {
  const whole = lines.join('\n');
  let span = 0;
  const block = (): string[] => {
    const start = Math.max(0, index - span);
    return lines.slice(start, Math.min(lines.length - 1, index + span) + 1);
  };
  // The whole file is one block that occurs once, so the loop always ends.
  while (countOccurrences(whole, block().join('\n')) !== 1) span += 1;
  const text = block();
  const replaced = [...text];
  replaced[index - Math.max(0, index - span)] = mutated;
  return { find: text.join('\n'), replace: replaced.join('\n') };
}

/**
 * One candidate per added line, from the operators. The text comes from the
 * file, so a hunk that only moves a line is not mistaken for the added line.
 */
export function candidates(diff: string, linesOf: (file: string) => string[] | null): Candidate[] {
  const cache = new Map<string, string[] | null>();
  const out: Candidate[] = [];
  for (const added of parseAddedLines(diff)) {
    if (!isScanned(added.file)) continue;
    if (!cache.has(added.file)) cache.set(added.file, linesOf(added.file));
    const lines = cache.get(added.file) ?? null;
    const text = lines?.[added.line - 1];
    if (lines === null || text === undefined) continue;
    const swap = isSkippedLine(text) ? null : operatorFor(text, lines[added.line]);
    if (swap === null) continue;
    const block = contextualFind(lines, added.line - 1, swap.replace);
    out.push({ file: added.file, line: added.line, operator: swap.operator, ...block });
  }
  return out;
}

/* ── sample ────────────────────────────────────────────────────────────────── */

/**
 * A candidate's place in the sample, keyed by the PR and the line's home rather
 * than its diff position: a rebase must not reshuffle the mutants a reviewer
 * already read.
 */
export function sampleKey(pr: number, candidate: Candidate): string {
  return createHash('sha256').update(`${pr}|${candidate.file}|${candidate.line}`).digest('hex');
}

/** A file's place in the sample: the PR and the file, never the diff order. */
export function fileKey(pr: number, file: string): string {
  return createHash('sha256').update(`${pr}|${file}`).digest('hex');
}

const GUARD_CONTEXT = /if \(|&&|\|\||\?|\.eq\(|\.in\(|\.lt\(|\.gt\(|\.filter\(/;
const CONDITION_OPERATORS = new Set([
  'and-to-or',
  'or-to-and',
  'gte-to-gt',
  'lte-to-lt',
  'eq-to-neq',
  'neq-to-eq',
  'nullish-to-or',
  'true-to-false',
  'false-to-true',
  'negated-guard-false',
]);

/**
 * How promising a line is: a dropped row filter first, then a boolean or
 * comparison on a line that also reads as a condition, then the rest. A guard
 * looks like one of the first two, and a sample that spends its budget on
 * integer bounds never reaches it.
 */
export function guardTier(candidate: Candidate): number {
  if (candidate.operator === 'drop-chain-call') return 0;
  if (CONDITION_OPERATORS.has(candidate.operator) && GUARD_CONTEXT.test(candidate.find)) return 1;
  return 2;
}

export interface Sample {
  /** The mutants to run, in sampling order. */
  sampled: Candidate[];
  /** File → how many of them were sampled. */
  perFile: Map<string, number>;
  /** Changed production files in the diff. */
  files: number;
  /** Files that got no mutant because `--max` was smaller than `files`. */
  dropped: number;
}

/**
 * The deterministic sample. Every changed production file gets one mutant
 * before any file gets a second: a global hash order spends the whole budget on
 * the one file with the most candidates, which is how a 35-line file hides a
 * guard behind 20 unrelated bounds. Within a file, guard-shaped lines come
 * first; ties break on `sampleKey`.
 */
export function samplePlan(all: readonly Candidate[], pr: number, max: number): Sample {
  const bounded = Number.isFinite(max) ? Math.max(0, Math.trunc(max)) : 0;
  const byFile = new Map<string, Candidate[]>();
  for (const candidate of all) {
    const list = byFile.get(candidate.file) ?? [];
    list.push(candidate);
    byFile.set(candidate.file, list);
  }
  const ranked = [...byFile.keys()]
    .sort((left, right) => fileKey(pr, left).localeCompare(fileKey(pr, right)))
    .map((file) =>
      (byFile.get(file) ?? []).sort((left, right) => {
        const tier = guardTier(left) - guardTier(right);
        return tier !== 0 ? tier : sampleKey(pr, left).localeCompare(sampleKey(pr, right));
      }),
    );

  const sampled: Candidate[] = [];
  const perFile = new Map<string, number>();
  for (let round = 0; sampled.length < bounded; round += 1) {
    let taken = 0;
    for (const list of ranked) {
      if (sampled.length >= bounded) break;
      const next = list[round];
      if (next === undefined) continue;
      sampled.push(next);
      perFile.set(next.file, (perFile.get(next.file) ?? 0) + 1);
      taken += 1;
    }
    if (taken === 0) break;
  }
  return {
    sampled,
    perFile,
    files: ranked.length,
    dropped: ranked.length - perFile.size,
  };
}

/** The sampled mutants alone, for a caller that does not report the plan. */
export function sampleMutants(all: readonly Candidate[], pr: number, max: number): Candidate[] {
  return samplePlan(all, pr, max).sampled;
}

/* ── report ────────────────────────────────────────────────────────────────── */

export function tally(rows: readonly Row[]): Record<DiffOutcome, number> {
  const counts: Record<DiffOutcome, number> = {
    KILLED: 0,
    SURVIVED: 0,
    ERROR: 0,
    UNCOVERED: 0,
    SKIPPED: 0,
  };
  for (const row of rows) counts[row.outcome] += 1;
  return counts;
}

/** The rows the run never judged, with every reason the rows give. */
export function notJudged(rows: readonly Row[]): { count: number; reasons: string[] } {
  const skipped = rows.filter((row) => row.outcome === 'SKIPPED');
  return {
    count: skipped.length,
    reasons: [...new Set(skipped.map((row) => row.detail))].sort(),
  };
}

/**
 * The run's exit: `SURVIVED` and `ERROR` fail, and so does a row the cap cut
 * before it ran — a row nobody judged is a blind spot, not a pass. `UNCOVERED`
 * is reported and passes in v1.
 */
export function exitFor(counts: Record<DiffOutcome, number>): number {
  return counts.SURVIVED > 0 || counts.ERROR > 0 || counts.SKIPPED > 0 ? 1 : 0;
}

/** The markdown a CI step appends to the step summary. */
export function markdown(summary: {
  base: string;
  head: string;
  pr: number;
  max: number;
  candidates: number;
  plan: Pick<Sample, 'files' | 'dropped' | 'perFile'>;
  rows: readonly Row[];
}): string {
  const counts = tally(summary.rows);
  const unrun = notJudged(summary.rows);
  const { plan } = summary;
  const lines = [
    `### Mutation gate (\`${summary.base.slice(0, 12)}…${summary.head.slice(0, 12)}\`)`,
    '',
    `${summary.candidates} candidate${summary.candidates === 1 ? '' : 's'} in ${plan.files} file${plan.files === 1 ? '' : 's'}; ${summary.rows.length} row${summary.rows.length === 1 ? '' : 's'}, one per file before any second (pr ${summary.pr}, max ${summary.max}).`,
    '',
    `**${counts.KILLED} killed · ${counts.SURVIVED} survived · ${counts.ERROR} error · ${counts.UNCOVERED} uncovered · ${counts.SKIPPED} skipped**`,
    '',
  ];
  if (plan.dropped > 0) {
    lines.push(
      `${plan.dropped} file${plan.dropped === 1 ? '' : 's'} sampled none: \`--max\` is below the number of changed files, so this run does not cover the diff.`,
      '',
    );
  }
  if (unrun.count > 0) {
    lines.push(
      `**${unrun.count} row${unrun.count === 1 ? '' : 's'} not judged** — ${unrun.reasons.join('; ')}. A truncated run fails.`,
      '',
    );
  }
  lines.push(
    '| file | sampled |',
    '| --- | --- |',
    ...[...plan.perFile.entries()].sort().map(([file, count]) => `| \`${file}\` | ${count} |`),
    '',
  );
  const open = summary.rows.filter((row) => row.outcome !== 'KILLED');
  if (open.length === 0) {
    lines.push(
      summary.rows.length === 0 ? 'No candidate on this diff.' : 'Every sampled mutant was killed.',
    );
    return `${lines.join('\n')}\n`;
  }
  lines.push(
    '| outcome | location | operator | test | detail |',
    '| --- | --- | --- | --- | --- |',
  );
  for (const row of open) {
    lines.push(
      `| ${row.outcome} | \`${row.file}:${row.line}\` | ${row.operator} | \`${row.test ?? '—'}\` | ${row.detail.replace(/\|/g, '\\|')} |`,
    );
  }
  return `${lines.join('\n')}\n`;
}

/* ── cli ───────────────────────────────────────────────────────────────────── */

interface Args {
  base: string;
  head: string;
  max: number;
  pr: number;
  json: boolean;
  summary: string | null;
  timeoutMs: number;
  capMs: number;
}

const HELP = `mutate-diff — break a sampled added line once, run every covering test, report

  bun scripts/mutate-diff.ts --base <ref> [--head <ref=HEAD>] [--max <n=25>]
                             [--pr <number>] [--json] [--summary <file>]
                             [--timeout <seconds=60>] [--cap <seconds=720>]

  --base is the PR's base commit: the diff is \`git diff --unified=0 <base>...<head>\`.
  --max caps the sampled mutants; the sample is ordered by sha256(pr|file|line).
  --cap bounds the whole run: a row it cuts is not judged, and a run with an
  unjudged row exits 1.
  --json writes one NDJSON row per mutant on stdout; progress goes to stderr.
  Exit: 0 = every sampled row was judged and nothing survived, 1 = a survivor, an
  error or an unjudged row, 2 = usage/precondition.
`;

function fail(message: string): never {
  process.stderr.write(`${MUTATOR}: ${message}\n`);
  process.exit(2);
}

function parseArgs(argv: string[]): Args {
  const { values, boolean } = parseFlags(argv, {
    label: MUTATOR,
    takesValue: ['--base', '--head', '--max', '--pr', '--summary', '--timeout', '--cap'],
    switches: ['--json'],
    help: HELP,
  });
  const number = (flag: string, fallback: number): number => {
    const raw = values.get(flag);
    if (raw === undefined) return fallback;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) fail(`${flag} must be a non-negative number`);
    return parsed;
  };
  const base = values.get('--base');
  if (base === undefined || base === '') fail('--base is required (the PR base commit)');
  return {
    base,
    head: values.get('--head') ?? 'HEAD',
    max: number('--max', DEFAULT_MAX),
    pr: number('--pr', 0),
    json: boolean.has('--json'),
    summary: values.get('--summary') ?? null,
    timeoutMs: number('--timeout', DEFAULT_TIMEOUT_MS / 1000) * 1000,
    capMs: number('--cap', DEFAULT_CAP_MS / 1000) * 1000,
  };
}

function git(args: string[]): string {
  const result = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) {
    fail(`git ${args.join(' ')}: ${result.stderr.trim() || `exit ${result.status}`}`);
  }
  return result.stdout;
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const root = git(['rev-parse', '--show-toplevel']).trim();
  process.chdir(root);
  // Resolve the head once: a three-dot diff and the summary both name a commit,
  // and `HEAD` is not one.
  const head = git(['rev-parse', args.head]).trim();
  const say = (line: string): void => {
    (args.json ? process.stderr : process.stdout).write(`${line}\n`);
  };

  const diff = git([
    'diff',
    '--unified=0',
    '--no-renames',
    `${args.base}...${head}`,
    '--',
    ...SCANNED_PREFIXES,
  ]);
  const all = candidates(diff, (file) => {
    try {
      return readFileSync(join(root, file), 'utf8').split('\n');
    } catch {
      return null;
    }
  });
  const plan = samplePlan(all, args.pr, args.max);
  const { sampled } = plan;
  say(
    `${all.length} candidate${all.length === 1 ? '' : 's'} in ${plan.files} file${plan.files === 1 ? '' : 's'} (${args.base}...${head})`,
  );
  say(
    `sampled ${sampled.length} of ${all.length} by sha256(pr|file), guard-shaped lines first (pr ${args.pr}, max ${args.max})`,
  );
  if (plan.dropped > 0) {
    say(
      `dropped ${plan.dropped} of ${plan.files} file(s): --max ${args.max} is below the number of changed files`,
    );
  }
  for (const [file, count] of [...plan.perFile.entries()].sort())
    say(`  ${count.toString().padStart(2)} ${file}`);

  const graph = buildImportGraph(root);
  const rows: Row[] = [];
  const started = Date.now();
  requireCleanWorktree('before the mutation table');

  for (const [index, candidate] of sampled.entries()) {
    const location = `[${index + 1}/${sampled.length}] ${candidate.file}:${candidate.line}`;
    if (Date.now() - started > args.capMs) {
      rows.push({
        ...candidate,
        test: null,
        outcome: 'SKIPPED',
        executed: 0,
        detail: `not run: the ${Math.round(args.capMs / 1000)}s cap was reached`,
      });
      say(`${location} SKIPPED — run cap`);
      continue;
    }
    const witness = coveringTests(candidate.file, graph);
    if (witness.tests.length === 0) {
      rows.push({
        ...candidate,
        test: null,
        outcome: 'UNCOVERED',
        executed: 0,
        detail: witness.reason,
      });
      say(`${location} UNCOVERED — ${witness.reason}`);
      continue;
    }
    const test = witness.tests.join(', ');
    // A row may only claim the sampled line. `contextualFind` makes the text
    // unique, and this check keeps a future edit from reporting KILLED for a
    // find that names several places.
    const occurrences = countOccurrences(
      readFileSync(join(root, candidate.file), 'utf8'),
      candidate.find,
    );
    if (occurrences !== 1) {
      const detail = `the find occurs ${occurrences} times in the file; the mutant cannot be attributed to the sampled line`;
      rows.push({ ...candidate, test, outcome: 'ERROR', executed: 0, detail });
      say(`${location} ERROR — ${detail}`);
      continue;
    }
    const planned: PlannedMutation = { ...candidate, test, all: false };
    const { report } = runMutation(planMutation(planned, { kind: 'files', files: witness.tests }), {
      timeoutMs: args.timeoutMs,
    });
    rows.push({
      ...candidate,
      test,
      outcome: report.outcome,
      executed: report.executed,
      detail: report.detail,
    });
    say(`${location} ${report.outcome} — ${report.detail}`);
    if (report.outcome === 'ERROR' && git(['status', '--porcelain']) !== '') {
      // A dirty tree poisons every later row; each one still gets a line,
      // because a missing row reads as "fine" to a consumer.
      for (const rest of sampled.slice(index + 1)) {
        rows.push({
          ...rest,
          test: null,
          outcome: 'SKIPPED',
          executed: 0,
          detail: 'not run: a previous row left the worktree dirty',
        });
      }
      break;
    }
  }

  const counts = tally(rows);
  const unrun = notJudged(rows);
  say(
    `\n${all.length} candidates in ${plan.files} file(s), ${rows.length} rows (${plan.dropped} file(s) dropped): ${counts.KILLED} KILLED, ${counts.SURVIVED} SURVIVED, ${counts.ERROR} ERROR, ${counts.UNCOVERED} UNCOVERED, ${counts.SKIPPED} skipped`,
  );
  if (unrun.count > 0) {
    say(`${unrun.count} row(s) not judged: ${unrun.reasons.join('; ')} — a truncated run fails`);
  }
  if (args.summary !== null) {
    writeFileSync(
      resolve(root, args.summary),
      markdown({ ...args, head, candidates: all.length, plan, rows }),
    );
  }
  if (args.json) for (const row of rows) process.stdout.write(`${JSON.stringify(row)}\n`);
  const code = exitFor(counts);
  if (code !== 0) process.exit(code);
}

// Importable for tests without running the CLI.
if (import.meta.main) main();
