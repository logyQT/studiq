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
