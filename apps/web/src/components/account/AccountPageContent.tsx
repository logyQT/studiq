'use client';

import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
  Label,
  Separator,
  UserAvatar,
} from '@studiq/ui';
import { Loader2, Lock, Mail, PenLine, User } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { useAuth } from '@/components/providers/AuthProvider';
import { AiByokCard } from '@/components/account/ai-byok-card';
import { PersonaSection } from '@/components/account/persona-section';
import { useAccountProfileName } from '@/hooks/use-account-name';
import { useOrgs } from '@/hooks/use-orgs';
import { resolveAccountName } from '@/lib/account-name';
import { ApiError, apiPost, apiPut, getFieldErrorCode, getFieldErrorCodes } from '@/lib/api';
import { formatDate } from '@/lib/datetime';
import { invalidateAfterWrite } from '@/lib/query-cache';
import { accountKeys } from '@/lib/query-keys';
import { PageHeading } from '@/components/shared/page-heading';

export function AccountPageContent() {
  const t = useTranslations('AccountPage');
  const tErr = useTranslations('Errors');
  const locale = useLocale();
  const { user, refresh } = useAuth();
  const { activeOrg } = useOrgs();
  const queryClient = useQueryClient();
  const profileName = useAccountProfileName();
  // `user_metadata` is an untyped Supabase map; `name` must be narrowed.
  const metadataName =
    typeof user?.user_metadata.name === 'string' ? user.user_metadata.name : undefined;
  // The stored name is `profiles.full_name`; the sign-up metadata is the
  // fallback while the read is pending and for a row that predates the backfill.
  const storedName = profileName ?? metadataName;

  // `null` until the user edits, so the field follows the stored name as it loads (hard reload)
  // without overwriting what has been typed.
  const [draftName, setDraftName] = useState<string | null>(null);
  const name = draftName ?? storedName ?? '';
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isSavingName, setIsSavingName] = useState(false);
  const [isSavingPassword, setIsSavingPassword] = useState(false);

  const userName = resolveAccountName({ profileName, metadataName, email: user?.email });
  // `account_type` is part of the untyped Supabase map too; only a string is renderable.
  const rawRole: unknown = activeOrg?.orgRoleName ?? user?.app_metadata.account_type;
  const role = typeof rawRole === 'string' ? rawRole : '';
  const createdAt = user?.created_at ? formatDate(user.created_at, locale) : '';

  async function handleSaveName() {
    if (!name.trim() || name === storedName) return;
    setIsSavingName(true);
    try {
      await apiPut('/api/v1/auth/profile', { name: name.trim() });
      // The save writes the profile row first; refetch it and the session's
      // metadata so every surface shows the same name without a reload.
      await Promise.all([refresh(), invalidateAfterWrite(queryClient, accountKeys.profile)]);
      toast.success(t('name_saved'));
      setDraftName(null);
    } catch (err) {
      const validationCode = getFieldErrorCode(err, 'name');
      toast.error(
        validationCode && tErr.has(validationCode) ? tErr(validationCode) : t('name_update_failed'),
      );
    } finally {
      setIsSavingName(false);
    }
  }

  async function handleUpdatePassword() {
    if (newPassword !== confirmPassword) {
      toast.error(t('password_mismatch'));
      return;
    }
    if (!currentPassword || !newPassword || !confirmPassword) return;
    if (newPassword === currentPassword) {
      toast.error(tErr('ERROR_SAME_PASSWORD'));
      return;
    }
    setIsSavingPassword(true);
    try {
      await apiPost('/api/v1/auth/password/update', {
        currentPassword,
        password: newPassword,
        confirmPassword,
      });
      toast.success(t('password_updated'));
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (err) {
      // The API returns every violated password rule in `issues.properties.password.errors`;
      // surface them so the user knows what to fix instead of a generic failure.
      const reasons = getFieldErrorCodes(err, 'password')
        .filter((code) => tErr.has(code))
        .map((code) => tErr(code));

      if (reasons.length > 0) {
        toast.error(reasons.join(' '));
      } else if (err instanceof ApiError && err.code === 'INVALID_CURRENT_PASSWORD') {
        toast.error(t('invalid_current_password'));
      } else if (err instanceof ApiError && err.code === 'RATE_LIMITED') {
        toast.error(t('too_many_attempts'));
      } else {
        toast.error(t('password_update_failed'));
      }
    } finally {
      setIsSavingPassword(false);
    }
  }

  function handleAvatarClick() {
    toast.info(t('avatar_coming_soon'));
  }

  return (
    <div className="max-w-2xl space-y-6">
      <PageHeading title={t('title')} subtitle={t('subtitle')} />

      <Card>
        <CardHeader>
          <CardTitle>{t('avatar_label')}</CardTitle>
        </CardHeader>
        <CardContent>
          <button type="button" onClick={handleAvatarClick} className="group relative inline-flex">
            <UserAvatar
              name={userName}
              email={user?.email}
              size={80}
              className="size-20 rounded-full"
            />
            <div className="absolute inset-0 flex items-center justify-center rounded-full bg-black/40 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
              <div className="flex flex-col items-center gap-1 text-white">
                <PenLine className="size-5" />
                <span className="text-[10px] font-medium">{t('update_avatar')}</span>
              </div>
            </div>
          </button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('name_label')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="name">{t('name_label')}</Label>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <User className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground pointer-events-none" />
                <Input
                  id="name"
                  value={name}
                  onChange={(e) => setDraftName(e.target.value)}
                  className="pl-9"
                />
              </div>
              <Button
                onClick={handleSaveName}
                disabled={isSavingName || !name.trim() || name === storedName}
              >
                {isSavingName && <Loader2 className="size-4 mr-2 animate-spin" />}
                {isSavingName ? t('saving') : t('save_name')}
              </Button>
            </div>
          </div>

          <Separator />

          <div className="space-y-2">
            <Label>{t('email_label')}</Label>
            <div className="relative">
              <Mail className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground pointer-events-none" />
              <Input value={user?.email || ''} readOnly className="pl-9 bg-muted" />
            </div>
          </div>

          <Separator />

          <div className="flex items-center gap-4">
            <div>
              <Label className="text-sm text-muted-foreground">{t('role_label')}</Label>
              <p className="font-medium mt-0.5">
                <Badge variant="secondary">{role}</Badge>
              </p>
            </div>
            {createdAt && (
              <div>
                <Label className="text-sm text-muted-foreground">{t('member_since')}</Label>
                <p className="font-medium mt-0.5">{createdAt}</p>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      <PersonaSection />

      <AiByokCard />

      <Card>
        <CardHeader>
          <CardTitle>{t('password_section')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="currentPassword">{t('current_password')}</Label>
            <div className="relative">
              <Lock className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground pointer-events-none" />
              <Input
                id="currentPassword"
                type="password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="pl-9"
              />
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="newPassword">{t('new_password')}</Label>
            <div className="relative">
              <Lock className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground pointer-events-none" />
              <Input
                id="newPassword"
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="pl-9"
                aria-describedby="password-requirements"
              />
            </div>
            <p id="password-requirements" className="text-muted-foreground text-xs">
              {t('password_requirements')}
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="confirmPassword">{t('confirm_password')}</Label>
            <div className="relative">
              <Lock className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground pointer-events-none" />
              <Input
                id="confirmPassword"
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="pl-9"
              />
            </div>
          </div>
          <Button
            onClick={handleUpdatePassword}
            disabled={isSavingPassword || !currentPassword || !newPassword || !confirmPassword}
          >
            {isSavingPassword && <Loader2 className="size-4 mr-2 animate-spin" />}
            {isSavingPassword ? t('saving') : t('update_password')}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
