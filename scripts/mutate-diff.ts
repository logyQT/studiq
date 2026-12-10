#!/usr/bin/env bun
/**
 * Mutation gate over a pull request's diff: break each added line one way, run
 * the unit test that reaches it, and fail when nothing notices.
 *
 * The method lives in `.agents/skills/mutation-gate/SKILL.md` and the engine in
 * `scripts/mutate.ts`; this file never re-implements either. It answers one
 * question the hand-run gate cannot answer on every PR: **which of the lines
 * this PR added has a test that can fail?** The class it exists for is the
 * authorization guard that a suite passes with and without — an authorship
 * filter, a permission check, a `SECURITY INVOKER` posture — because those
 * defects merge green and no later review reads every row.
 *
 * Three deliberate limits, each of which keeps a run honest:
 *
 * - **Operators only.** A candidate comes from a fixed table of token swaps
 *   (`&&`↔`||`, `>=`→`>`, `===`→`!==`, an integer ±1, `return x;`→`return
 *   null;`, a dropped builder call). Never generated text: a mutant a reader
 *   cannot explain is not a finding.
 * - **One covering test, chosen statically.** The import graph is walked from
 *   each changed module through the repo aliases (`@studiq/*`, `@/`, `#test/`,
 *   relative). The first unit test that reaches the module is the witness. An
 *   over-broad witness is safe (an unrelated test cannot fail on an unrelated
 *   mutant); an under-broad one is not, so integration tests are out of the
 *   witness set in v1: they need a live database, and this gate must run on a
 *   bare runner. A module no unit test reaches is `UNCOVERED`, reported
 *   separately and not a failure.
 * - **A sample, not a sweep.** Candidates are ordered by
 *   `sha256("<pr>|<file>|<line>")` and the first `--max` run, so one PR always
 *   samples the same mutants on the same base. A sweep would cost an hour.
 *
 * Usage:
 *   bun scripts/mutate-diff.ts --base <ref> [--head <ref=HEAD>] [--max <n=25>]
 *                              [--pr <number>] [--json] [--summary <file>]
 *                              [--timeout <seconds=60>] [--cap <seconds=720>]
 *
 * `--json` writes one NDJSON row per sampled mutant on stdout and nothing else;
 * progress goes to stderr. `--summary` writes the compact markdown table a CI
 * step appends to `$GITHUB_STEP_SUMMARY`.
 *
 * Exit: 0 = no `SURVIVED` and no `ERROR`, 1 = at least one of either,
 * 2 = usage or a precondition (a dirty tree, a diff git cannot produce).
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { type Dirent, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { parseFlags } from './lib/flags';
import {
  type Counts,
  type PlannedMutation,
  type Report,
  type TestSelection,
  exitCode,
  planMutation,
  requireCleanWorktree,
  runMutation,
} from './mutate';

/** The surfaces this gate reads. Product code with unit tests, not scripts or config. */
export const SCANNED_PREFIXES = ['packages/server/src/', 'apps/web/src/lib/'] as const;

/** Everywhere the import graph is read: app code, packages and the tests themselves. */
export const SOURCE_ROOTS = [
  'packages/server/src',
  'packages/authz/src',
  'packages/ui/src',
  'apps/web/src',
  '__tests__',
] as const;

/** The witness set. `__tests__/integration` needs a database; `__tests__/admin` is out of product. */
export const WITNESS_PREFIX = '__tests__/unit/';

export const DEFAULT_MAX = 25;
export const DEFAULT_TIMEOUT_MS = 60_000;
export const DEFAULT_CAP_MS = 12 * 60_000;

const MUTATOR = 'mutate-diff';
const SOURCE_FILE = /\.(ts|tsx)$/;

/** One added line, and the one break this gate applies to it. */
export interface Candidate {
  /** Repo-relative path. */
  file: string;
  /** Line number in the new file. */
  line: number;
  /** The operator's name, as the report quotes it. */
  operator: string;
  /** Exact text replaced; one source line. */
  find: string;
  replace: string;
}

/** One line a diff added, before an operator applies to it. */
export interface AddedLine {
  file: string;
  line: number;
}

export type DiffOutcome = Report['outcome'] | 'UNCOVERED' | 'SKIPPED';

export interface Row {
  file: string;
  line: number;
  operator: string;
  find: string;
  replace: string;
  /** The covering unit test, or `null` for a row that never ran. */
  test: string | null;
  outcome: DiffOutcome;
  executed: number;
  detail: string;
}

/* ── operators ───────────────────────────────────────────────────────────── */

/**
 * A line that cannot hold a behavioural mutant: a comment, an import, a type
 * or interface body. Breaking one of those either changes nothing a test can
 * see, or changes the file's imports and reads as a `KILLED` for the wrong
 * reason.
 */
export function isSkippedLine(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed === '') return true;
  if (/^(\/\/|\/\*|\*|\*\/)/.test(trimmed)) return true;
  if (/^import\b/.test(trimmed)) return true;
  if (/^export\s+(type|interface|declare)\b/.test(trimmed)) return true;
  if (/^(type|interface)\s+\w/.test(trimmed)) return true;
  // A continuation of a multi-line import list: `} from '@studiq/x';`
  if (/^[}\w\s,*]*\}\s*from\s+['"]/.test(trimmed)) return true;
  return false;
}

/** The first numeric literal outside a string, so `'1'` is not a number. */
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
    // `x1`, `obj.1`, `$1`: part of a name, not a literal.
    if (before !== undefined && /[\w.$]/.test(before)) continue;
    let end = index;
    while (end < line.length && /[0-9]/.test(line[end] ?? '')) end += 1;
    const after = line[end];
    // `0xff`, `1n`, `1_000`: a different literal shape than the one this operator means.
    if (after !== undefined && /[\w]/.test(after)) continue;
    const text = line.slice(index, end);
    if (text.length > 1 && text.startsWith('0')) continue;
    return { start: index, end, value: Number(text) };
  }
  return null;
}

/**
 * The builder calls whose removal changes **which rows a query reaches**, which
 * is where an unpinned authorization guard lives: an authorship filter, an
 * organisation scope, a status filter. Dropping `.select(...)` would only change
 * the projection, so the projection is not in this set.
 */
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
 * A whole chained filter call on its own line, dropped from the builder chain:
 * the shape of every authorship filter, every `.eq('status', …)` and every
 * `.in(...)` scope. The removal is only offered when the result still parses:
 * either the line ends the statement, or the next line continues the chain.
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
  if (depth !== 0) return null;
  const endsStatement = trimmed.endsWith(';');
  const continues = next !== undefined && next.trimStart().startsWith('.');
  if (!endsStatement && !continues) return null;
  return line.slice(0, line.length - line.trimStart().length);
}

interface Swap {
  operator: string;
  replace: string;
}

/** Replace the first occurrence of `token`; `null` when the line has none. */
function swap(text: string, token: string, replacement: string): string | null {
  return text.includes(token) ? text.replace(token, replacement) : null;
}

/**
 * The one break this line offers, or `null`. The table is ordered, so a line
 * that matches several shapes gets one deterministic mutant and the sample key
 * `(file, line)` stays unique.
 */
export function operatorFor(line: string, next: string | undefined): Swap | null {
  const guards: Array<[string, () => string | null]> = [
    ['and-to-or', () => swap(line, '&&', '||')],
    ['or-to-and', () => swap(line, '||', '&&')],
    ['gte-to-gt', () => swap(line, '>=', '>')],
    ['lte-to-lt', () => swap(line, '<=', '<')],
    ['eq-to-neq', () => swap(line, '===', '!==')],
    ['neq-to-eq', () => swap(line, '!==', '===')],
    ['nullish-to-or', () => swap(line, '??', '||')],
    [
      'plus-to-minus',
      () => {
        if (/\+=\s*\d/.test(line)) return line.replace(/\+=\s*(?=\d)/, '-= ');
        const numeric = /(?<=[\d)])\s*\+\s*(?=[\d(])/.test(line);
        return numeric ? line.replace(/(?<=[\d)])\s*\+\s*(?=[\d(])/, ' - ') : null;
      },
    ],
    [
      'int-plus-one',
      () => {
        const literal = numericLiteral(line);
        if (!literal) return null;
        return line.slice(0, literal.start) + String(literal.value + 1) + line.slice(literal.end);
      },
    ],
    [
      'return-to-null',
      () => {
        const match = /^(\s*)return\s+.+;\s*$/.exec(line);
        return match ? `${match[1] ?? ''}return null;` : null;
      },
    ],
    ['true-to-false', () => swap(line, 'true', 'false')],
    ['false-to-true', () => swap(line, 'false', 'true')],
    ['drop-chain-call', () => droppableCall(line, next)],
  ];
  for (const [operator, guard] of guards) {
    const replace = guard();
    if (replace !== null && replace !== line) return { operator, replace };
  }
  return null;
}

/** Every file name a repo-relative module path could exist under. */
function moduleCandidates(base: string): string[] {
  return [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`];
}

/**
 * A specifier as a repo-relative module base, through the same aliases
 * `tsconfig.json` and `vitest.config.ts` declare. `null` for a package.
 */
export function specifierBase(from: string, specifier: string): string | null {
  const alias = (prefix: string, target: string): string | null => {
    const bare = target.replace(/\/$/, '');
    if (specifier === prefix.slice(0, -1)) return bare;
    return specifier.startsWith(prefix) ? `${target}${specifier.slice(prefix.length)}` : null;
  };
  const aliased =
    alias('@studiq/server/', 'packages/server/src/') ??
    alias('@studiq/authz/', 'packages/authz/src/') ??
    alias('@studiq/ui/', 'packages/ui/src/') ??
    alias('@admin/', 'apps/admin/src/') ??
    alias('@/', 'apps/web/src/') ??
    alias('#test/', '__tests__/') ??
    alias('#root/', '');
  if (aliased !== null) return aliased;
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    return join(dirname(from), specifier).split(sep).join('/');
  }
  return null;
}

function modulePath(root: string, from: string, specifier: string): string | null {
  const base = specifierBase(from, specifier);
  if (base === null) return null;
  for (const candidate of moduleCandidates(base)) {
    if (candidate.startsWith('..')) continue;
    if (existsSync(join(root, candidate))) return candidate;
  }
  return null;
}

const SPECIFIER = /(?:from|import|require)\s*\(?\s*['"]([^'"]+)['"]/g;

/** The specifiers one file names, in source order. */
export function specifiersOf(source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(SPECIFIER)) {
    const specifier = match[1];
    if (specifier !== undefined) found.push(specifier);
  }
  return found;
}

export interface ImportGraph {
  /** Module → the files that import it. */
  importers: Map<string, Set<string>>;
}

function walk(root: string, relativePath: string, out: string[]): void {
  const full = join(root, relativePath);
  let entries: Dirent[];
  try {
    entries = readdirSync(full, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.next' || entry.name.startsWith('.')) {
      continue;
    }
    const child = `${relativePath}/${entry.name}`;
    if (entry.isDirectory()) walk(root, child, out);
    else if (SOURCE_FILE.test(entry.name)) out.push(child);
  }
}

/** Every source file under `SOURCE_ROOTS`, as repo-relative paths. */
export function sourceFiles(root: string): string[] {
  const files: string[] = [];
  for (const start of SOURCE_ROOTS) walk(root, start, files);
  return files.sort();
}

/** Who imports whom, resolved through the aliases. One pass over the tree. */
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

/** Every file that reaches `module`, transitively, the module itself excluded. */
function reachable(module: string, graph: ImportGraph): Set<string> {
  const seen = new Set<string>();
  const queue = [module];
  while (queue.length > 0) {
    const current = queue.pop() as string;
    for (const importer of graph.importers.get(current) ?? []) {
      if (seen.has(importer)) continue;
      seen.add(importer);
      queue.push(importer);
    }
  }
  return seen;
}

export interface Witness {
  /** The covering unit test, or `null` when there is none. */
  test: string | null;
  /** Why there is none, when that is the answer. */
  reason: string;
}

/**
 * The first unit test that reaches `module`, chosen by path order so the same
 * tree always picks the same one. An integration test is reported, not used:
 * see the header.
 */
export function coveringTest(module: string, graph: ImportGraph): Witness {
  const reached = [...reachable(module, graph)].sort();
  const witness = reached.find(
    (file) => file.startsWith(WITNESS_PREFIX) && /\.test\.ts$/.test(file),
  );
  if (witness !== undefined) return { test: witness, reason: '' };
  const integration = reached.find((file) => file.startsWith('__tests__/integration/'));
  if (integration !== undefined) {
    return {
      test: null,
      reason: `only an integration test reaches it (${integration}); v1 witnesses with unit tests`,
    };
  }
  const anyTest = reached.find((file) => /\.(test|spec)\.ts$/.test(file));
  if (anyTest !== undefined) {
    return { test: null, reason: `only ${anyTest} reaches it; v1 witnesses with unit tests` };
  }
  return { test: null, reason: 'no test imports this module' };
}

/* ── diff ────────────────────────────────────────────────────────────────── */

/** The lines a unified diff added, with their number in the new file. */
export function parseAddedLines(diff: string): AddedLine[] {
  const lines: AddedLine[] = [];
  let file: string | null = null;
  let next = 0;
  for (const raw of diff.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.startsWith('diff --git ')) {
      file = null;
      continue;
    }
    if (line.startsWith('+++ ')) {
      file = line.startsWith('+++ b/') ? line.slice('+++ b/'.length) : null;
      continue;
    }
    if (line.startsWith('--- ')) continue;
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      next = Number(hunk[1]);
      continue;
    }
    if (line.startsWith('+')) {
      if (file !== null) lines.push({ file, line: next });
      next += 1;
      continue;
    }
    if (line.startsWith('-')) continue;
    if (line.startsWith(' ')) next += 1;
  }
  return lines;
}

/** The product surfaces this gate reads: `packages/server/src` and `apps/web/src/lib`. */
export function isScanned(file: string): boolean {
  if (!SCANNED_PREFIXES.some((prefix) => file.startsWith(prefix))) return false;
  if (file.includes('__tests__/')) return false;
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(file)) return false;
  return SOURCE_FILE.test(file);
}

/**
 * Every candidate a diff offers: one per added line, from the operators. The
 * line's text comes from the file, so a hunk that only *moves* a line cannot be
 * mistaken for the line the author wrote.
 */
export function candidates(diff: string, linesOf: (file: string) => string[] | null): Candidate[] {
  const cache = new Map<string, string[] | null>();
  const out: Candidate[] = [];
  for (const added of parseAddedLines(diff)) {
    if (!isScanned(added.file)) continue;
    if (!cache.has(added.file)) cache.set(added.file, linesOf(added.file));
    const lines = cache.get(added.file) ?? null;
    const text = lines?.[added.line - 1];
    if (text === undefined) continue;
    if (isSkippedLine(text)) continue;
    const swap = operatorFor(text, lines?.[added.line]);
    if (swap === null) continue;
    out.push({
      file: added.file,
      line: added.line,
      operator: swap.operator,
      find: text,
      replace: swap.replace,
    });
  }
  return out;
}

/* ── sample ──────────────────────────────────────────────────────────────── */

/**
 * A candidate's place in the sample. Deliberately keyed by the PR and the
 * line's home, not by its position in the diff: a force-push that reorders
 * commits must not reshuffle the mutants a reviewer already read.
 */
export function sampleKey(pr: number, candidate: Candidate): string {
  return createHash('sha256').update(`${pr}|${candidate.file}|${candidate.line}`).digest('hex');
}

/** The deterministic sample: ordered by `sampleKey`, then cut at `max`. */
export function sampleMutants(all: readonly Candidate[], pr: number, max: number): Candidate[] {
  const bounded = Number.isFinite(max) ? Math.max(0, Math.trunc(max)) : 0;
  return [...all]
    .sort((left, right) => {
      const byKey = sampleKey(pr, left).localeCompare(sampleKey(pr, right));
      return byKey !== 0 ? byKey : left.line - right.line;
    })
    .slice(0, bounded);
}

/* ── report ──────────────────────────────────────────────────────────────── */

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

export interface Summary {
  base: string;
  head: string;
  pr: number;
  max: number;
  candidates: number;
  rows: Row[];
}

/** The compact table a CI step publishes: one line per row that is not a kill. */
export function markdown(summary: Summary): string {
  const counts = tally(summary.rows);
  const lines = [
    `### Mutation gate (\`${summary.base.slice(0, 12)}…${summary.head.slice(0, 12)}\`)`,
    '',
    `${plural(summary.candidates, 'candidate')} in the diff, ${summary.rows.length} sampled by \`sha256(pr|file|line)\` (pr ${summary.pr}, max ${summary.max}).`,
    '',
    `**${counts.KILLED} killed · ${counts.SURVIVED} survived · ${counts.ERROR} error · ${counts.UNCOVERED} uncovered · ${counts.SKIPPED} skipped**`,
    '',
  ];
  const interesting = summary.rows.filter((row) => row.outcome !== 'KILLED');
  if (interesting.length === 0) {
    lines.push('Every sampled mutant was killed by its covering test.');
    return `${lines.join('\n')}\n`;
  }
  lines.push('| outcome | location | operator | covering test | detail |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (const row of interesting) {
    const test = row.test ?? '—';
    lines.push(
      `| ${row.outcome} | \`${row.file}:${row.line}\` | ${row.operator} | \`${test}\` | ${row.detail.replace(/\|/g, '\\|')} |`,
    );
  }
  return `${lines.join('\n')}\n`;
}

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

/* ── cli ─────────────────────────────────────────────────────────────────── */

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

const HELP = `mutate-diff — break each added line once, run its unit test, report

  bun scripts/mutate-diff.ts --base <ref> [--head <ref=HEAD>] [--max <n=25>]
                             [--pr <number>] [--json] [--summary <file>]
                             [--timeout <seconds=60>] [--cap <seconds=720>]

  --base is the PR's base commit: the diff is \`git diff --unified=0 <base>...<head>\`.
  --max caps the sampled mutants; the sample is ordered by sha256(pr|file|line).
  --pr names the pull request in that key (default 0). CI passes the number,
  so a local run and a CI run of the same diff can differ only by that key.
  --json writes one NDJSON row per mutant on stdout; progress goes to stderr.
  --summary writes the markdown table a CI step appends to the step summary.
  Exit: 0 = no SURVIVED and no ERROR, 1 = either, 2 = usage/precondition.
`;

function parseArgs(argv: string[]): Args {
  const parsed = parseFlags(argv, {
    label: MUTATOR,
    takesValue: ['--base', '--head', '--max', '--pr', '--summary', '--timeout', '--cap'],
    switches: ['--json'],
    help: HELP,
  });
  const { values } = parsed;

  const number = (flag: string, fallback: number): number => {
    const raw = values.get(flag);
    if (raw === undefined) return fallback;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) {
      process.stderr.write(`${MUTATOR}: ${flag} must be a non-negative number\n`);
      process.exit(2);
    }
    return parsed;
  };

  const base = values.get('--base');
  if (base === undefined || base === '') {
    process.stderr.write(`${MUTATOR}: --base is required (the PR base commit)\n`);
    process.exit(2);
  }
  return {
    base,
    head: values.get('--head') ?? 'HEAD',
    max: number('--max', DEFAULT_MAX),
    pr: number('--pr', 0),
    json: parsed.boolean.has('--json'),
    summary: values.get('--summary') ?? null,
    timeoutMs: number('--timeout', DEFAULT_TIMEOUT_MS / 1000) * 1000,
    capMs: number('--cap', DEFAULT_CAP_MS / 1000) * 1000,
  };
}

function git(args: string[]): string {
  const result = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) {
    process.stderr.write(
      `${MUTATOR}: git ${args.join(' ')}: ${result.stderr.trim() || `exit ${result.status}`}\n`,
    );
    process.exit(2);
  }
  return result.stdout;
}

function say(args: Args, line: string): void {
  (args.json ? process.stderr : process.stdout).write(`${line}\n`);
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const root = git(['rev-parse', '--show-toplevel']).trim();
  process.chdir(root);

  const diff = git([
    'diff',
    '--unified=0',
    '--no-renames',
    `${args.base}...${args.head}`,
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
  const sampled = sampleMutants(all, args.pr, args.max);

  say(args, `${plural(all.length, 'candidate')} in ${args.base}...${args.head}`);
  say(
    args,
    `sampled ${sampled.length} of ${all.length} by sha256(pr|file|line) (pr ${args.pr}, max ${args.max})`,
  );

  const graph = buildImportGraph(root);
  const rows: Row[] = [];
  const started = Date.now();
  requireCleanWorktree('before the mutation table');

  for (const [index, candidate] of sampled.entries()) {
    const base = {
      file: candidate.file,
      line: candidate.line,
      operator: candidate.operator,
      find: candidate.find,
      replace: candidate.replace,
    };
    if (Date.now() - started > args.capMs) {
      rows.push({
        ...base,
        test: null,
        outcome: 'SKIPPED',
        executed: 0,
        detail: `not run: the ${Math.round(args.capMs / 1000)}s run cap was reached`,
      });
      continue;
    }

    const witness = coveringTest(candidate.file, graph);
    if (witness.test === null) {
      rows.push({ ...base, test: null, outcome: 'UNCOVERED', executed: 0, detail: witness.reason });
      say(
        args,
        `[${index + 1}/${sampled.length}] ${candidate.file}:${candidate.line} UNCOVERED — ${witness.reason}`,
      );
      continue;
    }

    const planned: PlannedMutation = {
      file: candidate.file,
      find: candidate.find,
      replace: candidate.replace,
      test: witness.test,
      all: true,
    };
    const selection: TestSelection = { kind: 'file' };
    const { report } = runMutation(planMutation(planned, selection), { timeoutMs: args.timeoutMs });
    rows.push({
      ...base,
      test: witness.test,
      outcome: report.outcome,
      executed: report.executed,
      detail: report.detail,
    });
    say(
      args,
      `[${index + 1}/${sampled.length}] ${candidate.file}:${candidate.line} ${report.outcome} — ${report.detail}`,
    );
    if (report.outcome === 'ERROR' && git(['status', '--porcelain']) !== '') {
      // A dirty tree poisons every later row, so the table stops; the remaining
      // rows still get a line, because a missing row reads as "fine".
      for (const remaining of sampled.slice(index + 1)) {
        rows.push({
          ...remaining,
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
  const report: Counts = {
    KILLED: counts.KILLED,
    SURVIVED: counts.SURVIVED,
    ERROR: counts.ERROR,
  };
  say(
    args,
    `\n${all.length} candidates, ${rows.length} sampled: ${counts.KILLED} KILLED, ${counts.SURVIVED} SURVIVED, ${counts.ERROR} ERROR, ${counts.UNCOVERED} UNCOVERED, ${counts.SKIPPED} skipped`,
  );

  if (args.summary !== null) {
    writeFileSync(
      resolve(root, args.summary),
      markdown({
        base: args.base,
        head: args.head,
        pr: args.pr,
        max: args.max,
        candidates: all.length,
        rows,
      }),
    );
  }
  for (const row of rows) {
    if (args.json) process.stdout.write(`${JSON.stringify(row)}\n`);
  }

  for (const row of rows) {
    if (row.outcome === 'SURVIVED') {
      say(args, `SURVIVED ${row.file}:${row.line} (${row.operator}) — ${row.test ?? 'no test'}`);
    }
  }
  const code = exitCode(report, true);
  if (code !== 0) process.exit(code);
}

// Importable for tests without running the CLI.
if (import.meta.main) {
  main();
}
