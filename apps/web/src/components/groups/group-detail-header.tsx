'use client';

import {
  Badge,
  Button,
  Card,
  CardContent,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
} from '@studiq/ui';
import { Pencil, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import type { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { SrLabel } from '@/components/shared/sr-label';
import { useApiMutation } from '@/hooks/use-api';
import { apiDelete, apiPut } from '@/lib/api';
import { type GroupSummary, groupNameError, isHeaderEscape } from '@/lib/group-detail';
import { groupKeys } from '@/lib/query-keys';

type Translator = ReturnType<typeof useTranslations>;

interface GroupDetailHeaderProps {
  group: GroupSummary;
  canEdit: boolean;
  orgId: string | undefined;
  basePath: string;
  t: Translator;
}

export function GroupDetailHeader({ group, canEdit, orgId, basePath, t }: GroupDetailHeaderProps) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [name, setName] = useState(group.name);
  const [description, setDescription] = useState(group.description ?? '');
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const focusEditOnExit = useRef(false);

  useEffect(() => {
    if (editing) nameInputRef.current?.focus();
  }, [editing]);

  useEffect(() => {
    const form = editing ? formRef.current : null;
    if (!form) return () => {};
    function cancelOnEscape(event: KeyboardEvent) {
      if (!isHeaderEscape(event)) return;
      event.preventDefault();
      focusEditOnExit.current = true;
      setEditing(false);
    }
    form.addEventListener('keydown', cancelOnEscape);
    return () => form.removeEventListener('keydown', cancelOnEscape);
  }, [editing]);

  useEffect(() => {
    if (!editing && focusEditOnExit.current) {
      focusEditOnExit.current = false;
      editButtonRef.current?.focus();
    }
  }, [editing]);

  const saveMutation = useApiMutation<void, { name: string; description: string | null }>({
    mutationFn: async (data) => {
      await apiPut<unknown>(`/api/v1/organization/groups/${group.id}`, data);
    },
    invalidateKeys: [groupKeys.list(orgId)],
  });
  const deleteMutation = useApiMutation<void, void>({
    mutationFn: () => apiDelete(`/api/v1/organization/groups/${group.id}`),
    invalidateKeys: [groupKeys.list(orgId)],
  });

  const nameError = groupNameError(name);
  const trimmedDescription = description.trim();
  const unchanged =
    name.trim() === group.name && trimmedDescription === (group.description ?? '').trim();

  function startEditing() {
    setName(group.name);
    setDescription(group.description ?? '');
    setEditing(true);
  }

  function exitEditing() {
    focusEditOnExit.current = true;
    setEditing(false);
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (nameError || unchanged) return;
    try {
      await saveMutation.mutateAsync({
        name: name.trim(),
        description: trimmedDescription === '' ? null : trimmedDescription,
      });
      toast.success(t('group_updated'));
      exitEditing();
    } catch {
      toast.error(t('update_failed'));
    }
  }

  async function handleDelete() {
    try {
      await deleteMutation.mutateAsync();
      toast.success(t('group_deleted'));
      setDeleting(false);
      router.push(basePath);
    } catch {
      toast.error(t('delete_failed'));
    }
  }

  return (
    <Card>
      <CardContent className="space-y-3 pt-6">
        {editing ? (
          <form ref={formRef} onSubmit={handleSubmit} className="space-y-3">
            <div className="space-y-2">
              <Label htmlFor="group-name">{t('name_label')}</Label>
              <Input
                id="group-name"
                ref={nameInputRef}
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={64}
                required
              />
              {nameError && (
                <p className="text-sm text-destructive">
                  {t(nameError === 'required' ? 'name_required' : 'name_too_short')}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="group-description">{t('description_label')}</Label>
              <Input
                id="group-description"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" onClick={exitEditing}>
                {t('cancel')}
              </Button>
              <Button type="submit" disabled={!!nameError || unchanged || saveMutation.isPending}>
                {saveMutation.isPending ? t('saving') : t('save')}
              </Button>
            </div>
          </form>
        ) : (
          <>
            <div className="flex min-w-0 items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <h1 className="wrap-anywhere text-3xl font-bold tracking-tight" title={group.name}>
                  {group.name}
                </h1>
                {group.description && (
                  <p
                    className="wrap-anywhere text-sm text-muted-foreground"
                    title={group.description}
                  >
                    {group.description}
                  </p>
                )}
              </div>
              {canEdit && (
                <div className="flex shrink-0 gap-1">
                  <Button
                    ref={editButtonRef}
                    type="button"
                    variant="ghost"
                    size="icon"
                    title={t('edit_title')}
                    onClick={startEditing}
                  >
                    <Pencil className="h-4 w-4" aria-hidden="true" />
                    <SrLabel k="edit_group" values={{ name: group.name }} />
                  </Button>
                  <Dialog open={deleting} onOpenChange={setDeleting}>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      title={t('delete_title')}
                      onClick={() => setDeleting(true)}
                    >
                      <Trash2 className="h-4 w-4 text-destructive" aria-hidden="true" />
                      <SrLabel k="delete_group" values={{ name: group.name }} />
                    </Button>
                    <DialogContent>
                      <DialogHeader>
                        <DialogTitle>{t('delete_title')}</DialogTitle>
                        <DialogDescription>{t('delete_desc')}</DialogDescription>
                      </DialogHeader>
                      <DialogFooter>
                        <Button variant="outline" onClick={() => setDeleting(false)}>
                          {t('cancel')}
                        </Button>
                        <Button
                          variant="destructive"
                          disabled={deleteMutation.isPending}
                          onClick={() => void handleDelete()}
                        >
                          {t('delete')}
                        </Button>
                      </DialogFooter>
                    </DialogContent>
                  </Dialog>
                </div>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <Badge variant="secondary">{t('member_count', { count: group.memberCount })}</Badge>
              <Badge variant="secondary">{t('teacher_count', { count: group.teacherCount })}</Badge>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
