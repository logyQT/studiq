/** The most characters a quiz name may have. */
export const QUIZ_NAME_MAX_LENGTH = 200;

/** "{name} {label}". A long name is cut at its end, so the label stays and the copy is valid. */
export function copiedQuizName(name: string, label = '(copy)'): string {
  return `${name.slice(0, QUIZ_NAME_MAX_LENGTH - label.length - 1)} ${label}`;
}
