'use client';

import { useTranslations } from 'next-intl';
import { memo } from 'react';
import { ChatMessage } from '@/components/ai/chat-message';
import type { DeckTarget } from '@/components/ai/flashcard-block';
import type { ChatMessage as ChatMessageType } from '@/hooks/use-ai-chat';
import type { AiGenerationStatus } from '@/lib/ai-generation-status';

interface ChatHistoryProps {
  messages: ChatMessageType[];
  onAnswer?: (text: string) => void;
  onApproval?: (id: string, approved: boolean) => void;
  deckTarget?: DeckTarget | null;
  status?: AiGenerationStatus | null;
}

export const ChatHistory = memo(function ChatHistoryContent({
  messages,
  onAnswer,
  onApproval,
  deckTarget,
  status,
}: ChatHistoryProps) {
  const t = useTranslations('AiChatPage');

  return (
    <div className="space-y-6">
      {messages.map((msg) => (
        <ChatMessage
          key={msg.id}
          message={msg}
          onAnswer={onAnswer}
          onApproval={onApproval}
          deckTarget={deckTarget}
        />
      ))}
      {status && (
        <p aria-live="polite" className="text-sm text-muted-foreground">
          {t(status)}
        </p>
      )}
    </div>
  );
});
