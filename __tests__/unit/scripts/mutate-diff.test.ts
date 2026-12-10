/**
 * The diff sampler's decisions, pinned: which lines offer a mutant, which one
 * each line offers, which mutants a PR samples, who witnesses a mutation, and
 * how one outcome becomes an exit code.
 *
 * The gate's value is that a `SURVIVED` row means something. Every assertion
 * here guards a step that could turn a real survivor into a pass (a silently
 * dropped candidate, a sample that reshuffles between runs, a witness that
 * cannot fail) or a pass into a false alarm.
 */
import { describe, expect, it } from 'vitest';
import {
  type AddedLine,
  type Candidate,
  type ImportGraph,
  coveringTest,
  droppableCall,
  isScanned,
  isSkippedLine,
  numericLiteral,
  operatorFor,
  parseAddedLines,
  fileKey,
  guardTier,
  sampleKey,
  sampleMutants,
  samplePlan,
  specifierBase,
} from '#root/scripts/mutate-diff';
import { classify, exitCode, type RunResult } from '#root/scripts/mutate';

describe('isSkippedLine', () => {
  it('drops comments, imports and type-only lines', () => {
    expect(isSkippedLine('  // the caller authors this row')).toBe(true);
    expect(isSkippedLine(' * A doc block line')).toBe(true);
    expect(isSkippedLine("import { check } from '@studiq/server/lib/authz';")).toBe(true);
    expect(isSkippedLine("} from '@studiq/server/models/question-batch.model';")).toBe(true);
    expect(isSkippedLine('export type BatchResult = { done: string[] };')).toBe(true);
    expect(isSkippedLine('type Db = SupabaseClient<Database>;')).toBe(true);
    expect(isSkippedLine('   ')).toBe(true);
  });

  it('keeps executable lines', () => {
    expect(isSkippedLine("    .eq('created_by', ctx.userId)")).toBe(false);
    expect(isSkippedLine('  if (authored.data.length === 0) return success(outcome(...));')).toBe(
      false,
    );
  });
});

describe('numericLiteral', () => {
  it('finds the first bare number', () => {
    expect(numericLiteral('const limit = 25;')).toMatchObject({ value: 25 });
  });

  it('ignores a number inside a string, a name, or another literal shape', () => {
    expect(numericLiteral("const label = '25';")).toBeNull();
    expect(numericLiteral('const row1 = value;')).toBeNull();
    expect(numericLiteral('const mask = 0xff;')).toBeNull();
    expect(numericLiteral('const big = 1n;')).toBeNull();
  });

  it('is not fooled by a quoted string before the number', () => {
    expect(numericLiteral("const pair = ['a', 7];")).toMatchObject({ value: 7 });
  });
});

const one = (line: string, next?: string) => operatorFor(line, next);

describe('operatorFor', () => {
  it('swaps a conjunction for a disjunction', () => {
    expect(
      one('  if (!bank || (bank.organization_id && !sameOrgId(bank.organization_id, ctx))) {')
        ?.replace,
    ).toBe('  if (!bank || (bank.organization_id || !sameOrgId(bank.organization_id, ctx))) {');
  });

  it('tightens a comparison', () => {
    expect(one('  if (eligible.length >= 1) return true;')).toMatchObject({
      operator: 'gte-to-gt',
      replace: '  if (eligible.length > 1) return true;',
    });
    expect(one('  if (count <= max) {')).toMatchObject({ operator: 'lte-to-lt' });
  });

  it('inverts an identity comparison', () => {
    expect(
      one('  if (authored.data.length === 0) return success(outcome(input.ids, []));'),
    ).toMatchObject({ operator: 'eq-to-neq' });
    expect(one('  if (keys.has(source.id) !== true) return null;')).toMatchObject({
      operator: 'neq-to-eq',
    });
  });

  it('turns a nullish fallback into an OR fallback', () => {
    expect(one('    explanation: key?.explanation ?? null,')?.replace).toBe(
      '    explanation: key?.explanation || null,',
    );
  });

  it('bumps an integer bound by one', () => {
    expect(one('    .max(500)')).toMatchObject({
      operator: 'int-plus-one',
      replace: '    .max(501)',
    });
  });

  it('turns sentinel returns into null', () => {
    expect(one('    if (!inScope) return false;')).toMatchObject({
      operator: 'false-to-true',
      replace: '    if (!inScope) return true;',
    });
    expect(one('  return success(dbRows(data).map((row) => row.id));')?.replace).toBe(
      '  return null;',
    );
  });

  it('flips a literal boolean assignment', () => {
    expect(one('  let sealed = true;')).toMatchObject({
      operator: 'true-to-false',
      replace: '  let sealed = false;',
    });
  });

  it('replaces a numeric plus with minus', () => {
    expect(one('  const span = (end) + 1;')?.replace).toBe('  const span = (end) - 1;');
    expect(one('  total += 1;')?.replace).toBe('  total -= 1;');
    // A string concatenation is not a numeric context.
    expect(one("  const label = 'a' + 'b';")).toBeNull();
  });
});

describe('droppableCall', () => {
  it('drops a row filter that the next line continues', () => {
    expect(
      droppableCall("    .eq('created_by', ctx.userId)", "    .neq('status', 'deleted');"),
    ).toBe('    ');
  });

  it('drops the filter that ends the statement', () => {
    expect(droppableCall("    .in('topic_id', input.topicIds);", '  return result;')).toBe('    ');
  });

  it('refuses a projection, a dangling chain and a split call', () => {
    // `.select` changes the columns, not the rows: a different mutant class.
    expect(droppableCall("    .select('id')", "    .neq('status', 'deleted');")).toBeNull();
    // No `;` and the next line starts a statement, so removal would change parsing.
    expect(
      droppableCall("    .eq('created_by', ctx.userId)", '  const { data } = await query;'),
    ).toBeNull();
    // A call split over lines is not a one-line mutant.
    expect(droppableCall('    .select(', "      'id, created_by',")).toBeNull();
  });
});

describe('parseAddedLines and isScanned', () => {
  const DIFF = [
    'diff --git a/packages/server/src/lib/x.ts b/packages/server/src/lib/x.ts',
    '--- a/packages/server/src/lib/x.ts',
    '+++ b/packages/server/src/lib/x.ts',
    '@@ -10,0 +11,2 @@ export function f() {',
    '+  const a = 1;',
    '+  const b = 2;',
    'diff --git a/__tests__/unit/x.test.ts b/__tests__/unit/x.test.ts',
    '--- /dev/null',
    '+++ b/__tests__/unit/x.test.ts',
    '@@ -0,0 +1 @@',
    "+import { f } from '@studiq/server/lib/x';",
    '',
  ].join('\n');

  it('numbers added lines in the new file', () => {
    expect(parseAddedLines(DIFF)).toEqual<AddedLine[]>([
      { file: 'packages/server/src/lib/x.ts', line: 11 },
      { file: 'packages/server/src/lib/x.ts', line: 12 },
      { file: '__tests__/unit/x.test.ts', line: 1 },
    ]);
  });

  it('reads the product surfaces only', () => {
    expect(isScanned('packages/server/src/lib/x.ts')).toBe(true);
    expect(isScanned('apps/web/src/lib/query-keys.ts')).toBe(true);
    expect(isScanned('apps/web/src/components/x.tsx')).toBe(false);
    expect(isScanned('__tests__/unit/lib/x.test.ts')).toBe(false);
    expect(isScanned('packages/server/src/lib/x.test.ts')).toBe(false);
    expect(isScanned('scripts/mutate.ts')).toBe(false);
  });
});

const candidate = (file: string, line: number): Candidate => ({
  file,
  line,
  operator: 'eq-to-neq',
  find: 'x',
  replace: 'y',
});

describe('sampleMutants', () => {
  const all = [
    candidate('packages/server/src/lib/a.ts', 4),
    candidate('packages/server/src/lib/a.ts', 9),
    candidate('packages/server/src/lib/b.ts', 2),
    candidate('packages/server/src/lib/b.ts', 7),
    candidate('apps/web/src/lib/c.ts', 1),
  ];

  it('samples the same mutants in the same order twice', () => {
    const first = sampleMutants(all, 1872, 3);
    const second = sampleMutants(all, 1872, 3);

    expect(first).toEqual(second);
    expect(first).toHaveLength(3);
  });

  it('does not depend on the order the diff produced', () => {
    expect(sampleMutants(all.toReversed(), 1872, 5)).toEqual(sampleMutants(all, 1872, 5));
  });

  it('keys each candidate by the pull request and the line, not its position', () => {
    const first = candidate('packages/server/src/lib/a.ts', 4);
    const sameLine = candidate('packages/server/src/lib/a.ts', 4);
    const key = sampleKey(1872, first);

    // The same inputs of a separately built candidate: the key is a function of
    // the PR, the file and the line, not of the object identity.
    expect(sampleKey(1872, sameLine)).toBe(key);
    expect(sampleKey(1873, first)).not.toBe(key);
    expect(sampleKey(1872, candidate('packages/server/src/lib/a.ts', 9))).not.toBe(key);
  });

  it('gives every changed file one mutant before any file gets a second', () => {
    // The global hash order spent the whole budget on the largest file, which is
    // how a 35-line file hid a guard behind 20 unrelated bounds.
    const plan = samplePlan(all, 0, 3);

    expect([...plan.perFile.keys()].toSorted()).toEqual([
      'apps/web/src/lib/c.ts',
      'packages/server/src/lib/a.ts',
      'packages/server/src/lib/b.ts',
    ]);
    expect(plan.dropped).toBe(0);
  });

  it('drops the files a small --max cannot reach, and counts them', () => {
    const plan = samplePlan(all, 0, 2);
    const lowest = [...new Set(all.map((c) => c.file))]
      .toSorted((left, right) => fileKey(0, left).localeCompare(fileKey(0, right)))
      .slice(0, 2);

    expect(plan.sampled.map((c) => c.file).toSorted()).toEqual(lowest.toSorted());
    expect(plan.dropped).toBe(1);
    expect(plan.sampled).toHaveLength(2);
  });

  it('ranks a guard-shaped line above another operator in the same file', () => {
    const dropped = candidate('packages/server/src/lib/a.ts', 4);
    const bound = candidate('packages/server/src/lib/a.ts', 9);

    expect(guardTier({ ...dropped, operator: 'drop-chain-call' })).toBe(0);
    expect(guardTier({ ...bound, operator: 'int-plus-one' })).toBe(2);
    expect(guardTier({ ...bound, operator: 'eq-to-neq' })).toBe(2);
    // A comparison on a condition reads as a guard; one on an assignment does not.
    expect(guardTier({ ...bound, operator: 'eq-to-neq', find: 'if (a === b) {' })).toBe(1);
  });

  it('picks the guard-shaped candidate of a file before its bounds', () => {
    const guard = { ...candidate('packages/server/src/lib/a.ts', 4), operator: 'drop-chain-call' };
    const bounds = [
      { ...candidate('packages/server/src/lib/a.ts', 5), operator: 'int-plus-one' },
      { ...candidate('packages/server/src/lib/a.ts', 6), operator: 'return-to-null' },
    ];

    const [first] = samplePlan([...bounds, guard], 0, 1).sampled;

    expect(first?.line).toBe(4);
  });

  it('caps at --max, and --max 0 samples nothing', () => {
    expect(sampleMutants(all, 0, 1)).toHaveLength(1);
    expect(sampleMutants(all, 0, 99)).toHaveLength(all.length);
    expect(sampleMutants(all, 0, 0)).toEqual([]);
  });
});

describe('specifierBase', () => {
  it('resolves every repo alias', () => {
    expect(specifierBase('x.ts', '@studiq/server/lib/question-batch')).toBe(
      'packages/server/src/lib/question-batch',
    );
    // Extensionless: `modulePath` is what tries `.ts` and `/index.ts`.
    expect(specifierBase('x.ts', '@studiq/authz')).toBe('packages/authz/src');
    expect(specifierBase('x.ts', '@studiq/server')).toBe('packages/server/src');
    expect(specifierBase('apps/web/src/a.ts', '@/lib/api')).toBe('apps/web/src/lib/api');
    expect(specifierBase('x.ts', '#test/helpers/test-user')).toBe('__tests__/helpers/test-user');
    expect(specifierBase('x.ts', '#root/playwright.config')).toBe('playwright.config');
    expect(specifierBase('packages/server/src/lib/a.ts', '../query-list')).toBe(
      'packages/server/src/query-list',
    );
  });

  it('leaves a package alone', () => {
    expect(specifierBase('x.ts', 'vitest')).toBeNull();
    expect(specifierBase('x.ts', '@supabase/supabase-js')).toBeNull();
  });
});

const graph = (map: Record<string, string[]>): ImportGraph => {
  const importers = new Map<string, Set<string>>();
  for (const [module, files] of Object.entries(map)) importers.set(module, new Set(files));
  return { importers };
};

describe('coveringTest', () => {
  it('finds a unit test through an intermediate module', () => {
    const witness = coveringTest(
      'packages/server/src/lib/question-batch.ts',
      graph({
        'packages/server/src/lib/question-batch.ts': [
          'packages/server/src/services/question.service.ts',
        ],
        'packages/server/src/services/question.service.ts': [
          '__tests__/unit/lib/question-batch.test.ts',
        ],
      }),
    );

    expect(witness).toEqual({ test: '__tests__/unit/lib/question-batch.test.ts', reason: '' });
  });

  it('prefers a unit test over an integration test that also reaches the module', () => {
    const witness = coveringTest(
      'packages/server/src/lib/x.ts',
      graph({
        'packages/server/src/lib/x.ts': [
          '__tests__/integration/x.test.ts',
          '__tests__/unit/x.test.ts',
        ],
      }),
    );

    expect(witness.test).toBe('__tests__/unit/x.test.ts');
  });

  it('reports an integration-only module as uncovered, with the reason', () => {
    const witness = coveringTest(
      'packages/server/src/lib/y.ts',
      graph({ 'packages/server/src/lib/y.ts': ['__tests__/integration/y.test.ts'] }),
    );

    expect(witness.test).toBeNull();
    expect(witness.reason).toMatch(/only an integration test reaches it/);
  });

  it('reports a module no test imports as uncovered', () => {
    const witness = coveringTest(
      'packages/server/src/lib/z.ts',
      graph({ 'packages/server/src/lib/z.ts': ['packages/server/src/lib/w.ts'] }),
    );

    expect(witness.test).toBeNull();
    expect(witness.reason).toBe('no test imports this module');
  });
});

const run = (over: Partial<RunResult>): RunResult => ({
  report: null,
  executed: 0,
  failed: 0,
  skipped: 0,
  total: 0,
  failure: null,
  note: '',
  ...over,
});

/** A parsed vitest report: `classify` reads only the counts, so the zeros are the fixture. */
const SOME_REPORT = {
  numTotalTests: 0,
  numPassedTests: 0,
  numFailedTests: 0,
  numPendingTests: 0,
  numTodoTests: 0,
  testResults: [],
};

const file = { kind: 'file' } as const;
const title = { kind: 'title', title: 'a title', filter: '^a title$' } as const;

describe('classify', () => {
  it('kills a mutant when a covering test fails', () => {
    expect(
      classify(
        run({ report: SOME_REPORT, executed: 4, failed: 1, failure: 'expected 1 to be 2' }),
        file,
        't.test.ts',
      ),
    ).toEqual({ outcome: 'KILLED', detail: 'expected 1 to be 2' });
  });

  it('survives a mutant when every covering test passes', () => {
    expect(classify(run({ report: SOME_REPORT, executed: 4 }), file, 't.test.ts').outcome).toBe(
      'SURVIVED',
    );
  });

  it('treats a timed-out run as ERROR, never SURVIVED', () => {
    const outcome = classify(
      run({ note: 'vitest did not finish within 60000ms' }),
      file,
      't.test.ts',
    );

    expect(outcome.outcome).toBe('ERROR');
    expect(outcome.detail).toMatch(/an error is never proof/);
  });

  it('treats a suite with no executed test as ERROR', () => {
    expect(classify(run({ report: SOME_REPORT, total: 0 }), file, 't.test.ts').outcome).toBe(
      'ERROR',
    );
    expect(
      classify(run({ report: SOME_REPORT, total: 3, skipped: 3 }), file, 't.test.ts').outcome,
    ).toBe('ERROR');
  });

  it('refuses to attribute a title that matches several tests', () => {
    expect(classify(run({ report: SOME_REPORT, executed: 2 }), title, 't.test.ts').outcome).toBe(
      'ERROR',
    );
  });
});

describe('exitCode', () => {
  it('fails on ERROR in both modes', () => {
    expect(exitCode({ KILLED: 3, SURVIVED: 0, ERROR: 1 }, false)).toBe(1);
    expect(exitCode({ KILLED: 3, SURVIVED: 0, ERROR: 1 }, true)).toBe(1);
  });

  it('lets SURVIVED pass by default and fail with --fail-on-survived', () => {
    expect(exitCode({ KILLED: 1, SURVIVED: 2, ERROR: 0 }, false)).toBe(0);
    expect(exitCode({ KILLED: 1, SURVIVED: 2, ERROR: 0 }, true)).toBe(1);
  });

  it('never fails a table where every mutant was killed', () => {
    expect(exitCode({ KILLED: 5, SURVIVED: 0, ERROR: 0 }, true)).toBe(0);
  });
});
