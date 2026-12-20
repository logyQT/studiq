'use client';

import type { Topic } from '@studiq/server/models/topic.model';
import { Input } from '@studiq/ui';
import type { useTranslations } from 'next-intl';
import { useId } from 'react';
import { sharingFieldsCopy } from '@/components/flashcards/shared/sharing-fields';
import { ContentFormCard, ContentFormGradientIcon } from '@/components/shared/content-form-card';
import {
  ContentFormBody,
  ContentFormDialogShell,
} from '@/components/shared/content-form-dialog-shell';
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
    <ContentFormDialogShell
      open={open}
      onOpenChange={onOpenChange}
      title={editing ? t('edit_title') : t('new_topic_title')}
      description={editing ? t('edit_desc') : t('new_topic_desc')}
    >
      <ContentFormBody className="py-4">
        <ContentFormCard
          icon={
            <ContentFormGradientIcon gradient={gradient}>
              {(paint) => (
                <>
                  <path
                    d="M12 2H2v10l9.29 9.29c.94.94 2.48.94 3.42 0l6.58-6.58c.94-.94.94-2.48 0-3.42L12 2z"
                    stroke={paint}
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <circle cx="7" cy="7" r="1.5" fill={paint} />
                </>
              )}
            </ContentFormGradientIcon>
          }
        >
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
        </ContentFormCard>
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
          showShareFields={showShareFields}
          error={error}
        />
      </ContentFormBody>
      <ContentFormFooter
        cancelLabel={t('common_cancel')}
        submitLabel={editing ? t('common_update') : t('common_create')}
        onCancel={onCancel}
        submitDisabled={groupsMissing}
        onSubmit={onSubmit}
      />
    </ContentFormDialogShell>
  );
}
