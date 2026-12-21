'use client';

import { buildScopedPaletteCss, generatePalette, type BrandingSeeds } from '@studiq/palette';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
  Progress,
} from '@studiq/ui';
import { useTranslations } from 'next-intl';
import { useMemo, useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

const SCREENS = [
  'dashboard',
  'quiz',
  'flashcards',
  'stats',
  'assignments',
  'members',
  'settings',
] as const;
type Screen = (typeof SCREENS)[number];

function ScreenShell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className="size-4 rounded-[4px] bg-primary" />
          <span className="text-xs font-semibold">{title}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <span aria-hidden="true" className="h-1.5 w-7 rounded-full bg-muted" />
          <span aria-hidden="true" className="h-1.5 w-7 rounded-full bg-muted" />
          <span aria-hidden="true" className="size-4 rounded-full bg-signal" />
        </div>
      </div>
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  );
}

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <Card>
      <CardContent className="p-3">
        <p className="text-[0.65rem] text-muted-foreground">{label}</p>
        <p className="text-base font-semibold">{value}</p>
      </CardContent>
    </Card>
  );
}

export function BrandingPreview({ seeds }: { seeds: BrandingSeeds }) {
  const t = useTranslations('ManageSettingsPage');
  const p = useTranslations('BrandingPreview');
  const [screen, setScreen] = useState<Screen>('dashboard');
  const [mode, setMode] = useState<'light' | 'dark'>('light');

  const result = useMemo(() => generatePalette(seeds), [seeds]);
  const palette = result.ok ? result.palette : null;
  const css = palette ? buildScopedPaletteCss(palette, '.brand-preview') : '';

  const screenLabel: Record<Screen, string> = {
    dashboard: t('preview_screen_dashboard'),
    quiz: t('preview_screen_quiz'),
    flashcards: t('preview_screen_flashcards'),
    stats: t('preview_screen_stats'),
    assignments: t('preview_screen_assignments'),
    members: t('preview_screen_members'),
    settings: t('preview_screen_settings'),
  };

  function renderScreen(current: Screen): ReactNode {
    switch (current) {
      case 'dashboard':
        return (
          <ScreenShell title={screenLabel.dashboard}>
            <div className="flex h-full flex-col gap-3">
              <p className="text-sm font-semibold">{p('greeting')}</p>
              <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-card p-3">
                <div className="space-y-1">
                  <p className="text-xs font-medium">{p('continue_learning')}</p>
                  <Progress value={62} className="h-1.5 w-32" />
                  <p className="text-[0.65rem] text-muted-foreground">{p('reviews_today')}: 14</p>
                </div>
                <Button size="sm">{p('start_quiz')}</Button>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <MiniStat label={p('reviews_today')} value="14" />
                <MiniStat label={p('accuracy')} value="86%" />
                <MiniStat label={p('study_time')} value="2h 10m" />
              </div>
            </div>
          </ScreenShell>
        );
      case 'quiz':
        return (
          <ScreenShell title={screenLabel.quiz}>
            <div className="mx-auto flex h-full max-w-md flex-col gap-3">
              <div className="flex items-center justify-between text-[0.68rem] text-muted-foreground">
                <span>{p('question_counter')}</span>
                <span>30%</span>
              </div>
              <Progress value={30} className="h-1.5" />
              <p className="text-sm font-semibold">{p('quiz_question')}</p>
              <div className="space-y-1.5">
                <div className="rounded-md border-2 border-primary bg-primary/10 px-3 py-2 text-xs font-medium">
                  {p('answer_a')}
                </div>
                <div className="rounded-md border border-border px-3 py-2 text-xs">
                  {p('answer_b')}
                </div>
                <div className="rounded-md border border-border px-3 py-2 text-xs">
                  {p('answer_c')}
                </div>
              </div>
              <div className="mt-auto flex justify-end">
                <Button size="sm">{p('next_question')}</Button>
              </div>
            </div>
          </ScreenShell>
        );
      case 'flashcards':
        return (
          <ScreenShell title={screenLabel.flashcards}>
            <div className="flex h-full flex-col items-center justify-center gap-3">
              <Card className="w-full max-w-sm">
                <CardHeader className="p-4">
                  <CardTitle className="text-sm">{p('flashcard_question')}</CardTitle>
                </CardHeader>
                <CardContent className="border-t border-border p-4">
                  <p className="text-xs text-muted-foreground">{p('flashcard_answer')}</p>
                </CardContent>
              </Card>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline">
                  {p('again')}
                </Button>
                <Button size="sm">{p('good')}</Button>
              </div>
            </div>
          </ScreenShell>
        );
      case 'stats':
        return (
          <ScreenShell title={screenLabel.stats}>
            <div className="flex h-full flex-col gap-3">
              <div className="grid grid-cols-3 gap-2">
                <MiniStat label={p('reviews_today')} value="128" />
                <MiniStat label={p('accuracy')} value="86%" />
                <MiniStat label={p('quiz_average')} value="78%" />
              </div>
              <Card className="flex-1">
                <CardContent className="flex h-full items-end gap-2 p-4">
                  {[
                    ['bg-chart-1', 'h-10'],
                    ['bg-chart-2', 'h-16'],
                    ['bg-chart-3', 'h-12'],
                    ['bg-chart-4', 'h-20'],
                    ['bg-chart-5', 'h-14'],
                    ['bg-chart-6', 'h-8'],
                  ].map(([color, height], index) => (
                    <div key={index} className="flex flex-1 flex-col items-center gap-1">
                      <div className={cn('w-full rounded-t-sm', color, height)} />
                      <span className="text-[0.6rem] text-muted-foreground">{index + 1}</span>
                    </div>
                  ))}
                </CardContent>
              </Card>
            </div>
          </ScreenShell>
        );
      case 'assignments':
        return (
          <ScreenShell title={screenLabel.assignments}>
            <div className="space-y-2">
              <p className="text-xs font-semibold">{p('assignments_due')}</p>
              {[
                { title: p('assignment_1'), status: p('status_open'), done: false },
                { title: p('assignment_2'), status: p('status_done'), done: true },
              ].map((item) => (
                <div
                  key={item.title}
                  className="flex items-center justify-between gap-2 rounded-md border border-border bg-card px-3 py-2"
                >
                  <span className="text-xs font-medium">{item.title}</span>
                  <Badge variant={item.done ? 'secondary' : 'default'}>{item.status}</Badge>
                </div>
              ))}
            </div>
          </ScreenShell>
        );
      case 'members':
        return (
          <ScreenShell title={screenLabel.members}>
            <div className="overflow-hidden rounded-md border border-border bg-card">
              <div className="grid grid-cols-3 gap-2 border-b border-border bg-muted px-3 py-2 text-[0.65rem] font-medium text-muted-foreground">
                <span>{p('member_name')}</span>
                <span>{p('member_role')}</span>
                <span>{p('member_status')}</span>
              </div>
              {[
                { name: 'Ola Nowak', role: p('role_admin'), active: true },
                { name: 'Jan Kowalski', role: p('role_member'), active: false },
                { name: 'Ewa Zielińska', role: p('role_member'), active: true },
              ].map((row) => (
                <div
                  key={row.name}
                  className="grid grid-cols-3 items-center gap-2 border-b border-border px-3 py-2 text-xs last:border-b-0"
                >
                  <span className="font-medium">{row.name}</span>
                  <span className="text-muted-foreground">{row.role}</span>
                  <span>
                    <Badge variant={row.active ? 'default' : 'outline'}>
                      {row.active ? p('status_active') : p('status_open')}
                    </Badge>
                  </span>
                </div>
              ))}
            </div>
          </ScreenShell>
        );
      case 'settings':
        return (
          <ScreenShell title={screenLabel.settings}>
            <div className="mx-auto max-w-sm space-y-3">
              <div className="space-y-1.5">
                <p className="text-xs font-medium">{p('brand_primary')}</p>
                <Input
                  value={palette?.lightHex.primary ?? '#1244CB'}
                  readOnly
                  className="h-8 text-xs"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1.5">
                  <p className="text-xs font-medium">{p('brand_background')}</p>
                  <Input
                    value={palette?.lightHex.background ?? '#FAF5EB'}
                    readOnly
                    className="h-8 text-xs"
                  />
                </div>
                <div className="space-y-1.5">
                  <p className="text-xs font-medium">{p('brand_accent')}</p>
                  <Input
                    value={palette?.lightHex.signal ?? '#C1EC16'}
                    readOnly
                    className="h-8 text-xs"
                  />
                </div>
              </div>
              <div className="flex justify-end">
                <Button size="sm">{p('save')}</Button>
              </div>
            </div>
          </ScreenShell>
        );
      default:
        return null;
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          className="flex flex-wrap gap-1"
          role="tablist"
          aria-label={t('branding_preview_title')}
        >
          {SCREENS.map((item) => (
            <Button
              key={item}
              type="button"
              size="sm"
              variant={screen === item ? 'default' : 'outline'}
              role="tab"
              aria-selected={screen === item}
              onClick={() => setScreen(item)}
            >
              {screenLabel[item]}
            </Button>
          ))}
        </div>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            size="sm"
            variant={mode === 'light' ? 'default' : 'outline'}
            onClick={() => setMode('light')}
          >
            {t('preview_light')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant={mode === 'dark' ? 'default' : 'outline'}
            onClick={() => setMode('dark')}
          >
            {t('preview_dark')}
          </Button>
        </div>
      </div>
      {palette ? (
        <div className="overflow-hidden rounded-panel border border-border bg-muted/40 p-3">
          <style>{css}</style>
          <div
            className={cn(
              'brand-preview min-h-[21rem] rounded-control bg-app-surface p-4 text-foreground shadow-sm',
              mode === 'dark' && 'dark',
            )}
          >
            {renderScreen(screen)}
          </div>
        </div>
      ) : (
        <p className="rounded-md border border-dashed p-4 text-sm text-muted-foreground">
          {t('preview_unavailable')}
        </p>
      )}
    </div>
  );
}
