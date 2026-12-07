/** The most characters a quiz name may have. */
export const QUIZ_NAME_MAX_LENGTH = 200;

/** "{name} {label}". A long name is cut at its end, so the label stays and the copy is valid. */
export function copiedQuizName(name: string, label = '(copy)'): string {
  // The limit counts UTF-16 units, so a cut can split a surrogate pair: drop its first half.
  const base = name.slice(0, QUIZ_NAME_MAX_LENGTH - label.length - 1);
  return `${base.replace(/[\uD800-\uDBFF]$/, '')} ${label}`;
}
