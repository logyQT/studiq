'use client';

import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Input, Label } from '@studiq/ui';
import { KeyRound, Loader2, Trash2 } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useAuth } from '@/components/providers/AuthProvider';
import { useAiByokCapability, useStoredAiKey } from '@/hooks/use-ai-access';
import {
  AI_BYOK_EFFORTS,
  isAiByokEffort,
  removeAiByok,
  saveAiByok,
  type AiByokEffort,
} from '@/lib/ai-byok';
import { formatDateTime } from '@/lib/datetime';

const EFFORT_LABEL_KEYS = {
  low: 'byok_effort_low',
  medium: 'byok_effort_medium',
  high: 'byok_effort_high',
} as const;

/**
 * The staging-only "bring your own key" setting. It renders nothing on every
 * other deployment: the capability endpoint is the only gate, and a disabled or
 * failed read draws no card at all.
 *
 * The API key is write-only after a save — the stored value never comes back
 * into the input. Endpoint, model and effort stay editable and are attached to
 * the same chat request; a blank one uses the server default.
 */
export function AiByokCard() {
  const t = useTranslations('AccountPage');
  const locale = useLocale();
  const { user } = useAuth();
  const { data: capability } = useAiByokCapability();
  const stored = useStoredAiKey();
  const [draft, setDraft] = useState('');
  const [draftBaseUrl, setDraftBaseUrl] = useState('');
  const [draftModel, setDraftModel] = useState('');
  const [draftEffort, setDraftEffort] = useState<AiByokEffort | ''>('');
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setDraftBaseUrl(stored?.baseUrl ?? '');
    setDraftModel(stored?.model ?? '');
    setDraftEffort(stored?.reasoningEffort ?? '');
  }, [stored]);

  if (capability?.enabled !== true) return null;

  function handleSave() {
    setIsSaving(true);
    const saved = saveAiByok(user?.id, {
      apiKey: draft.trim() || stored?.apiKey || '',
      baseUrl: draftBaseUrl,
      model: draftModel,
      reasoningEffort: draftEffort,
    });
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
                placeholder={stored ? t('byok_keep_key_placeholder') : t('byok_placeholder')}
                className="pl-9"
              />
            </div>
            <Button onClick={handleSave} disabled={isSaving || (!draft.trim() && !stored)}>
              {isSaving && <Loader2 className="size-4 mr-2 animate-spin" />}
              {stored ? t('byok_replace') : t('byok_save')}
            </Button>
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="byokBaseUrl">{t('byok_base_url_label')}</Label>
            <Input
              id="byokBaseUrl"
              type="url"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              value={draftBaseUrl}
              onChange={(event) => setDraftBaseUrl(event.target.value)}
              placeholder={t('byok_base_url_placeholder')}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="byokModel">{t('byok_model_label')}</Label>
            <Input
              id="byokModel"
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={draftModel}
              onChange={(event) => setDraftModel(event.target.value)}
              placeholder={t('byok_model_placeholder')}
            />
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor="byokEffort">{t('byok_effort_label')}</Label>
          <select
            id="byokEffort"
            className="bg-card border-input h-9 w-full rounded-md border px-3 text-sm"
            value={draftEffort}
            onChange={(event) => {
              const value = event.target.value;
              setDraftEffort(isAiByokEffort(value) ? value : '');
            }}
          >
            <option value="">{t('byok_effort_default')}</option>
            {AI_BYOK_EFFORTS.map((effort) => (
              <option key={effort} value={effort}>
                {t(EFFORT_LABEL_KEYS[effort])}
              </option>
            ))}
          </select>
        </div>

        <p className="text-muted-foreground text-xs">{t('byok_config_hint')}</p>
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
