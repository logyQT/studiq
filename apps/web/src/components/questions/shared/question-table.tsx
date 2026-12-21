'use client';

import type { Question } from '@studiq/server/models/question.model';
import type { QuestionUsage } from '@studiq/server/models/question-usage.model';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@studiq/ui';
import {
  ArrowUpDown,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Copy,
  Flag,
  Layers,
  Search,
  X,
} from 'lucide-react';
import type { useTranslations } from 'next-intl';
import {
  ActionMenu,
  ActionMenuItem,
  type ActionMenuProps,
} from '@/components/shared/action-menu/action-menu';
import { QuestionUsageBadge } from '@/components/questions/shared/question-usage';
import { NoResultsState } from '@/components/shared/empty-state';
import { isAllSelected } from '@/hooks/use-selection';
import { resolveListEmptyView } from '@/lib/list-empty-view';

interface QuestionTableProps {
  /** The current page, already searched, filtered and sorted by the server. */
  questions: Question[];
  isLoading: boolean;
  /** A page change or a filter is in flight: the previous rows stay visible, dimmed. */
  isFetching?: boolean;
  total: number;
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  /** The text in the box; it echoes every keystroke as typed. */
  search: string;
  /**
   * The search the rows answer, not the text in the box: the parent debounces, so this lags
   * `search` and the empty view must be judged by it.
   */
  appliedSearch: string;
  onSearchChange: (value: string) => void;
  typeFilter: string;
  onTypeFilterChange: (value: string) => void;
  sortBy: string;
  sortOrder: string;
  onSortChange: (sortBy: string, sortOrder: string) => void;
  onEdit: (question: Question) => void;
  onDelete: (id: string) => void;
  /** Makes a copy in the same bank and opens it in the editor (#1357). */
  onDuplicate?: (question: Question) => void;
  /** A copy is in flight: the copy item waits, so one click makes one copy. */
  duplicating?: boolean;
  /** Opens the study sheet; absent where studying is not offered. */
  onStudy?: (question: Question) => void;
  onCreateFlashcard?: (question: Question) => void;
  canUpdate: (question: Question) => boolean;
  canDelete: (question: Question) => boolean;
  /** Whether the copy item is offered: the rule of the answer key, which the copy carries. */
  canDuplicate?: (question: Question) => boolean;
  /**
   * Opens the report dialog for the row. The item shows only with this handler: a
   * row that cannot report shows no item that closes the menu and does nothing (#1792).
   */
  onReport?: (question: Question) => void;
  /** Replaces the default empty state, e.g. when the viewer cannot add questions. */
  emptyText?: string;
  /** The list failed to load: say so, never "nothing here yet, create the first one". */
  isError?: boolean;
  onRetry: () => void;
  /**
   * Row selection for the bulk bar (#1333). Without it the table has no checkbox column. "All"
   * means the rows on this page.
   */
  selection?: {
    ids: ReadonlySet<string>;
    onToggle: (id: string) => void;
    onToggleAll: (pageIds: string[]) => void;
  };
  t: ReturnType<typeof useTranslations>;
  /** Where each listed item is used; staff only. */
  usage?: Record<string, QuestionUsage>;
}

interface SortHeaderProps {
  field: string;
  label: string;
  sortBy: string;
  onToggleSort: (field: string) => void;
}

function SortHeader({ field, label, sortBy, onToggleSort }: SortHeaderProps) {
  const isActive = sortBy === field;
  return (
    <TableHead className="cursor-pointer select-none" onClick={() => onToggleSort(field)}>
      <div className="flex items-center gap-1">
        {label}
        <ArrowUpDown
          className={`h-3 w-3 ${isActive ? 'text-primary' : 'text-muted-foreground/50'}`}
        />
      </div>
    </TableHead>
  );
}

type QuestionRowMenuProps = Pick<
  QuestionTableProps,
  't' | 'onEdit' | 'onDelete' | 'onDuplicate' | 'onStudy' | 'onCreateFlashcard' | 'onReport'
> & {
  question: Question;
  duplicating: boolean;
  canUpdate: boolean;
  canDelete: boolean;
  canDuplicate: boolean;
};

/** One row's actions: the kit owns the item order, the icons and the delete rule. */
function QuestionRowMenu({
  question,
  t,
  onEdit,
  onDelete,
  onDuplicate,
  duplicating,
  onStudy,
  onCreateFlashcard,
  onReport,
  canUpdate,
  canDelete,
  canDuplicate,
}: QuestionRowMenuProps) {
  const menu: ActionMenuProps = {
    t,
    srLabel: { k: 'more_actions_question' },
    actions: [
      onStudy && (
        <ActionMenuItem key="study" icon={BookOpen} onSelect={() => onStudy(question)}>
          {t('menu_study')}
        </ActionMenuItem>
      ),
      onCreateFlashcard && (
        <ActionMenuItem key="flashcard" icon={Layers} onSelect={() => onCreateFlashcard(question)}>
          {t('menu_create_flashcard')}
        </ActionMenuItem>
      ),
      onDuplicate && canDuplicate && (
        <ActionMenuItem
          key="duplicate"
          icon={Copy}
          disabled={duplicating}
          onSelect={() => onDuplicate(question)}
        >
          {t('menu_duplicate')}
        </ActionMenuItem>
      ),
    ],
    edit: canUpdate ? { label: t('common_edit'), onSelect: () => onEdit(question) } : undefined,
    secondary: onReport && (
      <ActionMenuItem key="report" icon={Flag} onSelect={() => onReport(question)}>
        {t('menu_report')}
      </ActionMenuItem>
    ),
    deleteAction: canDelete
      ? { label: t('common_delete'), onSelect: () => onDelete(question.id) }
      : undefined,
  };

  return <ActionMenu {...menu} />;
}

export function QuestionTable({
  questions,
  isLoading,
  isFetching = false,
  total,
  page,
  pageSize,
  onPageChange,
  search,
  appliedSearch,
  onSearchChange,
  typeFilter,
  onTypeFilterChange,
  sortBy,
  sortOrder,
  onSortChange,
  onEdit,
  onDelete,
  onDuplicate,
  duplicating = false,
  onStudy,
  onCreateFlashcard,
  canUpdate,
  canDelete,
  canDuplicate,
  onReport,
  emptyText,
  isError = false,
  onRetry,
  selection,
  t,
  usage = {},
}: QuestionTableProps) {
  const columns = selection ? 6 : 5;
  const pageIds = questions.map((q) => q.id);
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  // One rule for every list (#666): a filter that hid every row says so, and never reuses the
  // "nothing here yet, create the first one" copy — not even the read-only variant of it.
  // The rows answer the parent's debounced value, not the text in the box, so the empty view is
  // judged by that value: after a reset the box clears at once and the applied search is still
  // the old one until the parent's debounce lands.
  const emptyView = resolveListEmptyView({
    visibleCount: questions.length,
    query: appliedSearch,
    activeFilters: typeFilter === 'all' ? 0 : 1,
  });

  function toggleSort(field: string) {
    if (sortBy === field) {
      onSortChange(field, sortOrder === 'asc' ? 'desc' : 'asc');
    } else {
      onSortChange(field, 'asc');
    }
  }

  function clearFilters() {
    onSearchChange('');
    onTypeFilterChange('all');
  }

  if (isLoading) {
    return (
      <Card>
        <div className="p-8 text-center text-muted-foreground">{t('common_loading')}</div>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 basis-full lg:basis-auto lg:max-w-md">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder={t('search_placeholder')}
            maxLength={100}
            className="pl-9 pr-9"
          />
          {search && (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
        <Select value={typeFilter} onValueChange={onTypeFilterChange}>
          <SelectTrigger className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t('common_all')}</SelectItem>
            <SelectItem value="mcq">{t('mcq')}</SelectItem>
            <SelectItem value="true_false">{t('true_false_label')}</SelectItem>
            <SelectItem value="open">{t('open_label')}</SelectItem>
            <SelectItem value="spelling">{t('spelling_label')}</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <Card className={`p-0 gap-0 transition-opacity ${isFetching ? 'opacity-60' : ''}`}>
        <Table>
          <TableHeader>
            <TableRow>
              {selection && (
                <TableHead className="w-10">
                  <Checkbox
                    checked={isAllSelected(pageIds, selection.ids)}
                    onCheckedChange={() => selection.onToggleAll(pageIds)}
                    aria-label={t('bulk_select_page')}
                  />
                </TableHead>
              )}
              <SortHeader
                field="content"
                label={t('question')}
                sortBy={sortBy}
                onToggleSort={toggleSort}
              />
              <SortHeader
                field="type"
                label={t('type')}
                sortBy={sortBy}
                onToggleSort={toggleSort}
              />
              <TableHead>{t('topics')}</TableHead>
              <TableHead>{t('answers')}</TableHead>
              <TableHead className="text-right">{t('actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {questions.map((q) => (
              <TableRow key={q.id} data-state={selection?.ids.has(q.id) ? 'selected' : undefined}>
                {selection && (
                  <TableCell>
                    <Checkbox
                      checked={selection.ids.has(q.id)}
                      onCheckedChange={() => selection.onToggle(q.id)}
                      aria-label={t('bulk_select_row', { question: q.content })}
                    />
                  </TableCell>
                )}
                <TableCell className="max-w-md font-medium">
                  <div className="truncate">{q.content}</div>
                  <QuestionUsageBadge usage={usage[q.id]} />
                </TableCell>
                <TableCell>
                  <Badge variant="secondary">
                    {q.type === 'mcq'
                      ? t('mcq')
                      : q.type === 'true_false'
                        ? t('true_false_label')
                        : q.type === 'spelling'
                          ? t('spelling_label')
                          : t('open_label')}
                  </Badge>
                </TableCell>
                <TableCell>
                  <div className="flex gap-1 flex-wrap">
                    {q.topics && q.topics.length > 0 ? (
                      q.topics.map((topic) => (
                        <Badge key={topic.id || topic.name} variant="outline" className="text-xs">
                          {topic.name}
                        </Badge>
                      ))
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    )}
                  </div>
                </TableCell>
                <TableCell>{q.question_answers.length}</TableCell>
                <TableCell className="text-right">
                  <div className="flex justify-end">
                    <QuestionRowMenu
                      question={q}
                      t={t}
                      onEdit={onEdit}
                      onDelete={onDelete}
                      onDuplicate={onDuplicate}
                      duplicating={duplicating}
                      onStudy={onStudy}
                      onCreateFlashcard={onCreateFlashcard}
                      onReport={onReport}
                      canUpdate={canUpdate(q)}
                      canDelete={canDelete(q)}
                      canDuplicate={canDuplicate?.(q) ?? false}
                    />
                  </div>
                </TableCell>
              </TableRow>
            ))}
            {isError && (
              // The body carries the failure whatever the rows are: React Query keeps `data`
              // when a *refetch* fails, so the table can show stale rows and still be in an
              // error state. Rendering the row here also keeps the card's shape instead of
              // ending on the header row, and keeps retry where the rows are.
              <TableRow>
                <TableCell colSpan={columns} className="text-center py-8 text-muted-foreground">
                  <div role="alert" className="flex flex-wrap items-center justify-center gap-3">
                    <span>{t('load_error')}</span>
                    <Button variant="outline" size="sm" onClick={onRetry}>
                      {t('retry')}
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            )}
            {!isError && questions.length === 0 && (
              <TableRow>
                <TableCell colSpan={columns} className="p-0">
                  {emptyView.kind === 'no-results' ? (
                    <NoResultsState
                      query={emptyView.query}
                      subject={t('no_results_subject')}
                      onClear={clearFilters}
                      compact
                    />
                  ) : (
                    <p className="py-8 text-center text-muted-foreground">
                      {emptyText ?? t('no_questions')}
                    </p>
                  )}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </Card>

      {total > 0 && (
        <nav
          className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground"
          aria-label={t('pagination')}
        >
          <span>{t('total_count', { count: total })}</span>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="icon"
              disabled={page <= 1}
              onClick={() => onPageChange(page - 1)}
              aria-label={t('previous_page')}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <span>{t('page_of', { page, pages: pageCount })}</span>
            <Button
              variant="outline"
              size="icon"
              disabled={page >= pageCount}
              onClick={() => onPageChange(page + 1)}
              aria-label={t('next_page')}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </nav>
      )}
    </div>
  );
}
