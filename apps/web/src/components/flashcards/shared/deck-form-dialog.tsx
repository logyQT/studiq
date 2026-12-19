'use client';

import { Card, Input, Textarea } from '@studiq/ui';
import { useId, useState } from 'react';
import { sharingFieldsCopy } from '@/components/flashcards/shared/sharing-fields';
import { ContentFormDialogShell } from '@/components/shared/content-form-dialog-shell';
import { ContentFormError } from '@/components/shared/content-form-error';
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
}: FormBodyProps) {
  const [formData, setFormData] = useState(
    initialValues ?? { name: '', description: '', visibility: 'personal' as const, groupIds: [] },
  );
  const [visibility, setVisibility] = useState(formData.visibility ?? 'personal');
  const [groupIds, setGroupIds] = useState<string[]>(formData.groupIds ?? []);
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
      <div className="py-4 group-data-[vaul-drawer-direction=bottom]/drawer-content:-mx-1 group-data-[vaul-drawer-direction=bottom]/drawer-content:min-h-0 group-data-[vaul-drawer-direction=bottom]/drawer-content:flex-1 group-data-[vaul-drawer-direction=bottom]/drawer-content:overflow-y-auto group-data-[vaul-drawer-direction=bottom]/drawer-content:px-1">
        <Card className="p-5 pb-3">
          <div className="flex items-start gap-3">
            <div className="h-10 w-10 rounded-xl bg-muted/40 border border-border/50 shadow-sm flex items-center justify-center shrink-0">
              <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none">
                <defs>
                  <linearGradient id="dialog-grad" x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0%" stopColor={gradient.from} />
                    <stop offset="100%" stopColor={gradient.to} />
                  </linearGradient>
                </defs>
                <path
                  d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"
                  stroke="url(#dialog-grad)"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
            <div className="flex-1 space-y-3">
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
            </div>
          </div>
        </Card>
        {showShareFields && (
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
            error={error}
          />
        )}
        {!showShareFields && <ContentFormError message={error} />}
      </div>
      <ContentFormFooter
        cancelLabel={cancelLabel}
        submitLabel={submitLabel}
        onCancel={onCancel}
        submitDisabled={groupsMissing}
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
      />
    </ContentFormDialogShell>
  );
}
