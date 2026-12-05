'use client';

import { Badge, Button, CardHeader, CardTitle } from '@studiq/ui';
import type { LucideIcon } from 'lucide-react';
import type { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

type Translator = ReturnType<typeof useTranslations>;

/** The title row every section on the group page shares. */
export function GroupSectionHeader({
  icon: Icon,
  title,
  action,
}: {
  icon: LucideIcon;
  title: string;
  action?: ReactNode;
}) {
  return (
    <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
      <CardTitle className="flex items-center gap-2">
        <Icon className="h-5 w-5" aria-hidden="true" />
        {title}
      </CardTitle>
      {action}
    </CardHeader>
  );
}

/** The per-section Cancel and Save pair; both stay disabled while the draft equals the loaded data. */
export function GroupSectionFooter({
  dirty,
  saving,
  onCancel,
  onSave,
  t,
}: {
  dirty: boolean;
  saving: boolean;
  onCancel: () => void;
  onSave: () => void;
  t: Translator;
}) {
  return (
    <div className="flex items-center justify-end gap-2">
      <Button type="button" variant="outline" disabled={!dirty || saving} onClick={onCancel}>
        {t('cancel')}
      </Button>
      <Button type="button" disabled={!dirty || saving} onClick={onSave}>
        {saving ? t('saving') : t('save')}
      </Button>
    </div>
  );
}

/** The member and teacher totals the header and the names-hidden fallback both show. */
export function GroupCounts({
  memberCount,
  teacherCount,
  t,
}: {
  memberCount: number;
  teacherCount: number;
  t: Translator;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <Badge variant="secondary">{t('member_count', { count: memberCount })}</Badge>
      <Badge variant="secondary">{t('teacher_count', { count: teacherCount })}</Badge>
    </div>
  );
}
