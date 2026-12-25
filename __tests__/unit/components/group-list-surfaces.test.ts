import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { resolveGroupListStatus } from '@/components/groups/group-management-screen';

// Both surfaces stay in the DOM and CSS picks one at `lg` — the operator's
// breakpoint for the list and the add-members picker. This suite has no
// component harness, so the switch is pinned at the source level, the same
// contract style `__tests__/unit/lib/org-scoped-list-gate.test.ts` uses.

const SOURCE = readFileSync('apps/web/src/components/groups/group-management-screen.tsx', 'utf8');
const ROW_MENU = readFileSync('apps/web/src/components/groups/group-row-menu.tsx', 'utf8');

function between(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  expect(from, `missing ${start}`).toBeGreaterThan(-1);
  const to = source.indexOf(end, from);
  expect(to, `missing ${end}`).toBeGreaterThan(from);
  return source.slice(from, to);
}

describe('groups list surfaces', () => {
  it('stacks below lg and shows the table from lg, never at md', () => {
    expect(SOURCE, 'the stacked rows are the below-lg surface').toContain(
      '<div className="lg:hidden">',
    );
    expect(SOURCE, 'the table container is the lg surface').toContain(
      'containerClassName="hidden lg:block"',
    );
    expect(SOURCE, 'the stacked rows do not switch at md').not.toMatch(/\bmd:hidden\b/);
    expect(SOURCE, 'the table does not switch at md').not.toMatch(/\bmd:block\b/);
  });

  it('renders the table in a padding-free card at lg+ with scoped headers and edge padding', () => {
    expect(SOURCE).toContain('<Card className="p-0 gap-0 hidden lg:block">');
    expect(SOURCE).not.toContain('CardContent');
    expect(SOURCE.match(/scope="col"/g) ?? [], 'every header cell carries its scope').toHaveLength(
      4,
    );
    expect(SOURCE).toContain('className="pl-4"');
    expect(SOURCE).toContain('className={`pl-4 ${GROUP_TEXT_CELL_CLASSES}`}');
    expect(SOURCE).toContain('className="w-48 pr-4 text-right"');
    expect(SOURCE).toContain('className="pr-4 text-right"');
  });

  it('renders the same row menu on both surfaces', () => {
    // One component, two call sites: the item set and the order cannot drift.
    expect(SOURCE.match(/<GroupRowMenu/g) ?? [], 'a menu on each surface').toHaveLength(2);
  });

  it('uses the shared collection header with the gated create action at every width', () => {
    const header = between(SOURCE, '<CollectionPageHeader', '<PageToolbar');

    expect(header).toContain("title={t('title')}");
    expect(header).toMatch(/trailing=\{\s*canCreate \?/);
    expect(header).toContain('<Dialog open={creating}');
    expect(header).toContain("t('new_group')");
    expect(header).not.toContain('hidden');
    expect(header).not.toContain('sm:flex');
    expect(SOURCE).not.toMatch(/text-3xl/);
    expect(SOURCE).not.toContain('MobileCreateFab');
  });

  it('removes the repeated list card title and renders no total group count', () => {
    expect(SOURCE).not.toContain('CardHeader');
    expect(SOURCE).not.toContain('CardTitle');
    expect(SOURCE).not.toContain('Layers');
    expect(SOURCE).not.toContain("t('count'");
    const toolbarEnd = SOURCE.indexOf('</PageToolbar>');
    const statusStart = SOURCE.indexOf('{listStatus !== null ?');
    expect(toolbarEnd).toBeGreaterThan(-1);
    expect(statusStart).toBeGreaterThan(toolbarEnd);
    const betweenToolbarAndStatus = SOURCE.slice(toolbarEnd, statusStart);
    expect(betweenToolbarAndStatus).not.toContain('<p');
    expect(betweenToolbarAndStatus).not.toContain('aria-live');
  });

  it('grows the toolbar search before the sort select and labels the sort control', () => {
    const toolbar = between(SOURCE, '<PageToolbar', '</PageToolbar>');

    expect(toolbar).toMatch(/\balwaysVisible\b(?!\s*=)/);
    expect(toolbar).toMatch(/\bgrowSearch\b(?!\s*=)/);
    expect(toolbar.indexOf('search={{')).toBeLessThan(toolbar.indexOf('<SortSelect'));
    expect(toolbar).not.toContain('actions=');
    expect(toolbar).toContain('triggerClassName="w-48 truncate"');
    expect(toolbar).toContain("ariaLabel={t('sort_label')}");

    const values = [
      'name:asc',
      'name:desc',
      'members:desc',
      'members:asc',
      'teachers:desc',
      'teachers:asc',
    ];
    let previous = -1;
    for (const value of values) {
      const at = toolbar.indexOf(`value: '${value}'`);
      expect(at, `sort option ${value}`).toBeGreaterThan(previous);
      previous = at;
    }
    expect(SOURCE).toContain("useState<GroupSortKey>('name')");
    expect(SOURCE).toContain("useState<GroupSortOrder>('asc')");
  });

  it('resolves one list status in precedence order outside both surfaces', () => {
    expect(
      resolveGroupListStatus({
        loading: true,
        loadError: true,
        emptyView: { kind: 'no-results', query: 'x' },
      }),
    ).toBe('loading');
    expect(
      resolveGroupListStatus({
        loading: false,
        loadError: true,
        emptyView: { kind: 'none' },
      }),
    ).toBe('error');
    expect(
      resolveGroupListStatus({
        loading: false,
        loadError: false,
        emptyView: { kind: 'no-results', query: 'x' },
      }),
    ).toBe('no-results');
    expect(
      resolveGroupListStatus({
        loading: false,
        loadError: false,
        emptyView: { kind: 'collection-empty' },
      }),
    ).toBe('empty');
    expect(
      resolveGroupListStatus({
        loading: false,
        loadError: false,
        emptyView: { kind: 'none' },
      }),
    ).toBeNull();

    expect(SOURCE.match(/<GroupListStatus\s/g) ?? [], 'one status render').toHaveLength(1);
    expect(SOURCE.indexOf('<GroupListStatus')).toBeLessThan(SOURCE.indexOf('<GroupMobileList'));
    expect(SOURCE).toContain('<output className="flex items-center justify-center h-64');
    expect(SOURCE).not.toContain('Spinner');
  });

  it('offers the create action in the empty state only when canCreate is true', () => {
    const status = between(SOURCE, 'function GroupListStatus(', 'function GroupForm(');

    expect(status).toContain('action={');
    expect(status).toContain('canCreate ? (');
    expect(status).toContain('onClick={onCreate}');
    expect(status).toContain("t('no_groups')");
    expect(status).not.toContain('description=');
  });

  it('opens the edit and delete dialogs from screen state, not from a row', () => {
    // A dialog inside a row mounts once per surface, and Radix then hides each
    // copy from the other; a `DialogTrigger` cannot be a menu item either.
    expect(SOURCE.match(/open=\{editing !== null\}/g), 'one edit dialog').toHaveLength(1);
    expect(SOURCE.match(/open=\{deleting !== null\}/g), 'one delete dialog').toHaveLength(1);
    expect(ROW_MENU, 'a row owns no dialog').not.toContain('Dialog');
  });

  it('keeps one screen-owned dialog for create, edit, delete and report', () => {
    expect(SOURCE.match(/open=\{creating\}/g), 'one create dialog').toHaveLength(1);
    expect(SOURCE.match(/open=\{editing !== null\}/g), 'one edit dialog').toHaveLength(1);
    expect(SOURCE.match(/open=\{deleting !== null\}/g), 'one delete dialog').toHaveLength(1);
    expect(SOURCE.match(/reporting !== null/g), 'one report dialog').toHaveLength(1);
  });
});
