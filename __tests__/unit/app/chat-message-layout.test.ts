import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ChatMessage } from '@/components/ai/chat-message';
import type { ChatMessage as ChatMessageType } from '@/hooks/use-ai-chat';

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
