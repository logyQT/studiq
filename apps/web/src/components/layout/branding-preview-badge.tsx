'use client';

import { Eye, X } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useBrandingDraft } from '@/hooks/use-branding-draft';

/**
 * Top-bar indicator for the manager's client-only branding draft. The link
 * returns to settings; the X discards the draft and restores the saved palette.
 */
export function BrandingPreviewBadge() {
  const t = useTranslations('BrandingPreview');
  const { dirty, clearDraft } = useBrandingDraft();

  if (!dirty) return null;

  return (
    <div
      data-slot="branding-preview-badge"
      className="flex items-center gap-1 rounded-control border border-primary/40 bg-primary/10 px-2 py-1 text-xs font-medium text-foreground"
    >
      <Link
        href="/manage/settings"
        title={t('back_to_settings')}
        className="inline-flex items-center gap-1.5 rounded-control outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      >
        <Eye aria-hidden="true" className="size-3.5 text-primary" />
        <span>{t('preview_mode')}</span>
        <span aria-hidden="true" className="hidden text-muted-foreground sm:inline">
          ·
        </span>
        <span className="hidden text-muted-foreground md:inline">{t('unsaved_changes')}</span>
      </Link>
      <button
        type="button"
        aria-label={t('discard')}
        title={t('discard')}
        onClick={clearDraft}
        className="ml-0.5 grid size-5 place-items-center rounded-control text-muted-foreground transition-colors hover:bg-primary/15 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      >
        <X aria-hidden="true" className="size-3.5" />
      </button>
    </div>
  );
}
