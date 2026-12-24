'use client';

import { AccountType, isAccountType } from '@studiq/authz';
import {
  Alert,
  AlertDescription,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Label,
  RadioGroup,
  RadioGroupItem,
} from '@studiq/ui';
import { Loader2 } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useAuth } from '@/components/providers/AuthProvider';
import { useOrgs } from '@/hooks/use-orgs';
import {
  classifyPersonaChangeError,
  otherPersonas,
  resolveAccountPersona,
  type PersonaChangeError,
} from '@/lib/account-persona';
import { apiPost } from '@/lib/api';
import { invalidateAuthority } from '@/lib/query-cache';

/**
 * The persona switch of the shared account page (ADR-0016 §4.12). The current
 * persona stays apart from the org role badge; selecting another persona only
 * opens the consequence and the confirm, and nothing is written before it.
 */
export function PersonaSection() {
  const t = useTranslations('AccountPage');
  const { user, claimedAccountType, refresh } = useAuth();
  const { orgs, isPending: orgsPending, isError: orgsError } = useOrgs();
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<AccountType | null>(null);
  const [error, setError] = useState<PersonaChangeError | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [changedPersona, setChangedPersona] = useState<AccountType | null>(null);

  const rawMetadata: unknown = user?.app_metadata.account_type;
  const current = resolveAccountPersona(claimedAccountType, rawMetadata);
  if (!current) return null;

  function selectPersona(value: string) {
    if (!isAccountType(value) || value === current) return;
    setSelected(value);
    setError(null);
    setChangedPersona(null);
  }

  async function changePersona(target: AccountType) {
    setIsSaving(true);
    setError(null);
    try {
      await apiPost('/api/v1/setup/account-type', { accountType: target, mode: 'change' });
      invalidateAuthority(queryClient);
      await Promise.all([
        refresh(),
        queryClient.invalidateQueries({ queryKey: ['me', 'plan'] }),
        queryClient.invalidateQueries({ queryKey: ['me', 'personal-plan'] }),
      ]);
      setSelected(null);
      setChangedPersona(target);
    } catch (caught) {
      setError(classifyPersonaChangeError(caught));
    } finally {
      setIsSaving(false);
    }
  }

  function confirmChange() {
    if (!selected) return;
    void changePersona(selected);
  }

  const choices = otherPersonas(current);
  const orgsSettledEmpty = !orgsPending && !orgsError && orgs.length === 0;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('persona_title')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div>
          <p className="text-sm text-muted-foreground">{t('persona_current_label')}</p>
          <p className="font-medium mt-0.5">{t(`persona_${current}`)}</p>
        </div>

        <div className="space-y-2">
          <p id="persona-choose-label" className="text-sm text-muted-foreground">
            {t('persona_choose_label')}
          </p>
          <RadioGroup
            aria-labelledby="persona-choose-label"
            value={selected ?? ''}
            onValueChange={selectPersona}
            disabled={isSaving}
            className="gap-2"
          >
            {choices.map((persona) => (
              <div
                key={persona}
                className="flex items-start gap-3 rounded-lg border border-input p-3"
              >
                <RadioGroupItem
                  value={persona}
                  id={`persona-${persona}`}
                  aria-describedby={`persona-${persona}-desc`}
                  className="mt-0.5"
                />
                <div className="space-y-1">
                  <Label htmlFor={`persona-${persona}`} className="cursor-pointer">
                    {t(`persona_${persona}`)}
                  </Label>
                  <p id={`persona-${persona}-desc`} className="text-muted-foreground text-xs">
                    {t(`persona_${persona}_desc`)}
                  </p>
                </div>
              </div>
            ))}
          </RadioGroup>
        </div>

        {error === 'conflict' ? (
          <Alert variant="destructive">
            <AlertDescription>{t('persona_conflict')}</AlertDescription>
          </Alert>
        ) : null}
        {error === 'refresh' ? (
          <Alert>
            <AlertDescription>{t('persona_refresh_failed')}</AlertDescription>
          </Alert>
        ) : null}
        {error === 'generic' ? (
          <Alert variant="destructive">
            <AlertDescription>{t('persona_failed')}</AlertDescription>
          </Alert>
        ) : null}

        {selected ? (
          <div className="space-y-3 rounded-lg border border-border p-4">
            <div className="space-y-1">
              <p className="text-sm">
                {selected === AccountType.MANAGER
                  ? t('persona_consequence_manager', { persona: t(`persona_${selected}`) })
                  : t('persona_consequence_plan', { persona: t(`persona_${selected}`) })}
              </p>
              {orgsSettledEmpty &&
              (selected === AccountType.EDUCATOR || selected === AccountType.MANAGER) ? (
                <p className="text-sm text-muted-foreground">
                  {selected === AccountType.EDUCATOR
                    ? t('persona_consequence_next_educator')
                    : t('persona_consequence_next_manager')}
                </p>
              ) : null}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={confirmChange} disabled={isSaving}>
                {isSaving && <Loader2 className="size-4 mr-2 animate-spin" />}
                {isSaving
                  ? t('persona_changing')
                  : error === 'refresh'
                    ? t('persona_retry')
                    : t('persona_confirm')}
              </Button>
              {error === 'refresh' ? null : (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setSelected(null);
                    setError(null);
                  }}
                  disabled={isSaving}
                >
                  {t('persona_cancel')}
                </Button>
              )}
            </div>
          </div>
        ) : null}

        {changedPersona ? (
          <output className="block text-sm text-success">
            {t('persona_changed', { persona: t(`persona_${changedPersona}`) })}
          </output>
        ) : null}
      </CardContent>
    </Card>
  );
}
