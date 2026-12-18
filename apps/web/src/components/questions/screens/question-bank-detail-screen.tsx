'use client';

import type { PaginatedQuestions, Question } from '@studiq/server/models/question.model';
import type { QuestionBank } from '@studiq/server/models/question-bank.model';
import type { Topic } from '@studiq/server/models/topic.model';
import { Button, Card, CardContent, Skeleton } from '@studiq/ui';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, ArrowLeft, Eye, Plus } from 'lucide-react';
import Link from 'next/link';
import { type useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { CreateFromQuestionDialog } from '@/components/flashcards/dialogs/create-from-question-dialog';
import { ReportQuestionDialog } from '@/components/question-reports/report-question-dialog';
import { QuestionFormDialog } from '@/components/questions/shared/question-form-dialog';
import { QuestionBulk } from '@/components/questions/shared/question-bulk';
import { QuestionTable } from '@/components/questions/shared/question-table';
import {
  QuestionUsageList,
  useDeleteImpact,
  useQuestionUsage,
} from '@/components/questions/shared/question-usage';
import { QuestionBankTransfer } from '@/components/questions/shared/question-transfer';
import { QuestionStudySheet } from '@/components/questions/study/question-study-sheet';
import { DeleteConfirmDialog } from '@/components/shared/delete-confirm-dialog';
import { EntityNotFound } from '@/components/shared/entity-not-found';
import { HeldNotice } from '@/components/shared/held-notice';
import { useApiQuery } from '@/hooks/use-api';
import { useBreadcrumbLabel } from '@/hooks/use-breadcrumbs';
import { useDebounce } from '@/hooks/use-debounce';
import { useOrgs } from '@/hooks/use-orgs';
import { isAllSelected, useSelection } from '@/hooks/use-selection';
import { usePermission } from '@/hooks/use-permission';
import { apiDelete, apiGet, apiPost, apiPut } from '@/lib/api';
import {
  fieldErrorsFromApiError,
  type QuestionFormPayload,
  type QuestionFormResult,
} from '@/lib/question-form';
import { bankAccess } from '@/lib/bank-access';
import { detailState } from '@/lib/detail-state';
import { questionKeys, topicKeys } from '@/lib/query-keys';
import { type LoadedQuestionTotal, questionPagerTotal } from '@/lib/question-list-state';
import { SrLabel } from '@/components/shared/sr-label';

const QUESTIONS_PAGE_SIZE = 25;

interface QuestionBankDetailScreenProps {
  bankId: string;
  basePath: string;
  /** What the search box starts with, e.g. from a link that points at one question. */
  initialSearch?: string;
  t: ReturnType<typeof useTranslations>;
  tForm: ReturnType<typeof useTranslations>;
}

export function QuestionBankDetailScreen({
  bankId,
  basePath,
  initialSearch = '',
  t,
  tForm,
}: QuestionBankDetailScreenProps) {
  const queryClient = useQueryClient();
  const permission = usePermission();
  const { activeOrg, isPending: orgsPending } = useOrgs();
  const [search, setSearch] = useState(initialSearch);
  const [typeFilter, setTypeFilter] = useState('all');
  const [sortBy, setSortBy] = useState('created_at');
  const [sortOrder, setSortOrder] = useState('desc');
  const [page, setPage] = useState(1);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingQuestion, setEditingQuestion] = useState<Question | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [flashcardSourceQuestion, setFlashcardSourceQuestion] = useState<Question | null>(null);
  const [studyQuestion, setStudyQuestion] = useState<Question | null>(null);
  const [reportQuestionId, setReportQuestionId] = useState<string | null>(null);
  const [duplicating, setDuplicating] = useState(false);
  const selection = useSelection<string>();

  const {
    data: bank,
    isLoading: bankLoading,
    isPending: bankPending,
    isError: bankError,
    error: bankErrorCause,
    refetch: refetchBank,
  } = useQuery({
    queryKey: questionKeys.banks.detail(bankId, activeOrg?.id ?? null),
    queryFn: () => apiGet<QuestionBank>(`/api/v1/questions/banks/${bankId}`),
    staleTime: Infinity,
  });
  const bankState = detailState({
    isLoading: bankLoading,
    isPending: bankPending,
    isError: bankError,
    error: bankErrorCause,
    hasData: bank !== undefined,
  });

  const bankResource = {
    createdBy: bank?.created_by,
    orgId: bank?.organization_id ?? undefined,
  };
  const canUpdateBank = !!bank && permission('question_bank.update', bankResource);
  const access = bankAccess(!!bank, canUpdateBank);

  // Each transfer item needs the pair its API route checks. Read is already proven here: the
  // screen loaded the bank, and the export route refuses an unreadable bank before its staff
  // check. The export then needs `question_bank.update` for the answer key; the import needs
  // `question_bank.update` and creates questions (`question.create`). A custom role can hold one
  // pair and not the other, so the trigger appears when either item would work.
  const canExport = canUpdateBank;
  const canImport = canUpdateBank && permission('question.create');

  // The bank name is the breadcrumb leaf; the raw bank UUID must never render.
  useBreadcrumbLabel(bankId, bank?.name);

  // Search, type filter, sort and paging all run on the server (#651); the typed text is
  // debounced so a request is not sent per keystroke, and the previous page stays on screen
  // while the next one loads.
  const debouncedSearch = useDebounce(search.trim(), 300);
  const listParams = {
    bankId,
    page: String(page),
    limit: String(QUESTIONS_PAGE_SIZE),
    search: debouncedSearch || undefined,
    type: typeFilter === 'all' ? undefined : typeFilter,
    sortBy,
    sortOrder,
  };
  const {
    data: questionsPage,
    isLoading: questionsLoading,
    isFetching: questionsFetching,
    isError: questionsError,
    refetch: refetchQuestions,
  } = useQuery({
    queryKey: questionKeys.list(listParams, activeOrg?.id ?? null),
    queryFn: () => {
      const query = new URLSearchParams(
        Object.entries(listParams).filter((entry): entry is [string, string] => !!entry[1]),
      );
      return apiGet<PaginatedQuestions>(`/api/v1/questions?${query}`);
    },
    placeholderData: keepPreviousData,
    staleTime: Infinity,
  });
  const questions: Question[] = questionsPage?.items ?? [];
  // React Query drops `keepPreviousData` once a query errors, so `total` would fall to 0 and take
  // the pager (and the way back to the previous page) with it. Remember the last total for this
  // bank; the banner explains the failure and the controls stay usable.
  const lastTotal = useRef<LoadedQuestionTotal | undefined>(undefined);
  useEffect(() => {
    if (questionsPage) lastTotal.current = { bankId, total: questionsPage.total };
  }, [questionsPage, bankId]);
  const total = questionPagerTotal({
    current: questionsPage?.total,
    lastLoaded: lastTotal.current,
    bankId,
  });

  // A selection belongs to the page and the filters that showed it: "select all" means this page.
  const clearSelection = selection.handleClearSelection;
  useEffect(() => {
    clearSelection();
  }, [bankId, page, debouncedSearch, typeFilter, sortBy, sortOrder, clearSelection]);

  // Land on the last page that still exists after deleting the last row of a page.
  const lastPage = Math.max(1, Math.ceil(total / QUESTIONS_PAGE_SIZE));
  if (questionsPage && page > lastPage) setPage(lastPage);

  // The confirm dialog names the row it deletes: an id alone cannot tell two questions
  // apart when the menu opens on the wrong row (#1839).
  const deletingQuestion = deleteId ? questions.find((q) => q.id === deleteId) : undefined;

  // Staff only, by the rule of the answer key; the server applies the same rule.
  const audited = [...questions, ...(editingQuestion ? [editingQuestion] : [])].filter((q) =>
    permission('question_bank.update', {
      createdBy: q.created_by,
      orgId: bank?.organization_id ?? undefined,
    }),
  );
  const usage = useQuestionUsage([...new Set(audited.map((q) => q.id))]);
  const deleteDescription = useDeleteImpact(
    deleteId ? usage[deleteId] : undefined,
    t('delete_desc'),
  );

  const { data: topicsData } = useApiQuery<{ items: Topic[] }>({
    queryKey: topicKeys.options(activeOrg?.id),
    url: '/api/v1/topics?limit=200',
    enabled: !orgsPending,
  });
  const topics = topicsData?.items ?? [];

  function invalidate() {
    // One prefix covers the paged list, the bank cards and the quiz picker, which caches the
    // list per bank and per search term.
    void queryClient.invalidateQueries({ queryKey: questionKeys.all });
  }

  async function handleSubmit(data: QuestionFormPayload): Promise<QuestionFormResult> {
    try {
      if (editingQuestion) {
        await apiPut(`/api/v1/questions/${editingQuestion.id}`, data);
        toast.success(tForm('updated'));
      } else {
        await apiPost('/api/v1/questions', data);
        toast.success(tForm('created'));
      }
    } catch (error) {
      // A 422 names the field that broke a rule (R16/R17); show it there, and keep the toast for
      // the failures that are not about this form's fields.
      const errors = fieldErrorsFromApiError(error);
      if (errors) return { saved: false, errors };
      toast.error(tForm('save_failed'));
      return { saved: false };
    }
    invalidate();
    setDialogOpen(false);
    setEditingQuestion(null);
    return { saved: true };
  }

  async function handleDelete() {
    if (!deleteId) return;
    try {
      await apiDelete(`/api/v1/questions/${deleteId}`);
      toast.success(tForm('deleted'));
      invalidate();
    } catch {
      toast.error(tForm('delete_failed'));
    }
    setDeleteId(null);
  }

  // The copy is saved first, then opened in the editor: a variant starts from the original and
  // the teacher changes what differs (#1357). A cancelled editor leaves the copy in the bank.
  async function handleDuplicate(q: Question) {
    if (duplicating) return;
    setDuplicating(true);
    try {
      const copy = await apiPost<Question>(`/api/v1/questions/${q.id}/duplicate`, {
        label: tForm('copy_label'),
      });
      invalidate();
      toast.success(tForm('duplicated'));
      setEditingQuestion(copy);
      setDialogOpen(true);
    } catch {
      toast.error(tForm('duplicate_failed'));
    } finally {
      setDuplicating(false);
    }
  }

  function openCreate() {
    setEditingQuestion(null);
    setDialogOpen(true);
  }

  function openEdit(q: Question) {
    setEditingQuestion(q);
    setDialogOpen(true);
  }

  if (bankState === 'loading') {
    return (
      <div className="space-y-6" aria-busy="true">
        <div className="flex items-center gap-4">
          <Skeleton className="h-9 w-9 rounded-md" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-8 w-64" />
            <Skeleton className="h-4 w-40" />
          </div>
        </div>
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (bankState === 'not-found') {
    return (
      <div className="space-y-6">
        <EntityNotFound
          titleKey="bank_not_found"
          descriptionKey="bank_not_found_desc"
          fallback={{ href: basePath, label: t('back_to_banks') }}
        />
      </div>
    );
  }

  if (bankState === 'error') {
    return (
      <div className="space-y-6">
        <Card>
          <CardContent role="alert" className="flex flex-col items-center gap-4 py-12 text-center">
            <AlertCircle className="h-12 w-12 text-destructive/60" aria-hidden="true" />
            <p className="text-muted-foreground">{t('bank_load_error')}</p>
            <Button variant="outline" size="sm" onClick={() => void refetchBank()}>
              {t('retry')}
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  // The bulk bar is fixed to the viewport bottom: without room below the table it covers the
  // pager, which is the control that changes the page (and so drops the selection).
  return (
    <div className={`space-y-6 ${selection.selectedIds.size > 0 ? 'pb-36' : ''}`}>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
        <div className="flex min-w-0 items-start gap-3 sm:flex-1 sm:items-center sm:gap-4">
          <Button variant="ghost" size="icon" asChild className="shrink-0">
            <Link href={basePath}>
              <ArrowLeft className="h-4 w-4" />
              <SrLabel k="back" />
            </Link>
          </Button>
          <div className="min-w-0 flex-1">
            <h2 className="text-2xl font-bold break-words">{bank?.name ?? t('title')}</h2>
            {bank?.description && (
              <p className="text-sm text-muted-foreground mt-1">{bank.description}</p>
            )}
          </div>
        </div>
        {(canExport || canImport || access.canCreateQuestion) && (
          <div
            data-slot="bank-header-actions"
            className="flex flex-wrap items-center gap-2 sm:shrink-0 sm:gap-4"
          >
            <QuestionBankTransfer bankId={bankId} canExport={canExport} canImport={canImport} />
            {access.canCreateQuestion && (
              <Button onClick={openCreate}>
                <Plus className="mr-2 h-4 w-4" /> {t('create_question')}
              </Button>
            )}
          </div>
        )}
      </div>

      <HeldNotice heldCount={bank?.heldCount ?? 0} heldUntil={bank?.heldUntil ?? null} />

      {access.readOnly && (
        <p
          role="note"
          className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm text-muted-foreground"
        >
          <Eye className="h-4 w-4 shrink-0" aria-hidden="true" />
          {t('read_only_notice')}
        </p>
      )}

      <QuestionTable
        questions={questions}
        isLoading={questionsLoading}
        isFetching={questionsFetching}
        total={total}
        page={page}
        pageSize={QUESTIONS_PAGE_SIZE}
        onPageChange={setPage}
        search={search}
        appliedSearch={debouncedSearch}
        onSearchChange={(value) => {
          setSearch(value);
          setPage(1);
        }}
        typeFilter={typeFilter}
        onTypeFilterChange={(value) => {
          setTypeFilter(value);
          setPage(1);
        }}
        sortBy={sortBy}
        sortOrder={sortOrder}
        onSortChange={(sb, so) => {
          setSortBy(sb);
          setSortOrder(so);
          setPage(1);
        }}
        onEdit={openEdit}
        onDelete={setDeleteId}
        onDuplicate={handleDuplicate}
        duplicating={duplicating}
        onStudy={setStudyQuestion}
        onCreateFlashcard={basePath.startsWith('/edu') ? setFlashcardSourceQuestion : undefined}
        canUpdate={(q) =>
          access.allowQuestionAction(
            permission('question.update', {
              createdBy: q.created_by,
              orgId: bank?.organization_id ?? undefined,
            }),
          )
        }
        canDelete={(q) =>
          access.allowQuestionAction(
            permission('question.delete', {
              createdBy: q.created_by,
              orgId: bank?.organization_id ?? undefined,
            }),
          )
        }
        // A copy carries the answer key, so it follows the rule of the key: the author, or staff
        // whose `question_bank.update` scope reaches the item. It also creates a question.
        canDuplicate={(q) =>
          access.allowQuestionAction(
            permission('question_bank.update', {
              createdBy: q.created_by,
              orgId: bank?.organization_id ?? undefined,
            }) && permission('question.create'),
          )
        }
        emptyText={access.readOnly ? t('no_questions_read_only') : undefined}
        isError={questionsError}
        onRetry={() => refetchQuestions()}
        selection={
          access.canCreateQuestion
            ? {
                ids: selection.selectedIds,
                onToggle: selection.toggleSelect,
                onToggleAll: (pageIds) =>
                  isAllSelected(pageIds, selection.selectedIds)
                    ? selection.handleDeselectAll()
                    : selection.handleSelectAll(pageIds),
              }
            : undefined
        }
        onReport={basePath.startsWith('/app') ? (q) => setReportQuestionId(q.id) : undefined}
        t={t}
        usage={usage}
      />

      <QuestionBulk
        bankId={bankId}
        selected={questions.filter((q) => selection.selectedIds.has(q.id))}
        bank={bank}
        onClearSelection={selection.handleClearSelection}
        topics={topics}
        usage={usage}
        t={t}
      />

      {reportQuestionId && (
        <ReportQuestionDialog
          questionId={reportQuestionId}
          open
          onOpenChange={(open) => {
            if (!open) setReportQuestionId(null);
          }}
        />
      )}

      <CreateFromQuestionDialog
        question={flashcardSourceQuestion}
        open={!!flashcardSourceQuestion}
        onOpenChange={(open) => {
          if (!open) setFlashcardSourceQuestion(null);
        }}
      />

      <QuestionStudySheet question={studyQuestion} onClose={() => setStudyQuestion(null)} />

      <QuestionFormDialog
        open={dialogOpen}
        onOpenChange={(open) => {
          setDialogOpen(open);
          if (!open) setEditingQuestion(null);
        }}
        initialValues={editingQuestion}
        bankId={bankId}
        topics={topics}
        onSubmit={handleSubmit}
        t={tForm}
        details={
          <QuestionUsageList usage={editingQuestion ? usage[editingQuestion.id] : undefined} />
        }
      />

      <DeleteConfirmDialog
        open={!!deleteId}
        onOpenChange={() => setDeleteId(null)}
        onConfirm={handleDelete}
        title={t('delete_title')}
        subject={deletingQuestion?.content}
        description={deleteDescription}
        cancelText={t('common_cancel')}
        confirmText={t('common_delete')}
      />
    </div>
  );
}
