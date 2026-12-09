'use client';

import {
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Progress,
  Switch,
} from '@studiq/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Check, Pencil, Target } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useApiMutation, useApiQuery } from '@/hooks/use-api';
import { apiPut } from '@/lib/api';
import { PresetNumberField } from '@/components/study/preset-number-field';
import { GOAL_PRESETS, goalProgress, MAX_GOAL, parseGoalInput } from '@/lib/goal-progress';
import { flashcardKeys } from '@/lib/query-keys';
import {
  changedSettings,
  type DailySettings,
  MAX_NEW_CARDS,
  NEW_CARDS_PRESETS,
  parseNewCardsInput,
} from '@/lib/study-settings-form';

interface GoalSettings extends DailySettings {
  reviewedToday: number;
  showRatingHints: boolean;
}

const SETTINGS_URL = '/api/v1/flashcards/practice/settings';

/**
 * Daily study settings: the goal (#656) with today's progress towards it, and the number of new
 * cards a day (#1352), with one inline editor for both. The goal is a number of cards studied
 * (every rating counts, cram sessions do not); 0 turns it off, and the same value draws the goal
 * line of the activity chart. For new cards, 0 pauses them.
 */
export function DailyGoalCard() {
  const t = useTranslations('StudyGoal');
  const queryClient = useQueryClient();
  const settingsKey = [...flashcardKeys.all, 'practice', 'settings'];

  // The headline says how much was studied today, which is exactly what changes right after a
  // session, so the shared (never-stale) settings query is refetched whenever the card mounts.
  const {
    data: settings,
    isLoading,
    isError,
    refetch,
  } = useApiQuery<GoalSettings>({
    queryKey: settingsKey,
    url: SETTINGS_URL,
    staleTime: 0,
  });

  const [editing, setEditing] = useState(false);
  // What the editor showed when it opened. A save is compared with this, not with the live
  // settings: a refetch that lands while the editor is open must not turn a field the student
  // did not touch into a change.
  const [baseline, setBaseline] = useState<DailySettings | null>(null);
  const [goalValue, setGoalValue] = useState('');
  const [newCardsValue, setNewCardsValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);

  // Focus follows the editor: into the field when it opens, back to the trigger when it closes.
  useEffect(() => {
    if (editing) inputRef.current?.focus();
    else if (wasEditing.current) triggerRef.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  const save = useApiMutation<unknown, Partial<DailySettings>>({
    mutationFn: (changes) => apiPut(SETTINGS_URL, changes),
    invalidateKeys: [settingsKey, [...flashcardKeys.all, 'stats', 'activity']],
    onError: () => toast.error(t('save_failed')),
  });

  // A switch saves at once: it is not a number to check, and the hints follow the next card.
  const saveHints = useApiMutation<unknown, boolean>({
    mutationFn: (showRatingHints) => apiPut(SETTINGS_URL, { showRatingHints }),
    invalidateKeys: [settingsKey],
    onError: () => toast.error(t('save_failed')),
  });

  const progress = goalProgress(settings?.reviewedToday ?? 0, settings?.dailyReviewGoal ?? 0);
  const parsedGoal = parseGoalInput(goalValue);
  const parsedNewCards = parseNewCardsInput(newCardsValue);

  function startEditing() {
    // Never open the editor on settings that did not load: saving them would overwrite the real
    // ones.
    if (!settings) return;
    setBaseline({
      dailyReviewGoal: settings.dailyReviewGoal,
      newCardsPerDay: settings.newCardsPerDay,
    });
    setGoalValue(String(settings.dailyReviewGoal));
    setNewCardsValue(String(settings.newCardsPerDay));
    setEditing(true);
  }

  function commit(goal: number, newCards: number) {
    if (!baseline) return;
    // Only the changed settings are sent, so one save cannot overwrite the other with a stale value.
    const changes = changedSettings(baseline, { dailyReviewGoal: goal, newCardsPerDay: newCards });
    if (Object.keys(changes).length === 0) {
      setEditing(false);
      return;
    }
    save.mutate(changes, {
      onSuccess: () => {
        toast.success(t('saved'));
        setEditing(false);
        void queryClient.invalidateQueries({ queryKey: settingsKey });
      },
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Target className="size-4 text-primary" aria-hidden="true" />
          {t('title')}
        </CardTitle>
        <CardDescription>{t('description')}</CardDescription>
        {!editing && !isLoading && !isError && (
          <CardAction>
            <Button ref={triggerRef} variant="outline" size="sm" onClick={startEditing}>
              <Pencil className="mr-1.5 size-3.5" aria-hidden="true" />
              {t('change')}
            </Button>
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="space-y-3">
        {isLoading ? (
          <div className="h-10 animate-pulse rounded-lg bg-muted" />
        ) : isError ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <span className="text-muted-foreground">{t('load_error')}</span>
            <Button variant="outline" size="sm" onClick={() => refetch()}>
              {t('retry')}
            </Button>
          </div>
        ) : editing ? (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (parsedGoal !== null && parsedNewCards !== null)
                commit(parsedGoal, parsedNewCards);
            }}
          >
            <PresetNumberField
              id="daily-goal"
              inputRef={inputRef}
              label={t('field_label')}
              hint={t('field_hint', { max: MAX_GOAL })}
              error={t('field_error', { max: MAX_GOAL })}
              value={goalValue}
              onChange={setGoalValue}
              parsed={parsedGoal}
              presets={GOAL_PRESETS}
              presetLabel={(count) => t('preset_label', { count })}
              zeroLabel={t('off')}
            />
            <PresetNumberField
              id="new-cards-per-day"
              label={t('new_cards_label')}
              hint={t('new_cards_hint', { max: MAX_NEW_CARDS })}
              error={t('new_cards_error', { max: MAX_NEW_CARDS })}
              value={newCardsValue}
              onChange={setNewCardsValue}
              parsed={parsedNewCards}
              presets={NEW_CARDS_PRESETS}
              presetLabel={(count) => t('new_cards_preset_label', { count })}
              zeroLabel={t('new_cards_pause')}
            />
            <div className="flex gap-2">
              <Button
                type="submit"
                size="sm"
                disabled={parsedGoal === null || parsedNewCards === null || save.isPending}
              >
                <Check className="mr-1.5 size-3.5" aria-hidden="true" />
                {t('save')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setEditing(false)}
                disabled={save.isPending}
              >
                {t('cancel')}
              </Button>
            </div>
          </form>
        ) : (
          <>
            {progress.enabled ? (
              <>
                <div className="flex items-center justify-between text-sm">
                  <span>
                    {progress.reached
                      ? t('reached')
                      : t('remaining', { count: progress.remaining })}
                  </span>
                  <span className="tabular-nums text-muted-foreground">
                    {t('progress', { done: progress.done, goal: progress.goal })}
                  </span>
                </div>
                <Progress
                  value={progress.percent}
                  aria-label={t('title')}
                  aria-valuetext={t('progress', { done: progress.done, goal: progress.goal })}
                />
              </>
            ) : (
              <p className="text-sm text-muted-foreground">{t('not_set')}</p>
            )}
            {settings && (
              <p className="text-sm text-muted-foreground">
                {settings.newCardsPerDay === 0
                  ? t('new_cards_paused_line')
                  : t('new_cards_line', { count: settings.newCardsPerDay })}
              </p>
            )}
            {settings && (
              <div className="flex items-center justify-between gap-3 text-sm">
                <label htmlFor="rating-hints">{t('rating_hints_label')}</label>
                <Switch
                  id="rating-hints"
                  checked={settings.showRatingHints}
                  disabled={saveHints.isPending}
                  onCheckedChange={(checked) => saveHints.mutate(checked)}
                />
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
