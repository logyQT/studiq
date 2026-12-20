'use client';

import { Button } from '@studiq/ui';
import { AlertCircle, Check, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ApprovalDecision } from '@/hooks/use-ai-chat';

interface ToolApprovalBlockProps {
  summary: string;
  approval: { id: string; decision: ApprovalDecision };
  onApproval?: (id: string, approved: boolean) => void;
}

export function ToolApprovalBlock({ summary, approval, onApproval }: ToolApprovalBlockProps) {
  const t = useTranslations('AiChatPage');
  const pending = approval.decision === 'pending';

  return (
    <div className="mt-1 rounded-md border border-border/60 bg-muted/20 p-3 text-xs">
      <div className="flex items-start gap-2">
        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
        <div className="min-w-0 flex-1 space-y-2">
          <div className="font-medium text-foreground">{t('approval_title')}</div>
          <div className="text-muted-foreground">{summary}</div>
          {pending ? (
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" onClick={() => onApproval?.(approval.id, true)}>
                <Check className="h-3.5 w-3.5" />
                {t('approval_approve')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onApproval?.(approval.id, false)}
              >
                <X className="h-3.5 w-3.5" />
                {t('approval_reject')}
              </Button>
            </div>
          ) : approval.decision === 'approved' ? (
            <output className="block text-muted-foreground">{t('approval_approved')}</output>
          ) : (
            <output className="block text-muted-foreground">{t('approval_rejected')}</output>
          )}
        </div>
      </div>
    </div>
  );
}
