'use client';

import type { Topic } from '@studiq/server/models/topic.model';
import {
  Card,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
} from '@studiq/ui';
import type { useTranslations } from 'next-intl';
import { useId } from 'react';
import { sharingFieldsCopy } from '@/components/flashcards/shared/sharing-fields';
import { ContentFormError } from '@/components/shared/content-form-error';
import { ContentShareSection } from '@/components/shared/content-share-section';
import { ContentFormFooter } from '@/components/shared/content-form-footer';
import { DIALOG_GRADIENT_HEX } from '@/lib/color-utils';

interface GroupOption {
  id: string;
  name: string;
}

interface TopicFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editing: Topic | null;
  formData: { name: string; visibility?: 'personal' | 'group'; groupIds?: string[] };
  onFormDataChange: (data: {
    name: string;
    visibility?: 'personal' | 'group';
    groupIds?: string[];
  }) => void;
  onSubmit: () => void;
  onCancel: () => void;
  t: ReturnType<typeof useTranslations>;
  groups?: GroupOption[];
  groupsRequiredText?: string;
  /** Whether the form edits sharing; list edits leave sharing to the Share flow. */
  showShareFields?: boolean;
  /** Why the last save was refused; the dialog stays open with the fields intact. */
  error?: string;
}

export function TopicFormDialog({
  open,
  onOpenChange,
  editing,
  formData,
  onFormDataChange,
  onSubmit,
  onCancel,
  t,
  groups,
  groupsRequiredText,
  showShareFields = true,
  error,
}: TopicFormDialogProps) {
  const gradient = DIALOG_GRADIENT_HEX;
  const id = useId();
  // A group-visible topic must share to at least one group, the same rule the deck form
  // enforces (#1561). The server answers 422; the dialog must not offer the state.
  const groupsMissing =
    !!groups && formData.visibility === 'group' && (formData.groupIds ?? []).length === 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{editing ? t('edit_title') : t('new_topic_title')}</DialogTitle>
          <DialogDescription>{editing ? t('edit_desc') : t('new_topic_desc')}</DialogDescription>
        </DialogHeader>
        <div className="py-4">
          <Card className="p-5 pb-3">
            <div className="flex items-start gap-3">
              <div className="h-10 w-10 rounded-xl bg-muted/40 border border-border/50 shadow-sm flex items-center justify-center shrink-0">
                <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none">
                  <defs>
                    <linearGradient id="dialog-tag-grad" x1="0" y1="0" x2="1" y2="1">
                      <stop offset="0%" stopColor={gradient.from} />
                      <stop offset="100%" stopColor={gradient.to} />
                    </linearGradient>
                  </defs>
                  <path
                    d="M12 2H2v10l9.29 9.29c.94.94 2.48.94 3.42 0l6.58-6.58c.94-.94.94-2.48 0-3.42L12 2z"
                    stroke="url(#dialog-tag-grad)"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <circle cx="7" cy="7" r="1.5" fill="url(#dialog-tag-grad)" />
                </svg>
              </div>
              <div className="flex-1">
                <label htmlFor={`${id}-name`} className="sr-only">
                  {t('topic_name_label')}
                </label>
                <Input
                  id={`${id}-name`}
                  value={formData.name}
                  onChange={(e) => onFormDataChange({ ...formData, name: e.target.value })}
                  placeholder={t('topic_name_placeholder')}
                  className="text-lg font-bold tracking-tight h-auto py-0 px-0 border-0 border-b rounded-none focus-visible:ring-0 focus-visible:ring-offset-0 focus-visible:border-primary"
                />
              </div>
            </div>
          </Card>
          {showShareFields ? (
            <ContentShareSection
              idPrefix="topic-visibility"
              value={{
                visibility: formData.visibility ?? 'personal',
                onVisibilityChange: (visibility) => onFormDataChange({ ...formData, visibility }),
                groupIds: formData.groupIds ?? [],
                onGroupIdsChange: (groupIds) => onFormDataChange({ ...formData, groupIds }),
              }}
              groups={groups}
              copy={sharingFieldsCopy({
                visibilityLabel: t('visibility_label'),
                visibilityPersonalLabel: t('visibility_personal'),
                visibilityGroupLabel: t('visibility_group'),
                groupsPlaceholder: t('groups_placeholder'),
                groupsEmptyText: t('groups_empty'),
                groupsRequiredText,
              })}
              error={error}
            />
          ) : (
            <ContentFormError message={error} />
          )}
        </div>
        <ContentFormFooter
          cancelLabel={t('common_cancel')}
          submitLabel={editing ? t('common_update') : t('common_create')}
          onCancel={onCancel}
          submitDisabled={groupsMissing}
          onSubmit={onSubmit}
        />
      </DialogContent>
    </Dialog>
  );
}
