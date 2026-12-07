'use client';

import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Input,
  Label,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@studiq/ui';
import { Layers, Loader2, Plus, Users } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { useTranslations } from 'next-intl';
import { useCallback, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { GroupRowMenu } from '@/components/groups/group-row-menu';
import { ReportQuestionDialog } from '@/components/question-reports/report-question-dialog';
import { usePermission } from '@/hooks/use-permission';
import { useOrgScopedLoad } from '@/hooks/use-org-scoped-load';
import { apiDelete, apiGet, apiPost, apiPut } from '@/lib/api';
import { isArrayOf } from '@/lib/unknown-value';
import { groupDetailHref, type GroupArea, type GroupSummary } from '@/lib/group-detail';
import {
  filterGroups,
  GROUP_TEXT_CELL_CLASSES,
  GROUP_TEXT_CLASSES,
  type GroupSortKey,
  type GroupSortOrder,
  sortGroups,
} from '@/lib/group-list';
import { resolveListEmptyView } from '@/lib/list-empty-view';
import { SrLabel } from '@/components/shared/sr-label';
import { EmptyState, ErrorState, NoResultsState } from '@/components/shared/empty-state';
import { PageToolbar } from '@/components/shared/page-toolbar';
import { SortSelect } from '@/components/shared/sort-select';

interface GroupManagementScreenProps {
  area: GroupArea;
  t: ReturnType<typeof useTranslations>;
}

export function GroupManagementScreen({ area, t }: GroupManagementScreenProps) {
  // Creating a class is the one action with no row to ask about, so it reads
  // `group.manage` from `/me/permissions` — the same key the API's `POST`
  // checks (ADR-0015 §4.3). While that request is in flight the checker answers
  // `false`, so the control stays hidden until it resolves. Everything per row
  // uses the API's own `manageVia`, because a Teacher holds the keys at group
  // scope and an org-wide checker would hide the controls on classes they teach.
  const canCreate = usePermission()('group.manage');
  const router = useRouter();
  const [data, setData] = useState<GroupSummary[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [editing, setEditing] = useState<GroupSummary | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<GroupSummary | null>(null);
  const [reporting, setReporting] = useState<GroupSummary | null>(null);
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<GroupSortKey>('name');
  const [sortOrder, setSortOrder] = useState<GroupSortOrder>('asc');

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const groups: unknown = await apiGet('/api/v1/organization/groups');
      setData(isArrayOf<GroupSummary>(groups) ? groups : []);
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useOrgScopedLoad(load);

  async function handleSave(group: { name: string; description?: string | null }, id?: string) {
    try {
      if (id) {
        await apiPut<unknown>(`/api/v1/organization/groups/${id}`, group);
      } else {
        await apiPost<unknown>('/api/v1/organization/groups', group);
      }
      toast.success(id ? t('group_updated') : t('group_created'));
      setEditing(null);
      setCreating(false);
      void load();
    } catch {
      toast.error(id ? t('update_failed') : t('create_failed'));
    }
  }

  async function handleDelete(id: string) {
    try {
      await apiDelete(`/api/v1/organization/groups/${id}`);
      toast.success(t('group_deleted'));
      setDeleting(null);
      void load();
    } catch {
      toast.error(t('delete_failed'));
    }
  }

  const visible = useMemo(
    () => sortGroups(filterGroups(data ?? [], search), sortBy, sortOrder),
    [data, search, sortBy, sortOrder],
  );
  const emptyView = resolveListEmptyView({
    visibleCount: visible.length,
    query: search,
  });

  function openGroup(group: GroupSummary) {
    router.push(groupDetailHref(area, group.id));
  }

  if (loading) return <Spinner t={t} />;

  return (
    <div className="space-y-6">
      <h1 className="text-3xl font-bold tracking-tight">{t('title')}</h1>

      {/* The toolbar holds this page's only search and its only create action,
          so it stays on small screens; the shared default hides both below `sm`. */}
      <PageToolbar
        alwaysVisible
        search={{
          value: search,
          onChange: setSearch,
          placeholder: t('search_placeholder'),
          ariaLabel: t('search_placeholder'),
          clearLabel: t('clear_search'),
        }}
        actions={
          canCreate ? (
            <Dialog open={creating} onOpenChange={setCreating}>
              <DialogTrigger asChild>
                <Button>
                  <Plus className="w-4 h-4 mr-2" />
                  {t('new_group')}
                </Button>
              </DialogTrigger>
              <DialogContent aria-describedby={undefined}>
                <DialogHeader>
                  <DialogTitle>{t('create_title')}</DialogTitle>
                </DialogHeader>
                <GroupForm
                  onSave={(g) => handleSave(g)}
                  onCancel={() => setCreating(false)}
                  t={t}
                />
              </DialogContent>
            </Dialog>
          ) : null
        }
      >
        <SortSelect
          sortBy={sortBy}
          sortOrder={sortOrder}
          onChange={(nextSortBy, nextSortOrder) => {
            if (nextSortBy !== 'name' && nextSortBy !== 'members' && nextSortBy !== 'teachers') {
              return;
            }
            setSortBy(nextSortBy);
            setSortOrder(nextSortOrder === 'asc' ? 'asc' : 'desc');
          }}
          options={[
            { value: 'name:asc', label: t('sort_name_asc') },
            { value: 'name:desc', label: t('sort_name_desc') },
            { value: 'members:desc', label: t('sort_members_desc') },
            { value: 'members:asc', label: t('sort_members_asc') },
            { value: 'teachers:desc', label: t('sort_teachers_desc') },
            { value: 'teachers:asc', label: t('sort_teachers_asc') },
          ]}
        />
      </PageToolbar>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2">
            <Layers className="w-5 h-5" />
            {t('title')}
          </CardTitle>
          {!loadError && (
            <span className="text-sm text-muted-foreground" aria-live="polite">
              {t('count', { count: visible.length })}
            </span>
          )}
        </CardHeader>
        <CardContent>
          {/* Both surfaces render and CSS picks one, so a wide viewport never
              paints the stacked rows first (SSR has no `matchMedia`). */}
          <GroupMobileList
            groups={visible}
            area={area}
            loadError={loadError}
            emptyView={emptyView}
            onOpen={openGroup}
            onEdit={setEditing}
            onDelete={setDeleting}
            onReport={setReporting}
            onRetry={load}
            onClear={() => setSearch('')}
            t={t}
          />
          <Table containerClassName="hidden lg:block" className="table-fixed min-w-[40rem]">
            <TableHeader>
              <TableRow>
                <TableHead>{t('col_name')}</TableHead>
                <TableHead className="w-24 text-center">{t('col_members')}</TableHead>
                <TableHead className="w-24 text-center">{t('col_teachers')}</TableHead>
                <TableHead className="w-48 text-right">{t('col_actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((group) => (
                <TableRow key={group.id}>
                  <TableCell className={GROUP_TEXT_CELL_CLASSES}>
                    <div className="min-w-0">
                      <Link
                        href={groupDetailHref(area, group.id)}
                        className={`font-medium hover:underline ${GROUP_TEXT_CLASSES}`}
                        title={group.name}
                      >
                        {group.name}
                      </Link>
                      {group.description && (
                        <p
                          className={`text-xs text-muted-foreground ${GROUP_TEXT_CLASSES}`}
                          title={group.description}
                        >
                          {group.description}
                        </p>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="text-center">
                    <Badge variant="secondary">{group.memberCount}</Badge>
                  </TableCell>
                  <TableCell className="text-center">{group.teacherCount}</TableCell>
                  <TableCell className="text-right align-top">
                    <GroupRowMenu
                      group={group}
                      t={t}
                      onOpen={() => openGroup(group)}
                      onEdit={() => setEditing(group)}
                      onDelete={() => setDeleting(group)}
                      onReport={() => setReporting(group)}
                    />
                  </TableCell>
                </TableRow>
              ))}
              {visible.length === 0 && (
                <TableRow>
                  <TableCell colSpan={4} className="p-0">
                    <GroupListStatus
                      loadError={loadError}
                      emptyView={emptyView}
                      onRetry={load}
                      onClear={() => setSearch('')}
                      t={t}
                    />
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* The row surfaces stay mounted together, and a dialog per row would mount
          twice: Radix `hideOthers` would then hide each copy from the other. So
          every row action opens one dialog the screen owns. */}
      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>{t('edit_title')}</DialogTitle>
          </DialogHeader>
          {editing !== null && (
            <GroupForm
              key={editing.id}
              initial={editing}
              onSave={(g) => handleSave(g, editing.id)}
              onCancel={() => setEditing(null)}
              t={t}
            />
          )}
        </DialogContent>
      </Dialog>
      <Dialog open={deleting !== null} onOpenChange={(o) => !o && setDeleting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('delete_title')}</DialogTitle>
            <DialogDescription>{t('delete_desc')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(null)}>
              {t('cancel')}
            </Button>
            <Button
              variant="destructive"
              disabled={deleting === null}
              onClick={() => deleting !== null && handleDelete(deleting.id)}
            >
              {t('delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {reporting !== null && (
        <ReportQuestionDialog
          key={reporting.id}
          groupId={reporting.id}
          open
          onOpenChange={(open) => !open && setReporting(null)}
        />
      )}
    </div>
  );
}

function Spinner({ t }: { t: (key: string) => string }) {
  return (
    <div className="flex items-center justify-center h-64 text-muted-foreground">
      <Loader2 className="size-5 animate-spin mr-2" />
      {t('common_loading')}
    </div>
  );
}

type Translator = ReturnType<typeof useTranslations>;

/** What a row asks the screen for: every dialog opens from screen state. */
interface GroupRowHandlers {
  onOpen: (group: GroupSummary) => void;
  onEdit: (group: GroupSummary) => void;
  onDelete: (group: GroupSummary) => void;
  onReport: (group: GroupSummary) => void;
}

interface GroupMobileListProps
  extends
    GroupRowHandlers,
    Pick<GroupListStatusProps, 'loadError' | 'emptyView' | 'onRetry' | 'onClear'> {
  groups: GroupSummary[];
  area: GroupArea;
  t: Translator;
}

function GroupMobileList({
  groups,
  area,
  loadError,
  emptyView,
  onOpen,
  onEdit,
  onDelete,
  onReport,
  onRetry,
  onClear,
  t,
}: GroupMobileListProps) {
  return (
    <div className="lg:hidden">
      {groups.length === 0 ? (
        <GroupListStatus
          loadError={loadError}
          emptyView={emptyView}
          onRetry={onRetry}
          onClear={onClear}
          t={t}
        />
      ) : (
        <ul className="space-y-2" data-testid="group-mobile-list">
          {groups.map((group) => (
            <li
              key={group.id}
              className="relative flex min-w-0 flex-col gap-3 rounded-md border p-3"
            >
              <Link
                href={groupDetailHref(area, group.id)}
                className="absolute inset-0 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                title={group.name}
              >
                <SrLabel k="open_group" values={{ name: group.name }} />
              </Link>
              {/* The text is inert so a tap anywhere on it reaches the overlay
                  link; only the trigger sits above that link. The trigger holds
                  the card's top-right corner, level with the title line, the same
                  place the deck, topic and bank rows put it. */}
              <div className="flex min-w-0 items-start justify-between gap-2">
                <div className="pointer-events-none min-w-0 space-y-1">
                  <p className="line-clamp-2 wrap-anywhere text-sm font-medium">{group.name}</p>
                  {group.description && (
                    <p className="line-clamp-2 wrap-anywhere text-xs text-muted-foreground">
                      {group.description}
                    </p>
                  )}
                </div>
                <div className="relative z-10 -mt-2 -mr-2 shrink-0">
                  <GroupRowMenu
                    group={group}
                    t={t}
                    touch
                    onOpen={() => onOpen(group)}
                    onEdit={() => onEdit(group)}
                    onDelete={() => onDelete(group)}
                    onReport={() => onReport(group)}
                  />
                </div>
              </div>
              <p className="pointer-events-none text-xs text-muted-foreground">
                {t('member_count', { count: group.memberCount })}
                <span aria-hidden="true"> · </span>
                {t('teacher_count', { count: group.teacherCount })}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface GroupListStatusProps {
  loadError: boolean;
  emptyView: ReturnType<typeof resolveListEmptyView>;
  onRetry: () => void;
  onClear: () => void;
  t: Translator;
}

function GroupListStatus({ loadError, emptyView, onRetry, onClear, t }: GroupListStatusProps) {
  if (loadError) return <ErrorState compact onRetry={onRetry} />;
  if (emptyView.kind === 'no-results') {
    return (
      <NoResultsState
        compact
        query={emptyView.query}
        subject={t('no_results_subject')}
        onClear={onClear}
      />
    );
  }
  return <EmptyState compact icon={Users} title={t('no_groups')} />;
}

function GroupForm({
  initial,
  onSave,
  onCancel,
  t,
}: {
  initial?: GroupSummary;
  onSave: (group: { name: string; description?: string | null }) => Promise<void>;
  onCancel: () => void;
  t: (key: string) => string;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    // `required` accepts spaces, so guard the whitespace-only case here; the API
    // rejects it too, but a toast explains it instead of a generic failure.
    const trimmedName = name.trim();
    if (trimmedName.length === 0) {
      toast.error(t('name_required'));
      return;
    }
    if (trimmedName.length < 3) {
      toast.error(t('name_too_short'));
      return;
    }
    const trimmed = description.trim();
    // Edit: always send the key (null clears it). Create: omit when empty.
    await onSave({
      name: trimmedName,
      ...(initial
        ? { description: trimmed === '' ? null : trimmed }
        : trimmed
          ? { description: trimmed }
          : {}),
    });
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="space-y-2">
        <Label>{t('name_label')}</Label>
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={64} required />
      </div>
      <div className="space-y-2">
        <Label>{t('description_label')}</Label>
        <Input value={description} onChange={(e) => setDescription(e.target.value)} />
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          {t('cancel')}
        </Button>
        <Button type="submit">{initial ? t('save') : t('create')}</Button>
      </DialogFooter>
    </form>
  );
}
