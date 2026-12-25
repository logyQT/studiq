'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { APP_ERRORS } from '@studiq/server/lib/errors';
import { type RegisterInput, RegisterSchema } from '@studiq/server/models/auth.model';
import { Form } from '@studiq/ui';
import { ArrowRight, ChevronRight, Loader2, Lock, Mail, User } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { CtaButton } from '@/components/marketing/ui/cta-button';
import { AuthField } from '@/components/shared/auth-field';
import { FOCUS_RING } from '@/components/shared/focus-ring';
import { ApiError, apiPost } from '@/lib/api';
import { translateErrorCode } from '@/lib/error-messages';
import { cn } from '@/lib/utils';

export function RegisterForm({
  registrationDisabled = false,
  intent,
}: {
  registrationDisabled?: boolean;
  intent?: string;
}) {
  const t = useTranslations('RegisterPage');
  const tErr = useTranslations('Errors');
  const [isSuccess, setIsSuccess] = useState(false);

  const form = useForm<RegisterInput>({
    resolver: zodResolver(RegisterSchema),
    defaultValues: { name: '', email: '', password: '' },
  });

  const isLoading = form.formState.isSubmitting;

  async function onSubmit(data: RegisterInput) {
    try {
      await apiPost('/api/v1/auth/register', intent ? { ...data, intent } : data);
      setIsSuccess(true);
    } catch (error) {
      toast.error(
        translateErrorCode(
          tErr,
          error instanceof ApiError ? error.code : APP_ERRORS.INTERNAL_SERVER.code,
        ),
      );
    }
  }

  if (registrationDisabled) {
    return (
      <>
        <h2 className="text-h3 font-semibold text-balance">{t('registration_disabled_title')}</h2>
        <div className="mt-6 flex items-start gap-3 rounded-panel border border-border bg-muted/40 p-4">
          <Lock aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">{t('registration_disabled_description')}</p>
        </div>
        <div className="mt-8">
          <CtaButton href="/login" tone="primary" fullWidth>
            {t('back_to_login')}
          </CtaButton>
        </div>
      </>
    );
  }

  return (
    <>
      {/*
       * The returning visitor's exit is a link, not a second button: the submit below
       * stays the page's only action. Hidden in the success state, where it would ask
       * a question the visitor has just answered while `/login` is already offered.
       */}
      {!isSuccess && (
        <p className="mb-8 flex items-baseline justify-end gap-1.5 text-sm">
          <span className="text-muted-foreground">{t('have_account')}</span>
          <Link
            href="/login"
            className={cn(
              'inline-flex min-h-6 items-center gap-1 font-semibold text-primary underline-offset-4 hover:underline',
              FOCUS_RING,
            )}
          >
            {t('login_link')}
            <ArrowRight aria-hidden className="size-4" />
          </Link>
        </p>
      )}

      <h2 className="text-h3 font-semibold text-balance">
        {isSuccess ? t('success_header') : t('header')}
      </h2>
      <p className="mt-2 text-sm text-muted-foreground">
        {isSuccess ? t('success_description') : t('sub_header')}
      </p>

      {isSuccess ? (
        <div className="mt-8 space-y-4">
          {/* `--success` is the audited confirmation colour (5.16:1 on paper). */}
          <div className="flex items-start gap-3 rounded-panel border border-success/30 bg-success/5 p-4">
            <Mail aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
            <p className="text-sm font-medium text-success">{t('SUCCESS_ACTIVATION_LINK_SENT')}</p>
          </div>

          <p className="text-sm text-muted-foreground">{t('activation_instructions')}</p>

          {/* The submit is gone, so this is the screen's single action. */}
          <CtaButton href="/login" tone="primary" fullWidth>
            {t('back_to_login')}
          </CtaButton>
        </div>
      ) : (
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="mt-8 space-y-4">
            <AuthField
              control={form.control}
              name="name"
              label={t('name_label')}
              icon={User}
              placeholder={t('name_placeholder')}
              autoComplete="name"
              disabled={isLoading}
            />
            <AuthField
              control={form.control}
              name="email"
              label={t('email_label')}
              icon={Mail}
              placeholder={t('email_placeholder')}
              // No `type="email"`: native validation would pre-empt the Zod message.
              autoComplete="email"
              disabled={isLoading}
            />
            <AuthField
              control={form.control}
              name="password"
              label={t('password_label')}
              icon={Lock}
              type="password"
              autoComplete="new-password"
              description={t('password_hint')}
              disabled={isLoading}
            />
            {/*
             * Cobalt, not `signal`: this page's accent is the panel's underline, so
             * the action takes the brand fill and the two never compete at button
             * scale (DESIGN.md §Dosage).
             */}
            <CtaButton submit tone="primary" fullWidth disabled={isLoading}>
              {t('register_button')}
              {/* Both glyphs are decorative: the button's name stays the label alone. */}
              {isLoading ? (
                <Loader2 aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
              ) : (
                <ChevronRight aria-hidden className="size-4" />
              )}
            </CtaButton>
          </form>
        </Form>
      )}
    </>
  );
}
