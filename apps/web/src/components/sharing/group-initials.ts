/** The short monogram a group avatar shows: up to two word initials, or two letters for one word. */
export function groupInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const namedWords = words.filter((word) => /[a-z]/i.test(word));
  const source = namedWords.length > 0 ? namedWords : words;
  if (source.length === 1) return source[0]!.slice(0, 2).toUpperCase();
  return `${source[0]![0] ?? ''}${source[1]![0] ?? ''}`.toUpperCase();
}
