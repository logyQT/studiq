'use client';

import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  DragOverlay,
  type DragStartEvent,
  PointerSensor,
  useDroppable,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  Badge,
  Button,
  Card,
  CardContent,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Textarea,
  useSidebar,
} from '@studiq/ui';
import { GripVertical, Plus, ScrollText, Trash2 } from 'lucide-react';
import { useParams, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { QuestionBrowser } from '@/app/(frontend)/edu/quizzes/[id]/edit/question-browser';
import { QuizActionMenu } from '@/components/quizzes/quiz-action-menu';
import { EntityNotFound } from '@/components/shared/entity-not-found';
import { PlanLockedCard } from '@/components/shared/plan-locked-card';
import { useApiMutation, useApiQuery } from '@/hooks/use-api';
import { useBreadcrumbLabel } from '@/hooks/use-breadcrumbs';
import { useEntitlement } from '@/hooks/use-entitlement';
import { useEntitlements } from '@/hooks/use-entitlements';
import { parsePointsInput } from '@/lib/quiz-editor';
import { apiPut } from '@/lib/api';
import { quizKeys } from '@/lib/query-keys';

interface QuizQuestion {
  question_id: string;
  order_index: number;
  points: number;
  question?: {
    id: string;
    content: string;
    type: string;
  };
}

interface QuizDetail {
  id: string;
  name: string;
  description: string | null;
  quiz_questions: QuizQuestion[];
}

interface BrowseQuestion {
  id: string;
  content: string;
  type: string;
}

interface SaveData {
  name: string;
  description: string | null;
  questions: QuizQuestion[];
}

function isBrowseQuestion(value: unknown): value is BrowseQuestion {
  return (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    typeof value.id === 'string' &&
    'content' in value &&
    typeof value.content === 'string' &&
    'type' in value &&
    typeof value.type === 'string'
  );
}

function PointsInput({
  value,
  label,
  onChange,
}: {
  value: number;
  label: string;
  onChange: (points: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  return (
    <Input
      type="number"
      inputMode="numeric"
      min={0}
      step={1}
      value={draft}
      aria-label={label}
      className="h-8 w-16 shrink-0 text-right"
      onChange={(event) => {
        const raw = event.target.value;
        setDraft(raw);
        const next = parsePointsInput(raw);
        if (next !== null && next !== value) onChange(next);
      }}
      onBlur={() => setDraft(String(value))}
    />
  );
}

const QUIZ_EMPTY_DROPZONE_ID = 'quiz-empty-dropzone';

function SortableQuestion({
  question,
  index,
  onRemove,
  onPointsChange,
  pointsLabel,
}: {
  question: QuizQuestion;
  index: number;
  onRemove: (id: string) => void;
  onPointsChange: (id: string, points: number) => void;
  pointsLabel: string;
}) {
  const t = useTranslations('EduQuizEditPage');
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: question.question_id,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className="rounded-lg border p-3 flex items-start gap-3 bg-card"
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        className="mt-1 cursor-grab active:cursor-grabbing text-muted-foreground hover:text-foreground"
      >
        <GripVertical className="w-4 h-4" />
      </button>
      <div className="flex-1 min-w-0">
        <p className="text-sm">
          <span className="font-medium text-muted-foreground mr-2">{index + 1}.</span>
          {question.question?.content ?? question.question_id}
        </p>
        {question.question && (
          <Badge variant="outline" className="mt-1 text-xs">
            {question.question.type.replace('_', ' ')}
          </Badge>
        )}
      </div>
      <div className="flex items-center gap-1 shrink-0">
        <PointsInput
          value={question.points}
          label={pointsLabel}
          onChange={(points) => onPointsChange(question.question_id, points)}
        />
        <span className="text-sm text-muted-foreground">
          {t('points_unit', { points: question.points })}
        </span>
      </div>
      <button
        type="button"
        onClick={() => onRemove(question.question_id)}
        className="text-muted-foreground hover:text-destructive"
      >
        <Trash2 className="w-4 h-4" />
      </button>
    </div>
  );
}

/**
 * Drop target for the empty state. It must live *inside* `<DndContext>`: a
 * `useDroppable` call in `EditQuizClient` would sit above the provider and never
 * register, which is exactly why dropping the first question was a silent no-op.
 */
function EmptyQuizDropzone({ label, description }: { label: string; description: string }) {
  const { setNodeRef, isOver } = useDroppable({ id: QUIZ_EMPTY_DROPZONE_ID });

  return (
    <div
      ref={setNodeRef}
      className={`flex flex-col items-center justify-center py-12 text-center rounded-lg border-2 border-dashed transition-colors ${
        isOver ? 'border-primary bg-primary/5' : 'border-transparent'
      }`}
    >
      <ScrollText className="h-12 w-12 text-muted-foreground mb-4" />
      <p className="text-muted-foreground">{label}</p>
      <p className="text-sm text-muted-foreground">{description}</p>
    </div>
  );
}

export function EditQuizClient() {
  const t = useTranslations('EduQuizEditPage');
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [questions, setQuestions] = useState<QuizQuestion[]>([]);
  const [browseOpen, setBrowseOpen] = useState(false);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);

  const { open: sidebarOpen, isMobile } = useSidebar();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }));

  const [activeDragItem, setActiveDragItem] = useState<BrowseQuestion | QuizQuestion | null>(null);

  const nameRef = useRef(name);
  const descRef = useRef(description);
  const questionsRef = useRef(questions);
  nameRef.current = name;
  descRef.current = description;
  questionsRef.current = questions;

  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const isSaving = useRef(false);
  const initialLoaded = useRef(false);

  const { data: quiz, isLoading } = useApiQuery<QuizDetail>({
    queryKey: quizKeys.detail(id),
    url: `/api/v1/teacher/quizzes/${id}`,
  });

  // Editing a saved quiz is a `quiz.templates` write (phase 5d): unentitled,
  // the plan card replaces the editor (the quiz read behind it stays open).
  // While the features query is in flight the check is provisional, so the
  // pending state shares the loading skeleton and an entitled teacher never
  // flashes the locked card.
  const canTemplates = useEntitlement()('quiz.templates');
  const { isPending: entitlementsPending } = useEntitlements();

  // The quiz name is the breadcrumb label; the raw quiz UUID must never render.
  useBreadcrumbLabel(id, quiz?.name);

  useEffect(() => {
    if (quiz && !initialLoaded.current) {
      initialLoaded.current = true;
      setName(quiz.name);
      setDescription(quiz.description ?? '');
      setQuestions(quiz.quiz_questions.toSorted((a, b) => a.order_index - b.order_index));
    }
  }, [quiz]);

  const saveMutation = useApiMutation<QuizDetail, SaveData>({
    mutationFn: async (data) =>
      apiPut<QuizDetail>(`/api/v1/teacher/quizzes/${id}/bulk`, {
        name: data.name,
        description: data.description ?? null,
        questions: data.questions.map((q) => ({
          question_id: q.question_id,
          order_index: q.order_index,
          points: q.points,
        })),
      }),
    invalidateKeys: [quizKeys.all],
    networkMode: 'always',
  });

  const triggerAutoSave = () => {
    setHasUnsavedChanges(true);
    if (isSaving.current) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);

    const persist = async () => {
      if (isSaving.current) return;
      isSaving.current = true;
      try {
        await saveMutation.mutateAsync({
          name: nameRef.current,
          description: descRef.current,
          questions: questionsRef.current,
        });
        setHasUnsavedChanges(false);
        toast.success(t('saved'));
      } catch {
        toast.error(t('auto_save_failed'));
      } finally {
        isSaving.current = false;
      }
    };

    saveTimer.current = setTimeout(() => {
      void persist();
    }, 5000);
  };

  const handleSave = async () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    try {
      await saveMutation.mutateAsync({ name, description, questions });
      setHasUnsavedChanges(false);
      toast.success(t('saved'));
    } catch {
      toast.error(t('save_failed'));
    }
  };

  useEffect(() => {
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
    };
  }, []);

  const handleRemove = (questionId: string) => {
    setQuestions((prev) => prev.filter((q) => q.question_id !== questionId));
    triggerAutoSave();
  };

  const handlePointsChange = (questionId: string, points: number) => {
    setQuestions((prev) => prev.map((q) => (q.question_id === questionId ? { ...q, points } : q)));
    triggerAutoSave();
  };

  const handleBrowseAdd = (selectedQuestions: BrowseQuestion[]) => {
    if (selectedQuestions.length === 0) return;
    const maxIndex = questions.reduce((max, q) => Math.max(max, q.order_index), -1);
    const optimistic: QuizQuestion[] = selectedQuestions.map((q, i) => ({
      question_id: q.id,
      order_index: maxIndex + 1 + i,
      points: 1,
      question: { id: q.id, content: q.content, type: q.type },
    }));
    setQuestions((prev) => [...prev, ...optimistic]);
    setBrowseOpen(false);
    triggerAutoSave();
  };

  const handleDragStart = (event: DragStartEvent) => {
    if (event.active.data.current?.source === 'browser') {
      const question: unknown = event.active.data.current.question;
      if (isBrowseQuestion(question)) setActiveDragItem(question);
    } else {
      const q = questions.find((qq) => qq.question_id === event.active.id);
      if (q) setActiveDragItem(q);
    }
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over) {
      setActiveDragItem(null);
      return;
    }

    if (active.data.current?.source === 'browser') {
      const dragged: unknown = active.data.current.question;
      if (!isBrowseQuestion(dragged)) {
        setActiveDragItem(null);
        return;
      }
      setQuestions((prev) => {
        const overIndex = prev.findIndex((q) => q.question_id === over.id);
        // Empty quiz → the only droppable is the placeholder → append (= index 0).
        const insertIndex =
          over.id === QUIZ_EMPTY_DROPZONE_ID || overIndex < 0 ? prev.length : overIndex;
        const next = [...prev];
        next.splice(insertIndex, 0, {
          question_id: dragged.id,
          order_index: insertIndex,
          points: 1,
          question: { id: dragged.id, content: dragged.content, type: dragged.type },
        });
        next.forEach((q, i) => {
          q.order_index = i;
        });
        return next;
      });
      triggerAutoSave();
      setActiveDragItem(null);
      return;
    }

    if (active.id === over.id) {
      setActiveDragItem(null);
      return;
    }

    setQuestions((prev) => {
      const oldIndex = prev.findIndex((q) => q.question_id === active.id);
      const newIndex = prev.findIndex((q) => q.question_id === over.id);
      if (oldIndex < 0 || newIndex < 0) return prev;
      const next = [...prev];
      const [moved] = next.splice(oldIndex, 1);
      if (moved === undefined) return prev;
      next.splice(newIndex, 0, moved);
      next.forEach((q, i) => {
        q.order_index = i;
      });
      return next;
    });
    triggerAutoSave();
    setActiveDragItem(null);
  };

  const existingIds = new Set(questions.map((q) => q.question_id));

  if (isLoading || entitlementsPending) {
    return (
      <div className="p-6 max-w-3xl mx-auto space-y-4">
        <div className="h-8 w-48 bg-muted animate-pulse rounded" />
        <div className="h-64 bg-muted animate-pulse rounded-lg" />
      </div>
    );
  }

  if (!quiz) {
    return (
      <div className="space-y-6">
        <EntityNotFound
          titleKey="quiz_not_found"
          descriptionKey="quiz_not_found_desc"
          fallback={{ href: '/edu/quizzes', label: t('back_to_quizzes') }}
        />
      </div>
    );
  }

  if (!canTemplates) {
    return (
      <div className="px-6 pb-20 max-w-7xl mx-auto">
        <h1 className="text-2xl font-bold tracking-tight mb-6">{t('title')}</h1>
        <PlanLockedCard
          title={t('locked_title')}
          description={t('locked_desc')}
          cta={t('locked_cta')}
        />
      </div>
    );
  }

  const totalPoints = questions.reduce((sum, q) => sum + q.points, 0);

  return (
    <>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onDragCancel={() => setActiveDragItem(null)}
      >
        <div className="px-6 pb-20 max-w-7xl mx-auto scrollbar-gutter-stable">
          <div className="mb-6 flex items-start justify-between gap-4">
            <div className="min-w-0">
              <h1 className="text-2xl font-bold tracking-tight break-words">
                {name || t('title')}
              </h1>
              {description && (
                <p className="mt-1 text-sm text-muted-foreground line-clamp-2">{description}</p>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <QuizActionMenu
                quiz={{ id, name, description }}
                unsaved={hasUnsavedChanges}
                canDelete={canTemplates}
                onUpdated={(change) => {
                  if (change.name !== undefined) setName(change.name);
                  if (change.description !== undefined) setDescription(change.description);
                }}
                onDeleted={() => router.push('/edu/quizzes')}
              />
            </div>
          </div>

          <div className="flex flex-col gap-6 lg:flex-row">
            <div className="flex-1 space-y-6 min-w-0">
              <Card>
                <CardContent className="space-y-4 pt-6">
                  <div className="space-y-2">
                    <Label htmlFor="name">{t('name_label')}</Label>
                    <Input
                      id="name"
                      value={name}
                      onChange={(e) => {
                        setName(e.target.value);
                        triggerAutoSave();
                      }}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="description">{t('description_label')}</Label>
                    <Textarea
                      id="description"
                      value={description}
                      onChange={(e) => {
                        setDescription(e.target.value);
                        triggerAutoSave();
                      }}
                      rows={2}
                    />
                  </div>
                </CardContent>
              </Card>

              <Button
                variant="outline"
                size="sm"
                className="lg:hidden"
                onClick={() => setBrowseOpen(true)}
              >
                <Plus className="w-4 h-4 mr-1" /> {t('add_questions')}
              </Button>

              <SortableContext
                items={questions.map((q) => q.question_id)}
                strategy={verticalListSortingStrategy}
              >
                <div className="space-y-2">
                  {questions.map((q, i) => (
                    <SortableQuestion
                      key={q.question_id}
                      question={q}
                      index={i}
                      onRemove={handleRemove}
                      onPointsChange={handlePointsChange}
                      pointsLabel={t('points_label', { index: i + 1 })}
                    />
                  ))}
                </div>
              </SortableContext>

              {questions.length === 0 && (
                <EmptyQuizDropzone label={t('no_questions')} description={t('no_questions_desc')} />
              )}
            </div>

            <Card className="hidden lg:block w-96 shrink-0 sticky top-6 self-start">
              <CardContent className="pt-6">
                <h3 className="font-medium mb-4">{t('add_questions')}</h3>
                <QuestionBrowser existingIds={existingIds} onAdd={handleBrowseAdd} draggable />
              </CardContent>
            </Card>
          </div>
        </div>
        <DragOverlay>
          {activeDragItem ? (
            <div className="rounded-lg border p-3 flex items-start gap-3 bg-card shadow-lg">
              <button
                type="button"
                className="mt-1 cursor-grab active:cursor-grabbing text-muted-foreground hover:text-foreground"
              >
                <GripVertical className="w-4 h-4" />
              </button>
              <div className="flex-1 min-w-0">
                <p className="text-sm">
                  {'content' in activeDragItem
                    ? activeDragItem.content
                    : (activeDragItem.question?.content ?? activeDragItem.question_id)}
                </p>
                <Badge variant="outline" className="mt-1 text-xs">
                  {'content' in activeDragItem
                    ? activeDragItem.type.replace('_', ' ')
                    : (activeDragItem.question?.type.replace('_', ' ') ?? '')}
                </Badge>
              </div>
              {!('content' in activeDragItem) && (
                <>
                  <span className="text-sm text-muted-foreground shrink-0">
                    {t('points_short', { points: activeDragItem.points })}
                  </span>
                  <button type="button" className="text-muted-foreground">
                    <Trash2 className="w-4 h-4" />
                  </button>
                </>
              )}
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>

      <div
        className="fixed bottom-0 right-0 z-[5] border-t bg-background/95 backdrop-blur supports-backdrop-filter:bg-background/60 transition-[left] duration-[140ms]"
        style={{ left: isMobile ? 0 : `var(--sidebar-${sidebarOpen ? 'width' : 'width-icon'})` }}
      >
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-3">
          <div className="flex items-center gap-3">
            <span className="text-sm text-muted-foreground">
              {t('questions_count', { count: questions.length })} · {t('total_points')}:{' '}
              {totalPoints}
            </span>
            {hasUnsavedChanges && (
              <span className="text-sm text-amber-600 flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-600 inline-block shrink-0" />
                {t('unsaved')}
              </span>
            )}
          </div>
          <Button variant="default" size="sm" onClick={handleSave}>
            {t('save')}
          </Button>
        </div>
      </div>

      <Dialog open={browseOpen} onOpenChange={setBrowseOpen}>
        <DialogContent
          aria-describedby={undefined}
          className="max-w-2xl max-h-[80vh] overflow-y-auto"
        >
          <DialogHeader>
            <DialogTitle>{t('add_questions')}</DialogTitle>
          </DialogHeader>
          <QuestionBrowser existingIds={existingIds} onAdd={handleBrowseAdd} />
        </DialogContent>
      </Dialog>
    </>
  );
}
