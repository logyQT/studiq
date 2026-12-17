'use client';

import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Input, Label } from '@studiq/ui';
import { KeyRound, Loader2, Trash2 } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { useAuth } from '@/components/providers/AuthProvider';
import { useAiByokCapability, useStoredAiKey } from '@/hooks/use-ai-access';
import { removeAiByok, saveAiByok } from '@/lib/ai-byok';
import { formatDateTime } from '@/lib/datetime';

/**
 * The staging-only "bring your own key" setting. It renders nothing on every
 * other deployment: the capability endpoint is the only gate, and a disabled or
 * failed read draws no card at all.
 *
 * The field is write-only after a save — the stored value never comes back into
 * the input — and the panel offers no base URL or model: the server owns both.
 */
export function AiByokCard() {
  const t = useTranslations('AccountPage');
  const locale = useLocale();
  const { user } = useAuth();
  const { data: capability } = useAiByokCapability();
  const stored = useStoredAiKey();
  const [draft, setDraft] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  if (capability?.enabled !== true) return null;

  function handleSave() {
    setIsSaving(true);
    const saved = saveAiByok(user?.id, draft);
    setIsSaving(false);
    if (!saved) {
      toast.error(t('byok_save_failed'));
      return;
    }
    setDraft('');
    toast.success(t('byok_saved'));
  }

  function handleRemove() {
    removeAiByok(user?.id);
    toast.success(t('byok_removed'));
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {t('byok_title')}
          <Badge variant="secondary">{t('byok_staging_badge')}</Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-muted-foreground text-sm">{t('byok_description')}</p>

        <div className="space-y-2">
          <Label htmlFor="byokApiKey">
            {stored ? t('byok_replace_label') : t('byok_key_label')}
          </Label>
          <div className="flex gap-2">
            <div className="relative flex-1">
              <KeyRound className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground pointer-events-none" />
              <Input
                id="byokApiKey"
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                placeholder={t('byok_placeholder')}
                className="pl-9"
              />
            </div>
            <Button onClick={handleSave} disabled={isSaving || !draft.trim()}>
              {isSaving && <Loader2 className="size-4 mr-2 animate-spin" />}
              {stored ? t('byok_replace') : t('byok_save')}
            </Button>
          </div>
        </div>

        <p className="text-muted-foreground text-xs">{t('byok_stored_on_device')}</p>

        {stored && (
          <div className="flex flex-wrap items-center gap-3">
            {stored.savedAt && (
              <span className="text-muted-foreground text-xs">
                {t('byok_saved_at', { date: formatDateTime(stored.savedAt, locale) })}
              </span>
            )}
            <Button variant="outline" size="sm" onClick={handleRemove}>
              <Trash2 className="size-4 mr-2" />
              {t('byok_remove')}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
