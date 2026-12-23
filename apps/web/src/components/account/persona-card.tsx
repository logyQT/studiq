'use client';

import { AccountType } from '@studiq/authz';
import { Button, Card, CardContent, CardHeader, CardTitle } from '@studiq/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { useAuth } from '@/components/providers/AuthProvider';
import { changePersona, type PersonaChange } from '@/lib/persona-change';
import { invalidateAuthority } from '@/lib/query-cache';

const PERSONAS = [AccountType.STUDENT, AccountType.EDUCATOR, AccountType.MANAGER] as const;

/** The account-wide persona, apart from the role in an organization (#2032). */
export function PersonaCard() {
  const t = useTranslations('AccountPage');
  const { claimedAccountType, refresh } = useAuth();
  const queryClient = useQueryClient();
  const router = useRouter();
  const [picked, setPicked] = useState<AccountType | null>(null);
  const [problem, setProblem] = useState<Exclude<PersonaChange, 'changed'> | null>(null);
  const [saving, setSaving] = useState(false);

  // An untyped account chooses its first persona in `/setup`, not here.
  if (!claimedAccountType) return null;

  const selected = picked ?? claimedAccountType;

  async function save() {
    setSaving(true);
    setProblem(null);
    const result = await changePersona(selected);
    if (result === 'changed') {
      // The new claim, what it grants, and the server layouts that read it.
      await refresh();
      invalidateAuthority(queryClient);
      router.refresh();
      setPicked(null);
      toast.success(t('persona_changed'));
    } else {
      setProblem(result);
    }
    setSaving(false);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('persona_title')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">{t('persona_hint')}</p>
        <fieldset className="space-y-2" disabled={saving}>
          <legend className="sr-only">{t('persona_title')}</legend>
          {PERSONAS.map((persona) => (
            <label
              key={persona}
              className="flex min-h-11 cursor-pointer items-center gap-2 text-sm"
            >
              <input
                type="radio"
                name="persona"
                value={persona}
                checked={selected === persona}
                onChange={() => {
                  setPicked(persona);
                  setProblem(null);
                }}
                className="size-4"
              />
              <span>{t(`persona_${persona}`)}</span>
            </label>
          ))}
        </fieldset>
        {problem && (
          <p role="alert" className="text-sm text-destructive">
            {t(`persona_${problem}`)}
          </p>
        )}
        {/* After a lost refresh the picked persona may already be stored: the send stays open. */}
        <Button
          onClick={() => void save()}
          disabled={saving || (selected === claimedAccountType && problem !== 'retry')}
        >
          {saving && <Loader2 className="size-4 mr-2 animate-spin" />}
          {problem === 'retry' ? t('persona_try_again') : t('persona_save')}
        </Button>
      </CardContent>
    </Card>
  );
}
