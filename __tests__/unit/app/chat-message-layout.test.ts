import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ChatMessage, chatMessagePropsEqual } from '@/components/ai/chat-message';
import type { ChatMessage as ChatMessageType } from '@/hooks/use-ai-chat';

vi.mock('next-intl', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next-intl')>();
  const en = (await import('@/i18n/messages/en.json')).default;
  const t = actual.createTranslator({ locale: 'en', messages: en, namespace: 'AiChatPage' });
  return { ...actual, useTranslations: () => t };
});

/**
 * #1640 — an agent product renders the assistant answer as a document on the
 * page and keeps the bubble for the user turn. These assertions pin that
 * branch: a bubble class that comes back on any non-user turn fails here.
 */
function render(message: Partial<ChatMessageType> & Pick<ChatMessageType, 'role'>): string {
  return renderToStaticMarkup(
    createElement(ChatMessage, {
      message: { id: 'm1', content: '', status: 'complete', ...message },
    }),
  );
}

/** Every class the old bubble applied to both roles. */
const BUBBLE_CHROME = ['rounded-2xl', 'bg-muted', 'bg-primary', 'px-4', 'py-3', 'max-w-[80%]'];

describe('ChatMessage role layout', () => {
  it('keeps the user turn in the primary bubble', () => {
    const markup = render({ role: 'user', content: 'Co to fotosynteza?' });

    for (const className of [
      'rounded-2xl',
      'bg-primary',
      'text-primary-foreground',
      'px-4',
      'py-3',
      'max-w-[80%]',
    ]) {
      expect(markup).toContain(className);
    }
  });

  it('renders an assistant answer as a typeset document with no bubble chrome', () => {
    const markup = render({ role: 'assistant', content: '**Fotosynteza** to proces.' });

    expect(markup).toContain('typeset typeset-docs');
    expect(markup).toContain('<p>');
    for (const className of BUBBLE_CHROME) expect(markup).not.toContain(className);
  });

  it('keeps a result message with no text on the page surface', () => {
    const markup = render({ role: 'assistant', content: '' });

    for (const className of BUBBLE_CHROME) expect(markup).not.toContain(className);
  });

  it('renders a tool row at the column width', () => {
    const markup = render({
      role: 'tool_call',
      toolName: 'generate_notes',
      label: 'Notes ready',
      status: 'complete',
    });

    expect(markup).not.toContain('max-w-[80%]');
  });
});

describe('ChatMessage write approval controls', () => {
  const pending = {
    id: 'm-approval',
    role: 'tool_call' as const,
    content: '',
    status: 'awaiting_approval' as const,
    toolName: 'add_flashcards',
    label: 'Add 3 cards to deck deck-1',
    approval: { id: 'approval-1', decision: 'pending' as const },
  };

  it('shows Approve and Reject buttons for a pending write approval', () => {
    const markup = render(pending);

    expect(markup).toContain('This action needs your approval');
    expect(markup).toContain('Add 3 cards to deck deck-1');
    expect(markup).toContain('>Approve<');
    expect(markup).toContain('>Reject<');
    expect(markup.match(/<button/g)).toHaveLength(2);
  });

  it('shows no buttons after rejection and states that nothing changed', () => {
    const markup = render({
      ...pending,
      status: 'cancelled',
      approval: { id: 'approval-1', decision: 'rejected' },
    });

    expect(markup).toContain('Rejected — no changes were made');
    expect(markup).not.toContain('<button');
  });

  it('shows the running state after approval with no buttons', () => {
    const markup = render({
      ...pending,
      status: 'running',
      approval: { id: 'approval-1', decision: 'approved' },
    });

    expect(markup).toContain('Approved — running...');
    expect(markup).not.toContain('<button');
  });
});

describe('ChatMessage memo comparator', () => {
  const message: ChatMessageType = {
    id: 'm-1',
    role: 'tool_call',
    content: '',
    status: 'awaiting_approval',
    toolName: 'add_flashcards',
    label: 'Add 3 cards to deck deck-1',
    approval: { id: 'approval-1', decision: 'pending' },
  };

  it('compares approval decision, tool result and args', () => {
    expect(chatMessagePropsEqual({ message }, { message })).toBe(true);
    expect(
      chatMessagePropsEqual(
        { message },
        { message: { ...message, approval: { id: 'approval-1', decision: 'rejected' } } },
      ),
    ).toBe(false);
    expect(
      chatMessagePropsEqual(
        { message },
        {
          message: {
            ...message,
            status: 'cancelled',
            approval: { id: 'approval-1', decision: 'rejected' },
          },
        },
      ),
    ).toBe(false);
    expect(
      chatMessagePropsEqual(
        { message },
        { message: { ...message, toolResult: { type: 'cards_added' } } },
      ),
    ).toBe(false);
    expect(
      chatMessagePropsEqual({ message }, { message: { ...message, args: { deckId: 'deck-1' } } }),
    ).toBe(false);
  });
});
