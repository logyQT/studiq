/**
 * Spelling grading compares typed text with the accepted spellings of one item. Outer whitespace
 * and letter case do not change the answer; diacritics do, because "zolc" is not the Polish word
 * "żółć". Unicode is normalised to NFC so a composed and a decomposed accent compare equal.
 */
export function normalizeSpelling(value: string): string {
  return value.normalize('NFC').trim().toLowerCase();
}

export function isSpellingCorrect(answer: string, accepted: readonly string[]): boolean {
  const normalized = normalizeSpelling(answer);
  if (!normalized) return false;
  return accepted.some((candidate) => normalizeSpelling(candidate) === normalized);
}

export type CharOpType = 'equal' | 'diacritic' | 'insert' | 'delete' | 'replace' | 'transpose';

export interface CharOp {
  type: CharOpType;
  from: string;
  to: string;
}

export type WordOpType =
  | 'word-equal'
  | 'word-diacritic'
  | 'word-similar'
  | 'word-transpose'
  | 'word-split'
  | 'word-merge'
  | 'word-insert'
  | 'word-delete'
  | 'word-replace';

export interface CharDiff {
  distance: number;
  similarity: number;
  ops: CharOp[];
}

export interface WordOp {
  type: WordOpType;
  from: string;
  to: string;
  charDiff?: CharDiff | null;
}

export type VerdictKey =
  'correct' | 'diacritics' | 'spacing' | 'word_order' | 'almost' | 'close' | 'not_close';

export type VerdictTone = 'correct' | 'amber' | 'not_close';

export interface SpellingAnalysis {
  attempt: string;
  target: string;
  distance: number;
  similarity: number;
  ops: WordOp[] | CharOp[];
  showDiff: boolean;
  verdictKey: VerdictKey;
  verdictLabel: string;
  verdictTone: VerdictTone;
}

export interface ClosestSpelling {
  answer: string;
  analysis: SpellingAnalysis;
}

const VERDICT_LABELS: Record<VerdictKey, string> = {
  correct: 'Correct',
  diacritics: 'Check accents',
  spacing: 'Check spacing',
  word_order: 'Check word order',
  almost: 'Almost there',
  close: 'Close match',
  not_close: 'Not close',
};

function cleanPhrase(value: string): string {
  return value.normalize('NFC').trim();
}

/**
 * Strips diacritics for base-letter comparison. Explicitly maps Polish 'ł'/'Ł' -> 'l' since it
 * does not decompose under NFD.
 */
export function stripDiacritics(value: string): string {
  return value
    .toLowerCase()
    .replace(/ł/g, 'l')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function subCost(left: string, right: string): number {
  if (left.toLowerCase() === right.toLowerCase()) return 0;
  if (stripDiacritics(left) === stripDiacritics(right)) return 0.25;
  return 1;
}

function initialDistanceMatrix(rows: number, cols: number): number[][] {
  return Array.from({ length: rows }, (_row, rowIndex) =>
    Array.from({ length: cols }, (_col, colIndex) =>
      rowIndex === 0 ? colIndex : colIndex === 0 ? rowIndex : 0,
    ),
  );
}

function retreatDiagonal<O>(target: O[], op: O, i: number, j: number): [number, number] {
  target.push(op);
  return [i - 1, j - 1];
}

function stepDeleteOrInsert<O>(
  target: O[],
  state: { i: number; j: number },
  dp: readonly number[][],
  epsilon: number,
  remove: (row: number) => O,
  insert: (col: number) => O,
): { i: number; j: number } {
  const { i, j } = state;
  if (i > 0 && Math.abs(dp[i]![j]! - (dp[i - 1]![j]! + 1)) < epsilon) {
    target.push(remove(i));
    return { i: i - 1, j };
  }
  target.push(insert(j));
  return { i, j: j - 1 };
}

function isCharTransposition(
  a: readonly string[],
  b: readonly string[],
  i: number,
  j: number,
): boolean {
  return (
    i > 1 &&
    j > 1 &&
    a[i - 1]!.toLowerCase() === b[j - 2]!.toLowerCase() &&
    a[i - 2]!.toLowerCase() === b[j - 1]!.toLowerCase() &&
    a[i - 1]!.toLowerCase() !== a[i - 2]!.toLowerCase()
  );
}

function isWordTransposition(
  wordsA: readonly string[],
  wordsB: readonly string[],
  i: number,
  j: number,
): boolean {
  return (
    i > 1 &&
    j > 1 &&
    wordsA[i - 1]!.toLowerCase() === wordsB[j - 2]!.toLowerCase() &&
    wordsA[i - 2]!.toLowerCase() === wordsB[j - 1]!.toLowerCase() &&
    wordsA[i - 1]!.toLowerCase() !== wordsA[i - 2]!.toLowerCase()
  );
}

/** Character-level weighted Optimal String Alignment with direct backtracking. */
function charWeightedOSA(rawA: string, rawB: string): CharDiff {
  const a = Array.from(rawA);
  const b = Array.from(rawB);
  const n = a.length;
  const m = b.length;

  const dp = initialDistanceMatrix(n + 1, m + 1);

  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      const cost = subCost(a[i - 1]!, b[j - 1]!);
      let best = Math.min(dp[i - 1]![j]! + 1, dp[i]![j - 1]! + 1, dp[i - 1]![j - 1]! + cost);

      if (isCharTransposition(a, b, i, j)) {
        best = Math.min(best, dp[i - 2]![j - 2]! + 1);
      }
      dp[i]![j] = best;
    }
  }

  const rawOps: CharOp[] = [];
  let i = n;
  let j = m;
  const EPS = 1e-9;

  while (i > 0 || j > 0) {
    if (isCharTransposition(a, b, i, j) && Math.abs(dp[i]![j]! - (dp[i - 2]![j - 2]! + 1)) < EPS) {
      rawOps.push({ type: 'transpose', from: a[i - 2]! + a[i - 1]!, to: b[j - 2]! + b[j - 1]! });
      i -= 2;
      j -= 2;
      continue;
    }

    if (i > 0 && j > 0) {
      const cost = subCost(a[i - 1]!, b[j - 1]!);
      if (Math.abs(dp[i]![j]! - (dp[i - 1]![j - 1]! + cost)) < EPS) {
        const type: CharOpType = cost === 0 ? 'equal' : cost === 0.25 ? 'diacritic' : 'replace';
        [i, j] = retreatDiagonal(rawOps, { type, from: a[i - 1]!, to: b[j - 1]! }, i, j);
        continue;
      }
    }

    ({ i, j } = stepDeleteOrInsert<CharOp>(
      rawOps,
      { i, j },
      dp,
      EPS,
      (row) => ({ type: 'delete', from: a[row - 1]!, to: '' }),
      (col) => ({ type: 'insert', from: '', to: b[col - 1]! }),
    ));
  }

  rawOps.reverse();

  const ops: CharOp[] = [];
  for (const op of rawOps) {
    const prev = ops[ops.length - 1];
    if (prev?.type === op.type && op.type !== 'transpose') {
      prev.from += op.from;
      prev.to += op.to;
    } else {
      ops.push({ ...op });
    }
  }

  const distance = Number(dp[n]![m]!.toFixed(2));
  const maxLen = Math.max(n, m, 1);
  const similarity = Math.max(0, 1 - distance / maxLen);
  return { distance, similarity, ops };
}

function tokenizeWords(value: string): string[] {
  const trimmed = value.trim();
  return trimmed ? trimmed.split(/\s+/) : [];
}

function compareWords(wordA: string, wordB: string): WordOp {
  if (wordA.toLowerCase() === wordB.toLowerCase()) {
    return { type: 'word-equal', from: wordA, to: wordB, charDiff: null };
  }
  if (stripDiacritics(wordA) === stripDiacritics(wordB)) {
    return {
      type: 'word-diacritic',
      from: wordA,
      to: wordB,
      charDiff: charWeightedOSA(wordA, wordB),
    };
  }
  const charDiff = charWeightedOSA(wordA, wordB);
  if (charDiff.similarity >= 0.55) {
    return {
      type: 'word-similar',
      from: wordA,
      to: wordB,
      charDiff,
    };
  }
  return { type: 'word-replace', from: wordA, to: wordB, charDiff: null };
}

function isSplitOrMergeMatch(singleWord: string, part1: string, part2: string): boolean {
  const combined = (part1 + part2).toLowerCase();
  const single = singleWord.toLowerCase();
  if (single === combined) return true;
  return stripDiacritics(single) === stripDiacritics(combined);
}

function wordCostOf(pair: WordOp): number {
  if (pair.type === 'word-equal') return 0;
  if (pair.type === 'word-diacritic') return 0.25;
  if (pair.type === 'word-similar') {
    return Number(((1 - pair.charDiff!.similarity) * 0.85).toFixed(4));
  }
  return 1;
}

function verdictFor(
  verdictKey: VerdictKey,
  verdictTone: VerdictTone,
): Pick<SpellingAnalysis, 'verdictKey' | 'verdictLabel' | 'verdictTone'> {
  return { verdictKey, verdictLabel: VERDICT_LABELS[verdictKey], verdictTone };
}

function analyzeNaiveChar(attempt: string, target: string, isSingleWord = false): SpellingAnalysis {
  const result = charWeightedOSA(attempt, target);
  const edits = result.ops.filter((op) => op.type !== 'equal');
  const onlyDiacritics = edits.length > 0 && edits.every((op) => op.type === 'diacritic');
  const showDiff = result.distance > 0 && (onlyDiacritics || result.similarity >= 0.52);

  if (result.distance === 0) {
    return {
      attempt,
      target,
      distance: result.distance,
      similarity: result.similarity,
      ops: result.ops,
      showDiff: false,
      ...verdictFor('correct', 'correct'),
    };
  }
  if (onlyDiacritics) {
    return {
      attempt,
      target,
      distance: result.distance,
      similarity: result.similarity,
      ops: result.ops,
      showDiff,
      ...verdictFor('diacritics', 'amber'),
    };
  }
  if (showDiff) {
    const verdict = isSingleWord
      ? result.distance <= 1.25
        ? ('almost' as const)
        : ('close' as const)
      : result.distance <= 1.0
        ? ('almost' as const)
        : ('close' as const);
    return {
      attempt,
      target,
      distance: result.distance,
      similarity: result.similarity,
      ops: result.ops,
      showDiff,
      ...verdictFor(verdict, 'amber'),
    };
  }
  return {
    attempt,
    target,
    distance: result.distance,
    similarity: result.similarity,
    ops: result.ops,
    showDiff,
    ...verdictFor('not_close', 'not_close'),
  };
}

function analyzeHierarchical(attempt: string, target: string): SpellingAnalysis {
  const wordsA = tokenizeWords(attempt);
  const wordsB = tokenizeWords(target);
  const n = wordsA.length;
  const m = wordsB.length;

  if (n <= 1 && m <= 1) return analyzeNaiveChar(attempt, target, true);

  const pairCache = new Map<string, WordOp>();
  const getPair = (i: number, j: number): WordOp => {
    const key = `${i}:${j}`;
    let pair = pairCache.get(key);
    if (!pair) {
      pair = compareWords(wordsA[i]!, wordsB[j]!);
      pairCache.set(key, pair);
    }
    return pair;
  };

  const dp = initialDistanceMatrix(n + 1, m + 1);

  const SPLIT_MERGE_COST = 0.35;
  const TRANSPOSE_COST = 0.75;

  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      const pair = getPair(i - 1, j - 1);
      let best = Math.min(
        dp[i - 1]![j]! + 1,
        dp[i]![j - 1]! + 1,
        dp[i - 1]![j - 1]! + wordCostOf(pair),
      );

      if (isWordTransposition(wordsA, wordsB, i, j)) {
        best = Math.min(best, dp[i - 2]![j - 2]! + TRANSPOSE_COST);
      }

      if (j > 1 && isSplitOrMergeMatch(wordsA[i - 1]!, wordsB[j - 2]!, wordsB[j - 1]!)) {
        best = Math.min(best, dp[i - 1]![j - 2]! + SPLIT_MERGE_COST);
      }

      if (i > 1 && isSplitOrMergeMatch(wordsB[j - 1]!, wordsA[i - 2]!, wordsA[i - 1]!)) {
        best = Math.min(best, dp[i - 2]![j - 1]! + SPLIT_MERGE_COST);
      }

      dp[i]![j] = best;
    }
  }

  const wordOps: WordOp[] = [];
  let i = n;
  let j = m;
  const EPS = 1e-6;

  while (i > 0 || j > 0) {
    if (
      i > 0 &&
      j > 1 &&
      isSplitOrMergeMatch(wordsA[i - 1]!, wordsB[j - 2]!, wordsB[j - 1]!) &&
      Math.abs(dp[i]![j]! - (dp[i - 1]![j - 2]! + SPLIT_MERGE_COST)) < EPS
    ) {
      wordOps.push({
        type: 'word-split',
        from: wordsA[i - 1]!,
        to: `${wordsB[j - 2]!} ${wordsB[j - 1]!}`,
        charDiff: null,
      });
      i -= 1;
      j -= 2;
      continue;
    }

    if (
      i > 1 &&
      j > 0 &&
      isSplitOrMergeMatch(wordsB[j - 1]!, wordsA[i - 2]!, wordsA[i - 1]!) &&
      Math.abs(dp[i]![j]! - (dp[i - 2]![j - 1]! + SPLIT_MERGE_COST)) < EPS
    ) {
      wordOps.push({
        type: 'word-merge',
        from: `${wordsA[i - 2]!} ${wordsA[i - 1]!}`,
        to: wordsB[j - 1]!,
        charDiff: null,
      });
      i -= 2;
      j -= 1;
      continue;
    }

    if (
      isWordTransposition(wordsA, wordsB, i, j) &&
      Math.abs(dp[i]![j]! - (dp[i - 2]![j - 2]! + TRANSPOSE_COST)) < EPS
    ) {
      wordOps.push({
        type: 'word-transpose',
        from: `${wordsA[i - 2]!} ${wordsA[i - 1]!}`,
        to: `${wordsB[j - 2]!} ${wordsB[j - 1]!}`,
        charDiff: null,
      });
      i -= 2;
      j -= 2;
      continue;
    }

    if (i > 0) {
      if (j > 0) {
        const pair = getPair(i - 1, j - 1);
        if (Math.abs(dp[i]![j]! - (dp[i - 1]![j - 1]! + wordCostOf(pair))) < EPS) {
          [i, j] = retreatDiagonal(wordOps, { ...pair }, i, j);
          continue;
        }
      }
    }

    ({ i, j } = stepDeleteOrInsert<WordOp>(
      wordOps,
      { i, j },
      dp,
      EPS,
      (row) => ({ type: 'word-delete', from: wordsA[row - 1]!, to: '', charDiff: null }),
      (col) => ({ type: 'word-insert', from: '', to: wordsB[col - 1]!, charDiff: null }),
    ));
  }

  wordOps.reverse();

  const distance = Number(dp[n]![m]!.toFixed(2));
  const maxWords = Math.max(n, m, 1);
  const similarity = Math.max(0, 1 - distance / maxWords);

  const edits = wordOps.filter((op) => op.type !== 'word-equal');
  const onlyDiacritics = edits.length > 0 && edits.every((op) => op.type === 'word-diacritic');
  const onlySpacing =
    edits.length > 0 && edits.every((op) => op.type === 'word-split' || op.type === 'word-merge');
  const onlyWordOrder = edits.length > 0 && edits.every((op) => op.type === 'word-transpose');
  const onlySoftEdits =
    edits.length > 0 &&
    edits.every((op) =>
      ['word-diacritic', 'word-split', 'word-merge', 'word-transpose'].includes(op.type),
    );

  const showDiff = distance > 0 && (onlySoftEdits || similarity >= 0.52);

  let verdictKey: VerdictKey = 'not_close';
  let verdictTone: VerdictTone = 'not_close';
  if (distance === 0) {
    verdictKey = 'correct';
    verdictTone = 'correct';
  } else if (onlyDiacritics) {
    verdictKey = 'diacritics';
    verdictTone = 'amber';
  } else if (onlySpacing) {
    verdictKey = 'spacing';
    verdictTone = 'amber';
  } else if (onlyWordOrder) {
    verdictKey = 'word_order';
    verdictTone = 'amber';
  } else if (showDiff) {
    verdictKey = distance <= 1.0 && edits.length <= 2 ? 'almost' : 'close';
    verdictTone = 'amber';
  }

  return {
    attempt,
    target,
    distance,
    similarity,
    ops: wordOps,
    showDiff,
    ...verdictFor(verdictKey, verdictTone),
  };
}

/** Pure deterministic spelling analysis for feedback. Never alters grading. */
export function analyzeSpelling(rawAttempt: string, rawTarget: string): SpellingAnalysis {
  const attempt = cleanPhrase(rawAttempt);
  const target = cleanPhrase(rawTarget);
  const analysis = analyzeHierarchical(attempt, target);
  if (
    analysis.verdictKey === 'correct' &&
    normalizeSpelling(attempt) !== normalizeSpelling(target)
  ) {
    const spacing = analyzeNaiveChar(attempt, target);
    return { ...spacing, showDiff: true, ...verdictFor('spacing', 'amber') };
  }
  return analysis;
}

/**
 * Nearest accepted spelling for the informational feedback card. Empty input returns `null`.
 * Similarity picks between accepted variants; the first accepted spelling wins a tie.
 */
export function closestSpelling(
  rawAttempt: string,
  accepted: readonly string[],
): ClosestSpelling | null {
  if (!cleanPhrase(rawAttempt)) return null;

  let best: ClosestSpelling | null = null;
  for (const candidate of accepted) {
    const analysis = analyzeSpelling(rawAttempt, candidate);
    if (
      best === null ||
      analysis.similarity > best.analysis.similarity ||
      (analysis.similarity === best.analysis.similarity &&
        analysis.distance < best.analysis.distance)
    ) {
      best = { answer: candidate, analysis };
    }
  }
  return best;
}
