import { describe, expect, it } from 'vitest';
import {
  filterGroups,
  GROUP_TEXT_CELL_CLASSES,
  GROUP_TEXT_CLASSES,
  type GroupListRow,
  sortGroups,
} from '@/lib/group-list';

function row(
  name: string,
  description: string | null,
  memberCount: number,
  teacherCount: number,
): GroupListRow {
  return { id: `id-${name}`, name, description, memberCount, teacherCount };
}

const rows: GroupListRow[] = [
  row('Matematyka', 'Algebra i geometria', 12, 2),
  row('Biologia', 'Komórki i ekologia', 10, 1),
  row('Chemia', null, 10, 3),
  row('Historia', 'Europa nowożytna', 12, 1),
];

describe('group text presentation', () => {
  it('wraps the name and description inside the card instead of widening the table', () => {
    // The table sizes its free-text column from content. `wrap-anywhere` is the
    // one wrap mode that also shrinks min-content, so a lone 65-character token
    // cannot push the page past the viewport; `line-clamp-2` caps the row height.
    expect(GROUP_TEXT_CLASSES).toContain('wrap-anywhere');
    expect(GROUP_TEXT_CLASSES).toContain('line-clamp-2');
  });

  it('overrides the shared cell no-wrap declaration', () => {
    expect(GROUP_TEXT_CELL_CLASSES).toBe('whitespace-normal');
  });
});

describe('filterGroups', () => {
  it('matches the name case-insensitively and ignores surrounding whitespace', () => {
    expect(filterGroups(rows, '  CHEM ').map((g) => g.name)).toEqual(['Chemia']);
  });

  it('matches the description as well as the name', () => {
    expect(filterGroups(rows, 'ekolog').map((g) => g.name)).toEqual(['Biologia']);
  });

  it('keeps every row for a blank query', () => {
    expect(filterGroups(rows, '   ').map((g) => g.name)).toEqual(rows.map((g) => g.name));
  });

  it('returns no rows when nothing matches', () => {
    expect(filterGroups(rows, 'fizyka')).toEqual([]);
  });
});

describe('sortGroups', () => {
  it('orders by name in both directions', () => {
    expect(sortGroups(rows, 'name', 'asc').map((g) => g.name)).toEqual([
      'Biologia',
      'Chemia',
      'Historia',
      'Matematyka',
    ]);
    expect(sortGroups(rows, 'name', 'desc').map((g) => g.name)).toEqual([
      'Matematyka',
      'Historia',
      'Chemia',
      'Biologia',
    ]);
  });

  it('orders by member count', () => {
    expect(sortGroups(rows, 'members', 'desc').map((g) => g.name)).toEqual([
      'Historia',
      'Matematyka',
      'Biologia',
      'Chemia',
    ]);
  });

  it('orders by teacher count', () => {
    expect(sortGroups(rows, 'teachers', 'desc').map((g) => g.name)).toEqual([
      'Chemia',
      'Matematyka',
      'Biologia',
      'Historia',
    ]);
  });

  it('breaks equal counts by name instead of keeping the load order', () => {
    // Ids point the other way, so only the name tie-break produces this order.
    const loaded = [
      { ...row('Zebra', null, 4, 1), id: 'a1' },
      { ...row('Ananas', null, 4, 2), id: 'z9' },
    ];
    expect(sortGroups(loaded, 'members', 'desc').map((g) => g.name)).toEqual(['Ananas', 'Zebra']);
  });

  it('does not reorder the caller array', () => {
    const loaded = [...rows];
    sortGroups(loaded, 'members', 'desc');
    expect(loaded).toEqual(rows);
  });
});
