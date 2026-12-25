'use client';

import { AccountType } from '@studiq/authz';
import { AlertCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Suspense, type ReactNode } from 'react';
import { SetupActionStep } from '@/components/setup/setup-action-step';
import { SetupCreateForm } from '@/components/setup/setup-create-form';
import { SetupDone } from '@/components/setup/setup-done';
import { SetupJoinForm } from '@/components/setup/setup-join-form';
import { SetupRail } from '@/components/setup/setup-rail';
import { SetupRefresh } from '@/components/setup/setup-refresh';
import { SetupTypeStep } from '@/components/setup/setup-type-step';
import { useSetupFlow } from '@/hooks/use-setup-flow';

function mark(chunks: ReactNode) {
  return <span className="font-semibold text-primary">{chunks}</span>;
}

export default function SetupPage() {
  return (
    <Suspense fallback={<SetupShellSkeleton />}>
      <SetupShell />
    </Suspense>
  );
}

function SetupShell() {
  const t = useTranslations('Setup');
  const flow = useSetupFlow();
  const { state, persona, progress } = flow;

  // ADR-0016 §4.1: an untyped caller carrying a token has exactly one action —
  // join — and the accept types it from the invitation row. There is no type
  // card and no earlier step, so the form is the whole step.
  const untypedJoin = state.step === 'action' && !persona;
  const isJoinForm = untypedJoin || (flow.formOpen && flow.selectedAction === 'join');
  const note = (() => {
    if (state.step === 'type') return t('rail.note_type');
    if (state.step === 'action') {
      if (isJoinForm) return t('rail.note_join');
      if (persona === AccountType.STUDENT) return t('rail.note_student');
      if (persona === AccountType.EDUCATOR) return t('rail.note_educator');
      if (persona === AccountType.MANAGER) return t('rail.note_manager');
      return '';
    }
    return '';
  })();

  const roleLabel =
    persona === AccountType.STUDENT
      ? t('rail.role_student')
      : persona === AccountType.EDUCATOR
        ? t('rail.role_educator')
        : persona === AccountType.MANAGER
          ? t('rail.role_manager')
          : null;

  // Only the type and action steps carry a first-run sentence. While the claim
  // is unknown the loading block is the one live region; on a failed read the
  // rail states the failure beside the alert block. The join step is not "set
  // up your space": the caller joins a space that already exists (#1877). The
  // refresh state states its own repair, because the row already knows the persona.
  const status =
    state.step === 'loading' || state.step === 'done'
      ? null
      : state.step === 'error'
        ? t('rail.status_error')
        : state.step === 'refresh'
          ? t('rail.status_refresh')
          : state.step === 'action'
            ? isJoinForm
              ? t.rich('rail.status_join', { mark })
              : t.rich('rail.status_action', { mark })
            : t('rail.status_type');

  const selected =
    flow.selectedAction ??
    (state.step === 'action'
      ? (state.pendingAction ?? (persona === AccountType.MANAGER ? 'create' : null))
      : null);

  return (
    <div className="min-h-svh bg-app-surface text-foreground">
      <div className="grid min-h-svh lg:grid-cols-[380px_1fr]">
        <SetupRail
          status={status}
          note={note}
          progress={progress}
          role={state.step === 'done' && roleLabel ? roleLabel : undefined}
          onSignOut={() => {
            void flow.signOut();
          }}
        />

        <main className="flex items-start px-4 py-10 lg:items-center lg:px-12 lg:py-14">
          <div className="mx-auto w-full max-w-[640px]">
            {state.step === 'loading' ? <SetupLoading /> : null}

            {state.step === 'error' ? (
              <div className="flex flex-col items-start gap-5" role="alert">
                <span
                  aria-hidden="true"
                  className="grid size-11 place-items-center rounded-full bg-destructive/10 text-destructive"
                >
                  <AlertCircle className="size-5" />
                </span>
                <h1 className="text-2xl font-semibold tracking-tight lg:text-3xl">
                  {t('errors.load_title')}
                </h1>
                <p className="max-w-[54ch] leading-relaxed text-muted-foreground">
                  {t('errors.load_body')}
                </p>
                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={() => flow.retry()}
                    className="inline-flex min-h-11 items-center justify-center rounded bg-primary px-5 text-[0.9375rem] font-semibold text-primary-foreground hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                  >
                    {t('errors.try_again')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void flow.signOut();
                    }}
                    className="inline-flex min-h-11 items-center justify-center rounded border border-input px-5 text-[0.9375rem] font-semibold hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                  >
                    {t('errors.sign_out')}
                  </button>
                </div>
              </div>
            ) : null}

            {state.step === 'type' ? (
              <SetupTypeStep
                onSelectPersona={flow.selectPersona}
                onSelectInstitution={flow.selectInstitution}
                institutionMarked={state.preselect === 'institution'}
              />
            ) : null}

            {state.step === 'refresh' ? (
              <SetupRefresh
                isRefreshing={flow.isRefreshing}
                failed={flow.refreshFailed}
                onRefresh={() => {
                  void flow.refreshClaim();
                }}
                onSignOut={() => {
                  void flow.signOut();
                }}
              />
            ) : null}

            {state.step === 'action' ? (
              persona ? (
                <SetupActionStep
                  persona={persona}
                  actions={state.actions}
                  selectedAction={selected}
                  formOpen={flow.formOpen}
                  canGoBack={flow.claim === null}
                  onSelectAction={flow.chooseAction}
                  onNext={flow.next}
                  onBack={flow.back}
                  onSkip={() => {
                    void flow.skip();
                  }}
                >
                  {isJoinForm ? (
                    <SetupJoinForm
                      initialToken={flow.intentToken ?? undefined}
                      isSubmitting={flow.isSubmitting}
                      error={flow.submitError}
                      onSubmit={flow.submitJoin}
                      onBack={flow.back}
                      onClearError={flow.clearError}
                    />
                  ) : null}
                  {flow.formOpen && flow.selectedAction === 'create' ? (
                    <SetupCreateForm
                      persona={persona}
                      isSubmitting={flow.isSubmitting}
                      error={flow.submitError}
                      onSubmit={flow.submitCreate}
                      onBack={flow.back}
                      onClearError={flow.clearError}
                    />
                  ) : null}
                </SetupActionStep>
              ) : (
                <SetupJoinForm
                  initialToken={flow.intentToken ?? undefined}
                  isSubmitting={flow.isSubmitting}
                  error={flow.submitError}
                  onSubmit={flow.submitJoin}
                  onClearError={flow.clearError}
                />
              )
            ) : null}

            {state.step === 'done' && persona ? (
              <SetupDone
                persona={persona}
                destination={flow.destination}
                onGo={flow.goToDestination}
              />
            ) : null}
          </div>
        </main>
      </div>
    </div>
  );
}

function SetupLoading() {
  const t = useTranslations('Setup');

  return (
    <output
      className="block w-full max-w-[560px] space-y-4"
      aria-busy="true"
      aria-label={t('common_loading')}
    >
      <span className="block h-8 w-3/4 animate-pulse rounded bg-muted" />
      <span className="block h-4 w-full animate-pulse rounded bg-muted" />
      <span className="block h-24 w-full animate-pulse rounded-lg bg-muted" />
    </output>
  );
}

function SetupShellSkeleton() {
  return (
    <div className="min-h-svh bg-app-surface">
      <div className="grid min-h-svh lg:grid-cols-[380px_1fr]">
        <div className="border-b-2 border-primary bg-muted p-4 lg:border-b-0 lg:border-r-2 lg:p-7">
          <div className="h-6 w-28 animate-pulse rounded bg-secondary" />
        </div>
        <div className="flex items-center px-4 py-10 lg:px-12 lg:py-14">
          <div className="mx-auto w-full max-w-[640px]">
            <SetupLoading />
          </div>
        </div>
      </div>
    </div>
  );
}
