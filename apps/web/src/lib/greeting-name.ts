/**
 * The name a greeting uses: all words but the last, so a leading title stays with the first
 * name (#1617). No list of titles: they differ per language, and a wrong guess changes the
 * name the user chose. Thus `Dr. Emily`, with no surname, gives `Dr.`.
 */
export function greetingName(name: string): string {
  const words = name.trim().split(/\s+/);
  return words.slice(0, Math.max(1, words.length - 1)).join(' ');
}
