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

export interface ClosestSpelling {
  answer: string;
  distance: number;
}

function codePoints(value: string): string[] {
  return Array.from(value);
}

/** Levenshtein distance between already-normalised code point arrays. */
function distanceBetween(left: readonly string[], right: readonly string[]): number {
  let previous = right.map((_, index) => index + 1);
  previous.unshift(0);
  left.forEach((leftChar, i) => {
    const current = [i + 1];
    right.forEach((rightChar, j) => {
      const deletion = previous[j + 1]! + 1;
      const insertion = current[j]! + 1;
      const substitution = previous[j]! + (leftChar === rightChar ? 0 : 1);
      current.push(Math.min(deletion, insertion, substitution));
    });
    previous = current;
  });
  return previous[right.length]!;
}

/**
 * Levenshtein distance on the same normalised text grading uses. Case and outer whitespace
 * therefore cost zero edits, and diacritics cost one.
 */
export function levenshteinDistance(left: string, right: string): number {
  return distanceBetween(codePoints(normalizeSpelling(left)), codePoints(normalizeSpelling(right)));
}

/**
 * Nearest accepted spelling for an information-only hint. Empty input returns `null`; the first
 * accepted spelling wins a tie.
 */
export function closestSpelling(
  answer: string,
  accepted: readonly string[],
): ClosestSpelling | null {
  const source = codePoints(normalizeSpelling(answer));
  if (source.length === 0) return null;

  let best: ClosestSpelling | null = null;
  for (const candidate of accepted) {
    const distance = distanceBetween(source, codePoints(normalizeSpelling(candidate)));
    if (best === null || distance < best.distance) best = { answer: candidate, distance };
  }
  return best;
}
