'use client';

import { csvRecordsToQuestions, questionsToCsv } from '@studiq/server/lib/question-transfer';
import {
  IMPORT_MAX_QUESTIONS,
  TransferQuestionSchema,
  type TransferQuestion,
} from '@studiq/server/models/question-transfer.model';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
  Label,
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
import { AlertCircle, ArrowDownToLine, ArrowUpFromLine, FileUp, Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  ActionMenuItem,
  actionMenuTrigger,
  stopMenuPropagation,
} from '@/components/shared/action-menu/action-menu';
import { useApiMutation } from '@/hooks/use-api';
import { ApiError, apiPost } from '@/lib/api';
import { questionKeys } from '@/lib/query-keys';
import { download, downloadResponse } from '@/lib/download';

/**
 * The largest file the browser will read. 500 questions (the import limit) can legally hold
 * ~4 KB of text each — 255 chars of content, 255 of explanation, ten 255-char answers and ten
 * 100-char topics — and JSON escaping can double that, so a maximal file is ~4.3 MB. A 1 MB
 * cap rejected files the API accepts; 5 MB is that bound with headroom, and it is still small
 * enough to read and parse on the main thread.
 */
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const PREVIEW_ROWS = 5;
const SHOWN_PROBLEMS = 8;

/** Sample rows of the downloadable CSV template: one of every question type. */
const TEMPLATE: TransferQuestion[] = [
  {
    type: 'mcq',
    content: 'Stolica Polski to…',
    explanation: 'Warszawa jest stolicą od 1596 roku.',
    topics: ['Geografia'],
    answers: [
      { content: 'Kraków', isCorrect: false },
      { content: 'Warszawa', isCorrect: true },
      { content: 'Gdańsk', isCorrect: false },
    ],
  },
  {
    type: 'true_false',
    content: 'Wisła wpada do Morza Bałtyckiego.',
    topics: ['Geografia'],
    answers: [
      { content: 'Prawda', isCorrect: true },
      { content: 'Fałsz', isCorrect: false },
    ],
  },
  { type: 'open', content: 'Opisz, czym jest fotosynteza.', topics: [], answers: [] },
  {
    type: 'spelling',
    content: 'kot',
    topics: ['Angielski'],
    answers: [{ content: 'cat', isCorrect: true }],
  },
];

type Problem = { row: number; kind: 'type' | 'content' | 'answers' | 'correct' | 'other' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** A JSON export is either the bare array or an object with a `questions` array. */
function readQuestionsArray(value: unknown): unknown[] | undefined {
  if (Array.isArray(value)) {
    const items: unknown[] = value;
    return items;
  }
  if (isRecord(value) && Array.isArray(value.questions)) {
    const items: unknown[] = value.questions;
    return items;
  }
  return undefined;
}

/** Reads a CSV or JSON file into questions, with every row problem found on the way. */
async function readFile(
  file: File,
): Promise<{ questions: TransferQuestion[]; problems: Problem[] } | { error: 'unreadable' }> {
  const text = await file.text();
  let raw: unknown[];
  const problems: Problem[] = [];

  try {
    if (file.name.toLowerCase().endsWith('.json')) {
      const json: unknown = JSON.parse(text);
      const list = readQuestionsArray(json);
      if (!list) return { error: 'unreadable' };
      raw = list;
    } else {
      const Papa = (await import('papaparse')).default;
      const parsed = Papa.parse<Record<string, string>>(text, {
        header: true,
        skipEmptyLines: true,
        // The BOM an export starts with stays on the first header when a file is read as bytes.
        transformHeader: (h) => h.replace(/^﻿/, '').trim().toLowerCase(),
      });
      if (parsed.data.length === 0 && parsed.errors.length > 0) return { error: 'unreadable' };
      const read = csvRecordsToQuestions(parsed.data);
      raw = read.questions;
      for (const issue of read.issues) problems.push({ row: issue.row, kind: 'correct' });
    }
  } catch {
    return { error: 'unreadable' };
  }

  const questions: TransferQuestion[] = [];
  raw.forEach((item, index) => {
    const parsed = TransferQuestionSchema.safeParse(item);
    if (parsed.success) {
      questions.push(parsed.data);
      return;
    }
    const kinds = new Set<Problem['kind']>();
    for (const issue of parsed.error.issues) {
      const field = issue.path[0];
      kinds.add(field === 'type' || field === 'content' || field === 'answers' ? field : 'other');
    }
    for (const kind of kinds) problems.push({ row: index + 1, kind });
  });

  // CSV mapping problems and schema problems are found in separate passes; show them by row.
  problems.sort((a, b) => a.row - b.row);
  return { questions, problems };
}

interface QuestionImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** When set, the dialog imports into this bank and hides the target picker. */
  bankId?: string;
  /** Banks offered as import targets when `bankId` is absent. */
  banks?: Array<{ id: string; name: string }>;
}

/**
 * Reads a file, shows every row problem it found and sends nothing until the whole file is
 * clean: a partial import would leave the user guessing which rows made it. The dialog stays
 * open on failure so the same file can be fixed and loaded again.
 */
export function QuestionImportDialog({
  bankId,
  banks = [],
  open,
  onOpenChange,
}: QuestionImportDialogProps) {
  const t = useTranslations('QuestionTransfer');
  const fileInput = useRef<HTMLInputElement>(null);
  const [selectedBankId, setSelectedBankId] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [questions, setQuestions] = useState<TransferQuestion[]>([]);
  const [problems, setProblems] = useState<Problem[]>([]);
  const targetBankId = bankId ?? selectedBankId;
  const chooseBank = bankId === undefined;
  const noBanks = chooseBank && banks.length === 0;

  const importMutation = useApiMutation<
    { imported: number },
    { bankId: string; questions: TransferQuestion[] }
  >({
    mutationFn: ({ bankId: targetId, questions: rows }) =>
      apiPost<{ imported: number }>(`/api/v1/questions/banks/${targetId}/import`, {
        questions: rows,
      }),
    invalidateKeys: [questionKeys.all],
    onError: (error) => {
      toast.error(
        error instanceof ApiError && error.code === 'USAGE_LIMIT_EXCEEDED'
          ? t('limit_exceeded')
          : error instanceof ApiError && error.status === 403
            ? t('forbidden')
            : t('import_failed'),
      );
    },
  });
  const sending = importMutation.isPending;

  function resetFile() {
    setFileName(null);
    setQuestions([]);
    setProblems([]);
    if (fileInput.current) fileInput.current.value = '';
  }

  function reset() {
    setSelectedBankId('');
    resetFile();
  }

  function close(next: boolean) {
    if (sending) return;
    if (!next) reset();
    onOpenChange(next);
  }

  async function handleFile(file: File) {
    resetFile();
    if (file.size > MAX_FILE_BYTES) {
      toast.error(t('file_too_large'));
      return;
    }
    const result = await readFile(file);
    if ('error' in result) {
      toast.error(t('unreadable'));
      return;
    }
    if (result.questions.length + new Set(result.problems.map((p) => p.row)).size === 0) {
      toast.error(t('no_questions'));
      return;
    }
    if (result.questions.length > IMPORT_MAX_QUESTIONS) {
      toast.error(t('too_many', { count: result.questions.length, max: IMPORT_MAX_QUESTIONS }));
      return;
    }
    setFileName(file.name);
    setQuestions(result.questions);
    setProblems(result.problems);
  }

  async function handleImport() {
    if (!targetBankId) return;
    try {
      const result = await importMutation.mutateAsync({
        bankId: targetBankId,
        questions,
      });
      toast.success(t('imported', { count: result.imported }));
      reset();
      onOpenChange(false);
    } catch {
      // `onError` has already told the user what went wrong; the dialog stays open.
    }
  }

  const hasProblems = problems.length > 0;
  const ready = targetBankId !== '' && fileName !== null && !hasProblems && questions.length > 0;
  const typeLabel: Record<TransferQuestion['type'], string> = {
    mcq: t('type_mcq'),
    true_false: t('type_true_false'),
    open: t('type_open'),
    spelling: t('type_spelling'),
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-2xl max-h-[85vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>{t('import_title')}</DialogTitle>
          <DialogDescription>
            {t(chooseBank ? 'import_desc_choose' : 'import_desc')}
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 min-h-0 space-y-4 overflow-y-auto">
          {chooseBank && (
            <div className="space-y-2">
              <Label htmlFor="question-import-bank">{t('target_bank_label')}</Label>
              <Select
                value={selectedBankId}
                onValueChange={setSelectedBankId}
                disabled={sending || noBanks}
              >
                <SelectTrigger id="question-import-bank" aria-label={t('target_bank_label')}>
                  <SelectValue placeholder={t('target_bank_placeholder')} />
                </SelectTrigger>
                <SelectContent>
                  {banks.map((bank) => (
                    <SelectItem key={bank.id} value={bank.id}>
                      {bank.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {noBanks && <p className="text-xs text-muted-foreground">{t('no_banks_import')}</p>}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <input
              ref={fileInput}
              type="file"
              accept=".csv,.json,text/csv,application/json"
              className="sr-only"
              aria-label={t('choose_file')}
              data-testid="question-import-file"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleFile(file);
              }}
            />
            <Button variant="outline" onClick={() => fileInput.current?.click()}>
              <FileUp className="mr-2 h-4 w-4" />
              {fileName ?? t('choose_file')}
            </Button>
            <Button
              variant="link"
              className="px-0"
              onClick={() =>
                download(
                  'questions-template.csv',
                  questionsToCsv(TEMPLATE),
                  'text/csv;charset=utf-8',
                )
              }
            >
              {t('download_template')}
            </Button>
          </div>

          <p className="text-xs text-muted-foreground">{t('topics_hint')}</p>

          {fileName && ready && (
            <p className="text-sm text-muted-foreground">
              {t('ready', { count: questions.length })}
            </p>
          )}

          {hasProblems && (
            <div role="alert" className="rounded-md border border-destructive/40 p-3 text-sm">
              <p className="flex items-center gap-2 font-medium text-destructive">
                <AlertCircle className="h-4 w-4" aria-hidden="true" />
                {t('problems_title')}
              </p>
              <ul className="mt-2 list-disc space-y-1 pl-6">
                {problems.slice(0, SHOWN_PROBLEMS).map((problem) => (
                  <li key={`${problem.row}-${problem.kind}`}>
                    {t('problem_row', { row: problem.row, problem: t(`problem_${problem.kind}`) })}
                  </li>
                ))}
              </ul>
              {problems.length > SHOWN_PROBLEMS && (
                <p className="mt-2 text-muted-foreground">
                  {t('problems_more', { count: problems.length - SHOWN_PROBLEMS })}
                </p>
              )}
            </div>
          )}

          {ready && (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('col_question')}</TableHead>
                  <TableHead>{t('col_type')}</TableHead>
                  <TableHead>{t('col_answers')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {questions.slice(0, PREVIEW_ROWS).map((question, i) => (
                  <TableRow key={`${i}-${question.content}`}>
                    <TableCell className="max-w-xs truncate">{question.content}</TableCell>
                    <TableCell>{typeLabel[question.type]}</TableCell>
                    <TableCell>{question.answers.length}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => close(false)} disabled={sending}>
            {t('cancel')}
          </Button>
          <Button onClick={handleImport} disabled={!ready || sending}>
            {sending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
            {sending ? t('importing') : t('import_button')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Export (CSV / JSON) and import actions of a question bank (#652, #1803). The API gates each
 * item on its own pair: the export reads the bank (`question_bank.read`) and then needs
 * `question_bank.update` for the answer key; the import needs `question_bank.update` and
 * `question.create`. A custom role can hold one pair and not the other, so the caller computes
 * both on the bank row and each item appears only when its own pair holds.
 */
export function QuestionBankTransfer({
  bankId,
  canExport,
  canImport,
}: {
  bankId: string;
  /** `question_bank.update` on this bank; the loaded bank already proves the export's read. */
  canExport: boolean;
  /** `question_bank.update` and `question.create` on this bank, as the import checks them. */
  canImport: boolean;
}) {
  const t = useTranslations('QuestionTransfer');
  const [importOpen, setImportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);

  if (!canExport && !canImport) return null;

  // A fetch instead of a plain link: a refusal (bank too large, no access) has to be a message,
  // not a JSON document in a new tab, and the not-re-importable warning arrives in a header.
  async function handleExport(format: 'csv' | 'json') {
    setExporting(true);
    try {
      const res = await fetch(`/api/v1/questions/banks/${bankId}/export?format=${format}`);
      if (!res.ok) {
        toast.error(res.status === 422 ? t('export_too_large') : t('export_failed'));
        return;
      }
      await downloadResponse(res, `questions.${format}`);
      const skipped = Number(res.headers.get('X-Studiq-Not-Reimportable') ?? 0);
      if (skipped > 0) toast.warning(t('export_not_reimportable', { count: skipped }));
    } catch {
      toast.error(t('export_failed'));
    } finally {
      setExporting(false);
    }
  }

  return (
    <>
      <DropdownMenu>
        {actionMenuTrigger({ label: t('menu_label'), icon: ArrowDownToLine })}
        <DropdownMenuContent align="end" className="max-w-72" onClick={stopMenuPropagation}>
          {canExport && (
            <>
              <ActionMenuItem
                icon={ArrowDownToLine}
                disabled={exporting}
                onSelect={() => void handleExport('csv')}
              >
                {t('export_csv')}
              </ActionMenuItem>
              <ActionMenuItem
                icon={ArrowDownToLine}
                disabled={exporting}
                onSelect={() => void handleExport('json')}
              >
                {t('export_json')}
              </ActionMenuItem>
            </>
          )}
          {canExport && canImport && <DropdownMenuSeparator />}
          {canImport && (
            <ActionMenuItem icon={ArrowUpFromLine} onSelect={() => setImportOpen(true)}>
              {t('import_action')}
            </ActionMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      {canImport && (
        <QuestionImportDialog bankId={bankId} open={importOpen} onOpenChange={setImportOpen} />
      )}
    </>
  );
}
