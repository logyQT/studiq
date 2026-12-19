'use client';

import { Input, Label, Textarea } from '@studiq/ui';
import { useState } from 'react';
import {
  type SharingFieldsCopy,
  sharingFieldsCopy,
} from '@/components/flashcards/shared/sharing-fields';
import { ContentFormDialogShell } from '@/components/shared/content-form-dialog-shell';
import { ContentFormError } from '@/components/shared/content-form-error';
import { ContentShareSection } from '@/components/shared/content-share-section';
import type { ContentFormDialogProps } from '@/components/shared/content-form-dialog-props';
import { ContentFormFooter } from '@/components/shared/content-form-footer';
import { contentFormPayload } from '@/lib/share-fields';

type FormBodyProps = Omit<
  ContentFormDialogProps,
  | 'open'
  | 'onOpenChange'
  | 'title'
  | 'description'
  | 'bodyKey'
  | 'visibilityLabel'
  | 'visibilityPersonalLabel'
  | 'visibilityGroupLabel'
  | 'groupsPlaceholder'
  | 'groupsEmptyText'
  | 'groupsRequiredText'
> & {
  onCancel: () => void;
  shareCopy: SharingFieldsCopy;
};

function FormBody({
  initialValues,
  onSubmit,
  nameLabel,
  namePlaceholder,
  descriptionLabel,
  descriptionPlaceholder,
  cancelLabel,
  submitLabel,
  groups,
  showShareFields = true,
  shareCopy,
  error,
  onCancel,
}: FormBodyProps) {
  // Seeded once per open, like the deck form: a parent re-render cannot discard an edit
  // the user has made since the save was refused.
  const [initial] = useState(
    () =>
      initialValues ?? {
        name: '',
        description: '',
        visibility: 'personal' as const,
        groupIds: [],
      },
  );
  const [name, setName] = useState(initial.name);
  const [bankDescription, setBankDescription] = useState(initial.description ?? '');
  const [visibility, setVisibility] = useState(initial.visibility ?? 'personal');
  const [groupIds, setGroupIds] = useState<string[]>(initial.groupIds ?? []);
  // A group-visible bank must share to at least one group, the same rule the deck and the
  // topic form enforce (#1561). The `groups` guard keeps the form usable without the feature.
  const groupsMissing = !!groups && visibility === 'group' && groupIds.length === 0;
  const share = {
    visibility,
    onVisibilityChange: setVisibility,
    groupIds,
    onGroupIdsChange: setGroupIds,
  };

  function handleSubmit() {
    if (!name.trim()) return;
    onSubmit(
      contentFormPayload(initialValues, {
        name: name.trim(),
        description: bankDescription.trim(),
        visibility,
        groupIds,
      }),
    );
  }

  return (
    <>
      <div className="space-y-4 py-4 group-data-[vaul-drawer-direction=bottom]/drawer-content:-mx-1 group-data-[vaul-drawer-direction=bottom]/drawer-content:min-h-0 group-data-[vaul-drawer-direction=bottom]/drawer-content:flex-1 group-data-[vaul-drawer-direction=bottom]/drawer-content:overflow-y-auto group-data-[vaul-drawer-direction=bottom]/drawer-content:px-1">
        <div className="space-y-2">
          <Label htmlFor="bank-name">{nameLabel}</Label>
          <Input
            id="bank-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={namePlaceholder}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="bank-desc">{descriptionLabel}</Label>
          <Textarea
            id="bank-desc"
            value={bankDescription}
            onChange={(e) => setBankDescription(e.target.value)}
            placeholder={descriptionPlaceholder}
            rows={3}
          />
        </div>
        {showShareFields ? (
          <ContentShareSection
            idPrefix="qb-visibility"
            value={share}
            groups={groups}
            copy={shareCopy}
            error={error}
          />
        ) : (
          <ContentFormError message={error} />
        )}
      </div>
      <ContentFormFooter
        cancelLabel={cancelLabel}
        submitLabel={submitLabel}
        onCancel={onCancel}
        submitDisabled={groupsMissing}
        onSubmit={handleSubmit}
      />
    </>
  );
}

export function QuestionBankFormDialog({
  open,
  onOpenChange,
  bodyKey,
  ...props
}: ContentFormDialogProps) {
  return (
    <ContentFormDialogShell
      open={open}
      onOpenChange={onOpenChange}
      title={props.title}
      description={props.description}
    >
      <FormBody
        key={bodyKey}
        {...props}
        shareCopy={sharingFieldsCopy(props)}
        onCancel={() => onOpenChange(false)}
      />
    </ContentFormDialogShell>
  );
}
