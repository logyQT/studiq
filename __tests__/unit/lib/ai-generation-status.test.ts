import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ChatHistory } from '@/components/ai/chat-history';
import en from '@/i18n/messages/en.json';
import pl from '@/i18n/messages/pl.json';
import {
  type AiGenerationStatus,
  aiGenerationStatus,
  type GenerationStatusMessage,
} from '@/lib/ai-generation-status';

const user = (): GenerationStatusMessage => ({ role: 'user', status: 'complete' });
const text = (): GenerationStatusMessage => ({ role: 'assistant', status: 'streaming' });
const call = (
  toolName: string,
  status: 'running' | 'complete' | 'error',
): GenerationStatusMessage => ({ role: 'tool_call', toolName, status });

describe('aiGenerationStatus', () => {
  it('shows thinking while a turn has no tool call', () => {
    expect(aiGenerationStatus([user(), text()], true)).toBe('status_thinking');
  });

  it('shows generating while generate_flashcards runs', () => {
    expect(aiGenerationStatus([user(), call('generate_flashcards', 'running')], true)).toBe(
      'status_generating',
    );
  });

  it('shows organizing after generate_flashcards completes and before finish starts', () => {
    expect(
      aiGenerationStatus([user(), call('generate_flashcards', 'complete'), text()], true),
    ).toBe('status_organizing');
  });

  it('shows almost done while finish runs', () => {
    expect(
      aiGenerationStatus(
        [user(), call('generate_flashcards', 'complete'), call('finish', 'running')],
        true,
      ),
    ).toBe('status_almost_done');
  });

  it('gives no line when no turn streams', () => {
    expect(aiGenerationStatus([user(), call('generate_flashcards', 'running')], false)).toBeNull();
    expect(
      aiGenerationStatus(
        [user(), call('generate_flashcards', 'complete'), call('finish', 'complete')],
        false,
      ),
    ).toBeNull();
  });

  it('gives no line once finish completes, while trailing text still streams', () => {
    expect(aiGenerationStatus([user(), call('finish', 'complete'), text()], true)).toBeNull();
  });

  it('keeps thinking for a turn of notes and questions, which writes no flashcards', () => {
    const messages = [
      user(),
      call('fetch_material', 'complete'),
      call('generate_notes', 'running'),
      call('generate_questions', 'complete'),
    ];
    expect(aiGenerationStatus(messages, true)).toBe('status_thinking');
  });

  it('keeps thinking when generate_flashcards fails, because it wrote no cards', () => {
    expect(aiGenerationStatus([user(), call('generate_flashcards', 'error')], true)).toBe(
      'status_thinking',
    );
  });

  it('does not let the flashcards of an earlier turn select this phase', () => {
    const messages = [
      user(),
      call('generate_flashcards', 'complete'),
      call('finish', 'complete'),
      user(),
      call('generate_notes', 'running'),
    ];
    expect(aiGenerationStatus(messages, true)).toBe('status_thinking');
  });

  it('follows the second deck while a turn generates two', () => {
    expect(
      aiGenerationStatus(
        [user(), call('generate_flashcards', 'complete'), call('generate_flashcards', 'running')],
        true,
      ),
    ).toBe('status_generating');
  });
});

function renderLine(locale: 'en' | 'pl', status: AiGenerationStatus | null) {
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale, messages: { en, pl }[locale], timeZone: 'UTC' },
      createElement(ChatHistory, { messages: [], status }),
    ),
  );
}

describe('ChatHistory phase line', () => {
  it('renders the phase in the active locale and announces it politely', () => {
    const html = renderLine('en', 'status_generating');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('Generating flashcards...');
    expect(renderLine('pl', 'status_generating')).toContain('Generuję fiszki...');
  });

  it('renders no line without a phase', () => {
    expect(renderLine('en', null)).not.toContain('aria-live');
  });
});
