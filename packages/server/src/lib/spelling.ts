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

export type SpellingCloseness = 'almost' | 'close' | 'not_close';

export interface ClosestSpelling {
  answer: string;
  distance: number;
  similarity: number;
  closeness: SpellingCloseness;
}

const ALMOST_CORRECT_MAX_DISTANCE = 1;
const CLOSE_MATCH_MIN_SIMILARITY = 0.6;

function codePoints(value: string): string[] {
  return Array.from(value);
}

/**
 * Optimal string alignment distance: Levenshtein plus adjacent transposition as one edit, which
 * covers the common spelling slip "teh" -> "the".
 */
function distanceBetween(left: readonly string[], right: readonly string[]): number {
  let twoBack: number[] = [];
  let oneBack = right.map((_, index) => index + 1);
  oneBack.unshift(0);
  left.forEach((leftChar, i) => {
    const current = [i + 1];
    right.forEach((rightChar, j) => {
      const substitution = oneBack[j]! + (leftChar === rightChar ? 0 : 1);
      const deletion = oneBack[j + 1]! + 1;
      const insertion = current[j]! + 1;
      let distance = Math.min(substitution, deletion, insertion);
      if (i > 0 && j > 0 && leftChar === right[j - 1] && left[i - 1] === rightChar) {
        distance = Math.min(distance, twoBack[j - 1]! + 1);
      }
      current.push(distance);
    });
    twoBack = oneBack;
    oneBack = current;
  });
  return oneBack[right.length]!;
}

/**
 * Edit distance on the same normalised text grading uses. Case and outer whitespace therefore
 * cost zero edits, and diacritics cost one.
 */
export function damerauLevenshteinDistance(left: string, right: string): number {
  return distanceBetween(codePoints(normalizeSpelling(left)), codePoints(normalizeSpelling(right)));
}

function closenessFor(distance: number, similarity: number): SpellingCloseness {
  if (distance <= ALMOST_CORRECT_MAX_DISTANCE) return 'almost';
  if (similarity >= CLOSE_MATCH_MIN_SIMILARITY) return 'close';
  return 'not_close';
}

/**
 * Nearest accepted spelling for an information-only hint. Empty input returns `null`. Similarity
 * scales the distance by the longer word so near misses read the same for short and long words;
 * the first accepted spelling wins a tie.
 */
export function closestSpelling(
  answer: string,
  accepted: readonly string[],
): ClosestSpelling | null {
  const source = codePoints(normalizeSpelling(answer));
  if (source.length === 0) return null;

  let best: ClosestSpelling | null = null;
  for (const candidate of accepted) {
    const target = codePoints(normalizeSpelling(candidate));
    const distance = distanceBetween(source, target);
    const similarity = 1 - distance / Math.max(source.length, target.length);
    if (best === null || similarity > best.similarity) {
      best = {
        answer: candidate,
        distance,
        similarity,
        closeness: closenessFor(distance, similarity),
      };
    }
  }
  return best;
}
