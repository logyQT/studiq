'use client';

import { CheckCircle2, Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { SetupFormActions, SetupFormError } from '@/components/setup/setup-form-parts';
import { useFocusOnMount } from '@/hooks/use-focus-on-mount';
import { apiGet } from '@/lib/api';
import { classifySetupError, normaliseInviteInput, type SetupSubmitError } from '@/lib/setup-flow';

interface InvitationPreview {
  email: string;
  organizationName: string;
  orgRoleName: string;
  groupName: string | null;
}

interface SetupJoinFormProps {
  initialToken?: string;
  isSubmitting: boolean;
  error: SetupSubmitError | null;
  onSubmit: (token: string) => Promise<unknown>;
  /** Absent when there is no earlier step to return to, e.g. an untyped invitee. */
  onBack?: () => void;
  onClearError: () => void;
}

type Verification = 'idle' | 'checking' | 'valid' | 'invalid' | 'used';

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
}

/**
 * One field, one statement. A pasted link is read for its token and replaced in
 * place by the code; the preview proves the code before the single join action.
 */
export function SetupJoinForm({
  initialToken,
  isSubmitting,
  error,
  onSubmit,
  onBack,
  onClearError,
}: SetupJoinFormProps) {
  const t = useTranslations('Setup.join');
  const tAction = useTranslations('Setup.action');
  const headingRef = useFocusOnMount();
  const [value, setValue] = useState(initialToken ?? '');
  const [verification, setVerification] = useState<Verification>('idle');
  const [preview, setPreview] = useState<InvitationPreview | null>(null);
  const [normalising, setNormalising] = useState(false);
  const normalisingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const token = normaliseInviteInput(value).value.trim();

  useEffect(() => {
    if (!token) {
      setVerification('idle');
      setPreview(null);
      return undefined;
    }

    let cancelled = false;
    const timer = setTimeout(() => {
      setVerification('checking');
      apiGet<InvitationPreview>(`/api/v1/organization/invites?token=${encodeURIComponent(token)}`)
        .then((invitation) => {
          if (cancelled) return undefined;
          setPreview(invitation);
          setVerification('valid');
          return undefined;
        })
        .catch((previewError: unknown) => {
          if (cancelled) return;
          setPreview(null);
          // The preview and the accept answer the same `GONE` for a spent token,
          // so the field says so before the press rather than after it (#1877).
          setVerification(
            classifySetupError(previewError).kind === 'already-used' ? 'used' : 'invalid',
          );
        });
    }, 500);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [token]);

  useEffect(
    () => () => {
      if (normalisingTimer.current) clearTimeout(normalisingTimer.current);
    },
    [],
  );

  function handleChange(raw: string) {
    const normalised = normaliseInviteInput(raw);
    if (normalised.changed) {
      setNormalising(true);
      if (normalisingTimer.current) clearTimeout(normalisingTimer.current);
      normalisingTimer.current = setTimeout(() => setNormalising(false), 700);
    }
    setValue(normalised.value);
    setVerification('idle');
    setPreview(null);
    onClearError();
  }

  const invalid = verification === 'invalid' || error?.kind === 'invalid-code';
  const used = verification === 'used' || error?.kind === 'already-used';
  const classInvite = error?.kind === 'class-invite';
  const serverError = error !== null && (error.kind === 'server' || error.kind === 'org-full');
  const serverMessage = error?.kind === 'org-full' ? t('org_full') : t('server_error');
  const describedBy =
    [
      invalid || used || classInvite ? 'setup-invite-error' : null,
      verification === 'valid' ? 'setup-invite-valid' : null,
    ]
      .filter(Boolean)
      .join(' ') || undefined;

  // A spent code cannot succeed on a second press: the control stays visible,
  // disabled, and carries the reason instead of re-asking the server.
  const blockedReason =
    verification === 'checking' ? t('checking') : used ? t('already_used') : undefined;

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (verification === 'checking' || used) return;
    if (!token) {
      setVerification('invalid');
      return;
    }
    await onSubmit(token);
  }

  return (
    <div>
      <h1
        ref={headingRef}
        tabIndex={-1}
        className="text-2xl font-semibold tracking-tight outline-none lg:text-3xl"
      >
        {t('title')}
      </h1>

      <form className="mt-7 flex max-w-[560px] flex-col gap-4" onSubmit={handleSubmit} noValidate>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="setup-invite-code" className="text-[0.8125rem] font-semibold">
            {t('label')}
          </label>
          <input
            id="setup-invite-code"
            type="text"
            value={value}
            onChange={(event) => handleChange(event.target.value)}
            placeholder={t('placeholder')}
            aria-invalid={invalid || used}
            aria-describedby={describedBy}
            autoComplete="off"
            spellCheck={false}
            className={`h-11 w-full rounded border bg-card px-3 font-mono text-[0.9375rem] tracking-[0.08em] outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ${
              invalid ? 'border-2 border-destructive px-2.5' : 'border-input'
            }`}
          />
          {normalising ? (
            <p className="flex items-center gap-2 text-[0.8125rem] font-medium text-muted-foreground">
              <Loader2 aria-hidden className="size-4 animate-spin text-primary" />
              {t('normalising')}
            </p>
          ) : null}
        </div>

        {/* The one place this sentence appears: a persistent live region, and the
            visible line above the invitation's details. A copy inside the card
            would put the same fact in the tree twice (ONB-03 counts it). */}
        <output
          className={
            verification === 'valid'
              ? 'flex items-center gap-1.5 text-[0.8125rem] font-semibold text-success'
              : 'sr-only'
          }
        >
          {verification === 'valid' ? (
            <>
              <CheckCircle2 aria-hidden className="size-4" />
              {t('valid')}
            </>
          ) : null}
        </output>

        {verification === 'valid' && preview ? (
          <div
            id="setup-invite-valid"
            className="flex flex-col gap-3.5 rounded-lg border bg-card p-4"
          >
            <div className="flex items-center gap-3">
              <span
                aria-hidden="true"
                className="grid size-11 shrink-0 place-items-center rounded bg-secondary font-mono text-sm font-semibold"
              >
                {initials(preview.organizationName) || '—'}
              </span>
              <div className="min-w-0">
                <p className="truncate text-base font-semibold">{preview.organizationName}</p>
                <p className="mt-0.5 truncate text-[0.8125rem] text-muted-foreground">
                  {preview.groupName ?? preview.email}
                </p>
              </div>
            </div>
            <dl className="grid gap-x-4 gap-y-1.5 border-t pt-3 text-sm">
              <dt className="text-muted-foreground">{t('role_in_space')}</dt>
              <dd>{preview.orgRoleName}</dd>
              <dt className="text-muted-foreground">{t('invited_email')}</dt>
              <dd className="truncate">{preview.email}</dd>
            </dl>
          </div>
        ) : null}

        {invalid ? <SetupFormError id="setup-invite-error" message={t('invalid')} /> : null}
        {!invalid && used ? (
          <SetupFormError id="setup-invite-error" message={t('already_used')} />
        ) : null}
        {classInvite ? (
          <SetupFormError id="setup-invite-error" message={t('class_invite')} />
        ) : null}
        {serverError ? <SetupFormError message={serverMessage} /> : null}

        <SetupFormActions
          backLabel={tAction('back')}
          submitLabel={
            error?.kind === 'server' || error?.kind === 'org-full' ? t('retry') : t('submit')
          }
          submitting={isSubmitting}
          disabled={blockedReason !== undefined}
          disabledReason={blockedReason}
          onBack={onBack}
        />
      </form>
    </div>
  );
}
