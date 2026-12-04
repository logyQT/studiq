'use client';

import { Badge } from '@studiq/ui';
import { aiBindingWindow } from '@studiq/server/lib/limit-windows';
import { Zap } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { UsageInfo } from '@/hooks/use-ai-chat';

interface UsageBadgeProps {
  usage: UsageInfo | null;
}

export function UsageBadge({ usage }: UsageBadgeProps) {
  const t = useTranslations('AiChatPage');

  // The binding window is the one that runs out first (#1721): the 5-hour block
  // during a burst, the week mid-week, the month at the end of the period.
  const binding = usage ? aiBindingWindow(usage) : null;
  if (!usage || !binding) return null;

  const memberWindow = usage.member[binding.window];
  const reading =
    binding.scope === 'pool' && usage.pool ? usage.pool[binding.window] : memberWindow;

  // "if configured" (STU-47): `-1` is unlimited and `0` means the scope has no
  // budget, so neither has a counter to show.
  if (reading.limit <= 0) return null;

  const pct = Math.round((reading.used / reading.limit) * 100);
  const variant = pct >= 80 ? 'destructive' : pct >= 50 ? 'secondary' : 'outline';
  // The label is selected by the window, so each window names itself; the
  // unkeyed message is the fallback for an unknown window.
  const labelKey = `usage_label_${binding.window}`;
  const values = { used: reading.used, limit: reading.limit };
  const label = t.has(labelKey) ? t(labelKey, values) : t('usage_label', values);

  return (
    <Badge
      variant={variant}
      className="gap-1.5 px-2.5 py-1 text-xs font-normal"
      title={label}
      aria-label={label}
    >
      <Zap className="h-3 w-3" />
      <span>
        {reading.used}/{reading.limit}
      </span>
    </Badge>
  );
}
