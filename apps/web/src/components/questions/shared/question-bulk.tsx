'use client';

import type { QuestionBatchResult } from '@studiq/server/models/question-batch.model';
import type { QuestionBank } from '@studiq/server/models/question-bank.model';
import type { QuestionUsage } from '@studiq/server/models/question-usage.model';
import type { Topic } from '@studiq/server/models/topic.model';
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@studiq/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Copy, Tag, Trash2 } from 'lucide-react';
import type { useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { useAuth } from '@/components/providers/AuthProvider';
import { useBulkDeleteImpact } from '@/components/questions/shared/question-usage';
import { BulkActionBar } from '@/components/shared/bulk-action-bar';
import { DeleteConfirmDialog } from '@/components/shared/delete-confirm-dialog';
import { ScrollportBottomBar } from '@/components/shared/scrollport-bottom-bar';
import { useApiQuery } from '@/hooks/use-api';
import { useOrgs } from '@/hooks/use-orgs';
import { usePermission } from '@/hooks/use-permission';
import type { useSelection } from '@/hooks/use-selection';
import { apiPost } from '@/lib/api';
import { questionKeys } from '@/lib/query-keys';
import { type BulkBank, questionBulkAccess } from '@/lib/question-bulk-access';

type Translator = ReturnType<typeof useTranslations>;
type OpenDialog = 'delete' | 'topics' | 'copy' | null;
type TopicOperation = 'add' | 'remove';

interface QuestionBulkProps {
  bankId: string;
  /** The questions of the current page; "select all" covers these. */
  questions: Array<{ id: string; created_by: string }>;
  selection: ReturnType<typeof useSelection<string>>;
  bank: BulkBank | undefined;
  topics: Topic[];
  /** Where each listed item is used; staff only. */
  usage: Record<string, QuestionUsage>;
  t: Translator;
}

/**
 * The bulk bar and its dialogs for the question list (#1333): delete, set topics, copy to another
 * bank. The server skips what the caller may not change and says why; the toast counts both.
 */
export function QuestionBulk({
  bankId,
  questions,
  selection,
  bank: currentBank,
  topics,
  usage,
  t,
}: QuestionBulkProps) {
  const permission = usePermission();
  const { user } = useAuth();
  const selected = questions.filter((question) => selection.selectedIds.has(question.id));
  const selectedIds = selected.map((question) => question.id);
  const can = questionBulkAccess(selected, currentBank, permission, user?.id);
  const deleteDescription = useBulkDeleteImpact(
    selectedIds.map((id) => usage[id]),
    t('bulk_delete_desc'),
  );
  const queryClient = useQueryClient();
  const { activeOrg } = useOrgs();
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const [busy, setBusy] = useState(false);
  const [operation, setOperation] = useState<TopicOperation>('add');
  const [topicIds, setTopicIds] = useState<string[]>([]);
  const [targetBankId, setTargetBankId] = useState<string | null>(null);

  const { data: banksPage } = useApiQuery<{ items: QuestionBank[] }>({
    queryKey: [...questionKeys.banks.all, 'copy-targets', activeOrg?.id ?? null],
    url: '/api/v1/questions/banks?limit=100',
    enabled: dialog === 'copy',
    staleTime: 0,
  });
  // The bank the caller may write to, other than this one.
  const targets = (banksPage?.items ?? []).filter(
    (bank) =>
      bank.id !== bankId &&
      permission('question_bank.update', {
        createdBy: bank.created_by,
        orgId: bank.organization_id ?? undefined,
      }),
  );

  function close() {
    setDialog(null);
    setTopicIds([]);
    setTargetBankId(null);
  }

  async function run(action: 'delete' | 'topics' | 'copy', body: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    try {
      const result = await apiPost<QuestionBatchResult>(`/api/v1/questions/batch/${action}`, {
        ids: selectedIds,
        ...body,
      });
      if (result.done.length > 0) {
        toast.success(t(`bulk_done_${action}`, { count: result.done.length }));
      }
      if (result.skipped.length > 0) {
        toast.warning(t('bulk_skipped', { count: result.skipped.length }));
      }
      void queryClient.invalidateQueries({ queryKey: questionKeys.all });
      selection.handleClearSelection();
      close();
    } catch {
      toast.error(t('bulk_failed'));
    } finally {
      setBusy(false);
    }
  }

  function toggleTopic(id: string) {
    setTopicIds((prev) =>
      prev.includes(id) ? prev.filter((other) => other !== id) : [...prev, id],
    );
  }

  return (
    <>
      <ScrollportBottomBar>
        <BulkActionBar
          t={t}
          active={selectedIds.length > 0}
          selectedCount={selectedIds.length}
          total={questions.length}
          onSelectAll={() => selection.handleSelectAll(questions.map((question) => question.id))}
          onDeselectAll={selection.handleDeselectAll}
          onClearSelection={selection.handleClearSelection}
        >
          {can.copy && (
            <Button variant="outline" size="sm" onClick={() => setDialog('copy')}>
              <Copy className="mr-1.5 h-4 w-4" /> {t('bulk_copy')}
            </Button>
          )}
          {can.topics && (
            <Button variant="outline" size="sm" onClick={() => setDialog('topics')}>
              <Tag className="mr-1.5 h-4 w-4" /> {t('bulk_topics')}
            </Button>
          )}
          {can.delete && (
            <Button variant="destructive" size="sm" onClick={() => setDialog('delete')}>
              <Trash2 className="mr-1.5 h-4 w-4" /> {t('common_delete')}
            </Button>
          )}
        </BulkActionBar>
      </ScrollportBottomBar>

      <DeleteConfirmDialog
        open={dialog === 'delete'}
        onOpenChange={(open) => !open && close()}
        onConfirm={() => void run('delete', {})}
        title={t('bulk_delete_title', { count: selectedIds.length })}
        description={deleteDescription}
        cancelText={t('common_cancel')}
        confirmText={t('common_delete')}
      />

      <Dialog open={dialog === 'topics'} onOpenChange={(open) => !open && close()}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t('bulk_topics_title', { count: selectedIds.length })}</DialogTitle>
            <DialogDescription>{t('bulk_topics_desc')}</DialogDescription>
          </DialogHeader>
          <div className="flex gap-2">
            {(['add', 'remove'] as const).map((value) => (
              <Button
                key={value}
                variant={operation === value ? 'default' : 'outline'}
                size="sm"
                onClick={() => setOperation(value)}
              >
                {t(`bulk_topics_${value}`)}
              </Button>
            ))}
          </div>
          <div className="max-h-60 space-y-2 overflow-y-auto py-2">
            {topics.length === 0 ? (
              <p className="py-4 text-center text-sm text-muted-foreground">
                {t('bulk_topics_none')}
              </p>
            ) : (
              topics.map((topic) => (
                <label key={topic.id} className="flex items-center gap-3 rounded-lg border p-2">
                  <Checkbox
                    checked={topicIds.includes(topic.id)}
                    onCheckedChange={() => toggleTopic(topic.id)}
                  />
                  <span className="text-sm">{topic.name}</span>
                </label>
              ))
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={close}>
              {t('common_cancel')}
            </Button>
            <Button
              disabled={topicIds.length === 0 || busy}
              onClick={() => void run('topics', { operation, topicIds })}
            >
              {t('bulk_apply')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === 'copy'} onOpenChange={(open) => !open && close()}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t('bulk_copy_title', { count: selectedIds.length })}</DialogTitle>
            <DialogDescription>{t('bulk_copy_desc')}</DialogDescription>
          </DialogHeader>
          <div className="max-h-60 space-y-2 overflow-y-auto py-2">
            {targets.length === 0 ? (
              <p className="py-4 text-center text-sm text-muted-foreground">
                {t('bulk_copy_no_banks')}
              </p>
            ) : (
              targets.map((bank) => (
                <label
                  key={bank.id}
                  className={`flex w-full cursor-pointer items-center gap-3 rounded-lg border p-3 text-sm transition-colors ${
                    targetBankId === bank.id ? 'border-primary bg-primary/5' : 'hover:bg-accent'
                  }`}
                >
                  <input
                    type="radio"
                    name="copy-target-bank"
                    checked={targetBankId === bank.id}
                    onChange={() => setTargetBankId(bank.id)}
                  />
                  {bank.name}
                </label>
              ))
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={close}>
              {t('common_cancel')}
            </Button>
            <Button
              disabled={!targetBankId || busy}
              onClick={() => void run('copy', { targetBankId })}
            >
              {t('bulk_copy')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
