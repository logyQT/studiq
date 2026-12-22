import { NextIntlClientProvider } from 'next-intl';
import type * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PrintQuizClient from '@/app/(frontend)/edu/quizzes/[id]/print/print-client';
import en from '@/i18n/messages/en.json';
import pl from '@/i18n/messages/pl.json';

interface PrintButtonProps {
  disabled?: boolean;
  onClick?: () => void;
}

const ALL_ON = {
  showNameField: true,
  showClassField: true,
  showDateField: true,
  showPoints: true,
  includeAnswerKey: true,
};

const state = vi.hoisted(() => {
  const quiz = {
    id: 'quiz-1',
    name: 'Solar System Quiz',
    description: 'A short quiz about the planets.',
    quiz_questions: [
      {
        question_id: 'q-1',
        order_index: 1,
        points: 1,
        question: {
          id: 'q-1',
          content: 'Explain why Pluto is not a planet.',
          type: 'open',
          question_answers: [],
        },
      },
      {
        question_id: 'q-2',
        order_index: 0,
        points: 2,
        question: {
          id: 'q-2',
          content: 'Which planet is closest to the Sun?',
          type: 'mcq',
          question_answers: [
            { id: 'a-1', content: 'Mercury', is_correct: true },
            { id: 'a-2', content: 'Venus', is_correct: false },
          ],
        },
      },
    ],
  };
  return {
    ready: true,
    saveFailed: false,
    settings: {
      showNameField: true,
      showClassField: true,
      showDateField: true,
      showPoints: true,
      includeAnswerKey: true,
    },
    updateSetting: vi.fn(),
    saveSettings: vi.fn(),
    printButton: null as PrintButtonProps | null,
    quiz,
    quizTemplate: quiz,
    quizMissing: false,
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  };
});

vi.mock('next/navigation', () => ({ useParams: () => ({ id: 'quiz-1' }) }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children?: React.ReactNode }) =>
    createElement('a', { href, ...props }, children),
}));
vi.mock('@/hooks/use-api', () => ({
  useApiQuery: () => ({
    data: state.quizMissing ? undefined : state.quiz,
    isLoading: state.isLoading,
    isPending: false,
    isError: state.isError,
    error: state.error,
    refetch: state.refetch,
  }),
}));
vi.mock('@/hooks/use-breadcrumbs', () => ({ useBreadcrumbLabel: vi.fn() }));
vi.mock('@/hooks/use-permissions', () => ({
  usePermissions: () => ({ data: { permissions: [] } }),
}));
vi.mock('@/hooks/use-print-settings', () => ({
  usePrintSettings: () => ({
    settings: state.settings,
    ready: state.ready,
    saveFailed: state.saveFailed,
    updateSetting: state.updateSetting,
    saveSettings: state.saveSettings,
  }),
}));
vi.mock('@studiq/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@studiq/ui')>();
  const react = await vi.importActual<typeof import('react')>('react');
  return {
    ...actual,
    Button: (props: React.ComponentProps<typeof actual.Button>) => {
      const onClick = props.onClick;
      state.printButton = {
        disabled: props.disabled,
        onClick: onClick
          ? () => {
              Reflect.apply(onClick, undefined, []);
            }
          : undefined,
      };
      return react.createElement(
        'button',
        { disabled: props.disabled, type: 'button' },
        props.children,
      );
    },
  };
});

let printSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  state.ready = true;
  state.saveFailed = false;
  state.settings = { ...ALL_ON };
  state.updateSetting = vi.fn();
  state.saveSettings = vi.fn(() => true);
  state.printButton = null;
  state.quiz = state.quizTemplate;
  state.quizMissing = false;
  state.isLoading = false;
  state.isError = false;
  state.error = null;
  state.refetch = vi.fn();
  printSpy = vi.fn();
  vi.stubGlobal('window', { print: printSpy });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderPage(
  options: {
    ready?: boolean;
    saveFailed?: boolean;
    settings?: Partial<typeof ALL_ON>;
    locale?: 'en' | 'pl';
  } = {},
): {
  html: string;
  switches: Array<{ isSwitch: boolean; checked: boolean; disabled: boolean; hidden: boolean }>;
  printButton: PrintButtonProps | null;
  preview: string;
} {
  state.ready = options.ready ?? true;
  state.saveFailed = options.saveFailed ?? false;
  state.settings = { ...ALL_ON, ...options.settings };
  state.printButton = null;
  const locale = options.locale ?? 'en';
  const messages = locale === 'en' ? en : pl;
  const html = renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale, messages, timeZone: 'UTC' },
      createElement(PrintQuizClient),
    ),
  );
  const buttons = [...html.matchAll(/<button[^>]*>/g)].map(([tag]) => ({
    isSwitch: tag.includes('role="switch"'),
    checked: tag.includes('aria-checked="true"'),
    disabled: tag.includes(' disabled=""'),
    hidden: / class="(?:[^"]* )?invisible(?: [^"]*)?"/.test(tag),
  }));
  const previewStart = html.indexOf('print-container');
  return {
    html,
    switches: buttons.filter((button) => button.isSwitch),
    printButton: state.printButton,
    preview: previewStart === -1 ? '' : html.slice(previewStart),
  };
}

describe('quiz print page (#852)', () => {
  it('hides and disables the switches, the preview and the print button before the read', () => {
    const { switches, preview, printButton } = renderPage({ ready: false });

    expect(switches.map(({ hidden, disabled }) => [hidden, disabled])).toEqual(
      Array.from({ length: 5 }, () => [true, true]),
    );
    expect(preview).toBe('');
    expect(printButton?.disabled).toBe(true);
    expect(printSpy).not.toHaveBeenCalled();
  });

  it('shows the saved switches and the live preview after the read', () => {
    const { switches, preview, printButton } = renderPage({
      settings: {
        showNameField: true,
        showClassField: false,
        showDateField: true,
        showPoints: false,
        includeAnswerKey: true,
      },
    });

    expect(switches.map(({ checked }) => checked)).toEqual([true, false, true, false, true]);
    expect(switches.some(({ hidden, disabled }) => hidden || disabled)).toBe(false);
    expect(printButton?.disabled).toBe(false);
    expect(preview).toContain('Which planet is closest to the Sun?');
    expect(preview).toContain('Name:');
    expect(preview).not.toContain('Class:');
    expect(preview).toContain('Date:');
    expect(preview).not.toContain('1 pt');
    expect(preview).toContain('Answer Key');
    expect(preview.indexOf('Explain why Pluto')).toBeGreaterThan(
      preview.indexOf('Which planet is closest'),
    );
  });

  it('does not call window.print when the page loads', () => {
    renderPage();

    expect(printSpy).not.toHaveBeenCalled();
  });

  it('saves the current settings before it prints when the print button is clicked', () => {
    const order: string[] = [];
    state.saveSettings = vi.fn(() => {
      order.push('save');
      return true;
    });
    printSpy.mockImplementation(() => {
      order.push('print');
    });
    const { printButton } = renderPage();

    const onClick = printButton?.onClick;
    expect(onClick).toBeTypeOf('function');
    if (typeof onClick !== 'function') throw new Error('the print button has no click handler');
    Reflect.apply(onClick, undefined, []);

    expect(order).toEqual(['save', 'print']);
    expect(printSpy).toHaveBeenCalledTimes(1);
  });

  it('shows the localized storage error and keeps the choice', () => {
    const { html, switches } = renderPage({ saveFailed: true, settings: { showPoints: false } });

    expect(html).toContain('The app cannot save the settings on this device.');
    expect(switches[3]?.checked).toBe(false);
  });

  it('pairs every switch with its label so it has an accessible name', () => {
    const { html } = renderPage();
    const labels = [...html.matchAll(/<label[^>]*for="([^"]+)"[^>]*>([^<]+)<\/label>/g)].map(
      ([, forId, text]) => ({ forId, text }),
    );
    const switchIds = [...html.matchAll(/<button[^>]*role="switch"[^>]*>/g)].map(
      ([tag]) => tag.match(/\bid="([^"]+)"/)?.[1],
    );

    expect(switchIds).toHaveLength(5);
    expect(labels.map(({ text }) => text)).toEqual([
      'Student Name Field',
      'Class Field',
      'Date Field',
      'Points Per Question',
      'Answer Key',
    ]);
    expect(labels.map(({ forId }) => forId)).toEqual(switchIds);
  });

  it('holds the loading placeholder while the quiz query is in flight', () => {
    state.quizMissing = true;
    state.isLoading = true;

    const { html } = renderPage();

    expect(html).toContain('animate-pulse');
    expect(html).not.toContain('Quiz not found');
  });

  it('offers a retry when the quiz query fails', () => {
    state.quizMissing = true;
    state.isError = true;

    const { html } = renderPage();

    expect(html).toContain('The list could not be loaded');
    expect(html).toContain('Try again');
  });

  it('shows the not-found state with a way back when the quiz is missing', () => {
    state.quizMissing = true;

    const { html } = renderPage();

    expect(html).toContain('Quiz not found');
    expect(html).toContain('href="/edu/quizzes"');
    expect(html).toContain('Back to quizzes');
    expect(html).not.toContain('print-container');
  });

  it('labels a choice question with an unavailable key instead of calling it open', () => {
    state.quiz = {
      ...state.quiz,
      quiz_questions: [
        ...state.quiz.quiz_questions,
        {
          question_id: 'q-3',
          order_index: 2,
          points: 1,
          question: {
            id: 'q-3',
            content: 'Which planet is the largest?',
            type: 'mcq',
            question_answers: [
              { id: 'a-3', content: 'Jupiter', is_correct: false },
              { id: 'a-4', content: 'Saturn', is_correct: false },
            ],
          },
        },
      ],
    };

    const { preview } = renderPage();

    expect(preview).toContain('3. Answer unavailable');
    expect(preview.match(/\(open question\)/g)).toHaveLength(1);
  });

  it.each([
    [
      'en',
      en,
      'Print Settings',
      'Print',
      'Use Print, Ctrl+P or Cmd+P to save the preview as a PDF.',
    ],
    [
      'pl',
      pl,
      'Ustawienia drukowania',
      'Drukuj',
      'Użyj Drukuj, Ctrl+P lub Cmd+P, aby zapisać podgląd jako PDF.',
    ],
  ] as const)('renders the print page copy in %s', (locale, messages, title, button, hint) => {
    const { html } = renderPage({ locale });

    expect(html).toContain(title);
    expect(html).toContain(button);
    expect(html).toContain(hint);
    expect(messages.EduQuizPrintPage.save_failed).toBeTruthy();
  });
});
