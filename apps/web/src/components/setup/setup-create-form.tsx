'use client';

import { AccountType } from '@studiq/authz';
import { AlertCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { SetupFormActions, SetupFormError } from '@/components/setup/setup-form-parts';
import { useFocusOnMount } from '@/hooks/use-focus-on-mount';
import { SETUP_CREATE_NAME_MAX, validateCreateName, type SetupSubmitError } from '@/lib/setup-flow';

interface SetupCreateFormProps {
  persona: AccountType;
  isSubmitting: boolean;
  error: SetupSubmitError | null;
  onSubmit: (name: string) => Promise<unknown>;
  onBack: () => void;
  onClearError: () => void;
}

/**
 * The class/space name only. Invites left onboarding (ADR-0016 §4.6): one quiet
 * line says they can be sent from the space later. An empty name is a local
 * error under the field and is never sent.
 */
export function SetupCreateForm({
  persona,
  isSubmitting,
  error,
  onSubmit,
  onBack,
  onClearError,
}: SetupCreateFormProps) {
  const t = useTranslations('Setup.create');
  const tAction = useTranslations('Setup.action');
  const headingRef = useFocusOnMount();
  const [name, setName] = useState('');
  const [empty, setEmpty] = useState(false);

  const isManager = persona === AccountType.MANAGER;
  const emptyMessage = isManager ? t('empty_name_space') : t('empty_name_class');
  const invalid = empty;

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (validateCreateName(name) === 'empty') {
      setEmpty(true);
      return;
    }
    await onSubmit(name.trim());
  }

  return (
    <div>
      <h1
        ref={headingRef}
        tabIndex={-1}
        className="max-w-[24ch] text-2xl font-semibold leading-tight tracking-tight text-balance outline-none lg:text-3xl"
      >
        {isManager ? t('manager_title') : t('educator_title')}
      </h1>
      <p className="mt-3.5 max-w-[54ch] text-base leading-relaxed text-muted-foreground">
        {isManager ? t('manager_lede') : t('educator_lede')}
      </p>

      <form className="mt-7 flex max-w-[560px] flex-col gap-4" onSubmit={handleSubmit} noValidate>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="setup-create-name" className="text-[0.8125rem] font-semibold">
            {isManager ? t('manager_label') : t('educator_label')}
          </label>
          <input
            id="setup-create-name"
            type="text"
            value={name}
            maxLength={SETUP_CREATE_NAME_MAX}
            onChange={(event) => {
              setName(event.target.value);
              setEmpty(false);
              onClearError();
            }}
            placeholder={isManager ? t('manager_placeholder') : t('educator_placeholder')}
            aria-invalid={invalid}
            aria-describedby={invalid ? 'setup-create-error' : undefined}
            className={`h-11 w-full rounded border bg-card px-3 text-[0.9375rem] outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ${
              invalid ? 'border-2 border-destructive px-2.5' : 'border-input'
            }`}
          />
          {invalid ? (
            <p
              id="setup-create-error"
              className="flex items-start gap-2 text-[0.8125rem] font-medium"
            >
              <AlertCircle aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
              {emptyMessage}
            </p>
          ) : null}
        </div>

        <p className="text-[0.8125rem] leading-normal text-muted-foreground">{t('invite_hint')}</p>

        {error ? <SetupFormError message={t('server_error')} /> : null}

        <SetupFormActions
          backLabel={tAction('back')}
          submitLabel={error ? t('retry') : t('submit')}
          submitting={isSubmitting}
          onBack={onBack}
        />
      </form>
    </div>
  );
}
