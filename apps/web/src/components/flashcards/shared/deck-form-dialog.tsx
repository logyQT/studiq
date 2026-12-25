'use client';

import { Input, Textarea } from '@studiq/ui';
import { useId, useState } from 'react';
import { sharingFieldsCopy } from '@/components/flashcards/shared/sharing-fields';
import { ContentFormCard, ContentFormGradientIcon } from '@/components/shared/content-form-card';
import {
  ContentFormBody,
  ContentFormDialogShell,
} from '@/components/shared/content-form-dialog-shell';
import { ContentShareSection } from '@/components/shared/content-share-section';
import type { ContentFormDialogProps } from '@/components/shared/content-form-dialog-props';
import { ContentFormFooter } from '@/components/shared/content-form-footer';
import { DIALOG_GRADIENT_HEX } from '@/lib/color-utils';
import { contentFormPayload } from '@/lib/share-fields';

type DeckFormDialogProps = ContentFormDialogProps;

type FormBodyProps = Omit<
  ContentFormDialogProps,
  'open' | 'onOpenChange' | 'title' | 'description' | 'bodyKey'
> & {
  gradient: { from: string; to: string };
  onCancel: () => void;
};

function FormBody({
  gradient,
  initialValues,
  nameLabel,
  namePlaceholder,
  descriptionLabel,
  descriptionPlaceholder,
  cancelLabel,
  submitLabel,
  onSubmit,
  onCancel,
  groups,
  visibilityLabel,
  visibilityPersonalLabel,
  visibilityGroupLabel,
  groupsPlaceholder,
  groupsEmptyText,
  groupsRequiredText,
  showShareFields = true,
  error,
  submitting,
  onlyListedGroups,
}: FormBodyProps) {
  const [formData, setFormData] = useState(
    initialValues ?? { name: '', description: '', visibility: 'personal' as const, groupIds: [] },
  );
  const [visibility, setVisibility] = useState(formData.visibility ?? 'personal');
  const [pickedGroupIds, setGroupIds] = useState<string[]>(formData.groupIds ?? []);
  // A group that left the list cannot stay chosen. Opt-in: an edit form opens before its
  // groups are read, and must keep the links.
  const groupIds =
    onlyListedGroups && groups
      ? pickedGroupIds.filter((picked) => groups.some((group) => group.id === picked))
      : pickedGroupIds;
  const id = useId();
  // A group-visible deck must share to at least one group, otherwise it is visible only
  // to its creator (#139). `groups` guard keeps the dialog usable without the group feature.
  const groupsMissing = !!groups && visibility === 'group' && groupIds.length === 0;
  const share = {
    visibility,
    onVisibilityChange: setVisibility,
    groupIds,
    onGroupIdsChange: setGroupIds,
  };

  return (
    <>
      <ContentFormBody className="py-4">
        <ContentFormCard
          contentClassName="space-y-3"
          icon={
            <ContentFormGradientIcon gradient={gradient}>
              {(paint) => (
                <path
                  d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"
                  stroke={paint}
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
            </ContentFormGradientIcon>
          }
        >
          <label htmlFor={`${id}-name`} className="sr-only">
            {nameLabel}
          </label>
          <Input
            id={`${id}-name`}
            value={formData.name}
            onChange={(e) => setFormData((prev) => ({ ...prev, name: e.target.value }))}
            placeholder={namePlaceholder}
            className="text-lg font-bold tracking-tight h-auto py-0 px-0 border-0 border-b rounded-none focus-visible:ring-0 focus-visible:ring-offset-0 focus-visible:border-primary"
          />
          <label htmlFor={`${id}-description`} className="sr-only">
            {descriptionLabel}
          </label>
          <Textarea
            id={`${id}-description`}
            value={formData.description}
            onChange={(e) =>
              setFormData((prev) => ({
                ...prev,
                description: e.target.value,
              }))
            }
            placeholder={descriptionPlaceholder}
            rows={2}
            className="text-sm text-muted-foreground resize-none px-0 border-0 border-b rounded-none focus-visible:ring-0 focus-visible:ring-offset-0 focus-visible:border-primary"
          />
        </ContentFormCard>
        <ContentShareSection
          idPrefix="visibility"
          value={share}
          groups={groups}
          copy={sharingFieldsCopy({
            visibilityLabel,
            visibilityPersonalLabel,
            visibilityGroupLabel,
            groupsPlaceholder,
            groupsEmptyText,
            groupsRequiredText,
          })}
          showShareFields={showShareFields}
          error={error}
        />
      </ContentFormBody>
      <ContentFormFooter
        cancelLabel={cancelLabel}
        submitLabel={submitLabel}
        onCancel={onCancel}
        submitDisabled={groupsMissing || submitting}
        cancelDisabled={submitting}
        onSubmit={() =>
          onSubmit(contentFormPayload(initialValues, { ...formData, visibility, groupIds }))
        }
      />
    </>
  );
}

export function DeckFormDialog({
  open,
  onOpenChange,
  initialValues,
  onSubmit,
  title,
  description,
  nameLabel,
  namePlaceholder,
  descriptionLabel,
  descriptionPlaceholder,
  cancelLabel,
  submitLabel,
  groups,
  visibilityLabel,
  visibilityPersonalLabel,
  visibilityGroupLabel,
  groupsPlaceholder,
  groupsEmptyText,
  groupsRequiredText,
  showShareFields,
  error,
  bodyKey,
  submitting,
  onlyListedGroups,
}: DeckFormDialogProps) {
  const gradient = DIALOG_GRADIENT_HEX;

  return (
    <ContentFormDialogShell
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
    >
      <FormBody
        key={bodyKey}
        gradient={gradient}
        initialValues={initialValues}
        nameLabel={nameLabel}
        namePlaceholder={namePlaceholder}
        descriptionLabel={descriptionLabel}
        descriptionPlaceholder={descriptionPlaceholder}
        cancelLabel={cancelLabel}
        submitLabel={submitLabel}
        onSubmit={onSubmit}
        onCancel={() => onOpenChange(false)}
        groups={groups}
        visibilityLabel={visibilityLabel}
        visibilityPersonalLabel={visibilityPersonalLabel}
        visibilityGroupLabel={visibilityGroupLabel}
        groupsPlaceholder={groupsPlaceholder}
        groupsEmptyText={groupsEmptyText}
        groupsRequiredText={groupsRequiredText}
        showShareFields={showShareFields}
        error={error}
        submitting={submitting}
        onlyListedGroups={onlyListedGroups}
      />
    </ContentFormDialogShell>
  );
}
