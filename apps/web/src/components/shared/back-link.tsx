'use client';

import { Button } from '@studiq/ui';
import { ArrowLeft, Eye } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';

const ICONS = { arrow: ArrowLeft, eye: Eye } as const;

const TEXT_CLASS =
  'inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground';

/**
 * The icon spacing each shape already renders. The ghost button sets an 8px
 * margin on its icon on top of its own gap, so keeping that margin stops the
 * stats screens from shifting when they move to this component.
 */
const ICON_CLASS = {
  text: 'size-4',
  ghost: 'mr-2 h-4 w-4',
  outline: 'size-4',
} as const;

interface BackLinkProps {
  /** Where it goes. Always explicit: no router.back(). */
  href: string;
  /** Defaults to Common.common_back. */
  label?: string;
  /** A string union, not an element: a server component must be able to render it. */
  icon?: 'arrow' | 'eye';
  /** 'text' is the muted header link; 'ghost' and 'outline' are buttons. */
  variant?: 'text' | 'ghost' | 'outline';
  className?: string;
}

/**
 * The way back from a screen. `asChild` makes the anchor the one interactive
 * element: a `<button>` inside `<a>` is not conforming HTML and it costs two Tab
 * stops for one action (#1683).
 */
export function BackLink({
  href,
  label,
  icon = 'arrow',
  variant = 'text',
  className,
}: BackLinkProps) {
  const t = useTranslations('Common');
  const Icon = ICONS[icon];
  const text = label ?? t('common_back');

  if (variant === 'text') {
    return (
      <Link href={href} className={cn(TEXT_CLASS, className)}>
        <Icon className={ICON_CLASS.text} />
        {text}
      </Link>
    );
  }

  return (
    <Button variant={variant} size="sm" asChild className={className}>
      <Link href={href}>
        <Icon className={ICON_CLASS[variant]} />
        {text}
      </Link>
    </Button>
  );
}
