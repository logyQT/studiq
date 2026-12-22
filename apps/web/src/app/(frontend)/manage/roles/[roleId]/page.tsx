'use client';

import type { EntitlementProfile } from '@studiq/authz';
import { Button } from '@studiq/ui';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  type OrgRoleDetail,
  type RolePermission,
  RolePermissionEditor,
} from '@/components/manage/role-permission-editor';
import { ErrorState } from '@/components/shared/empty-state';
import { EntityNotFound } from '@/components/shared/entity-not-found';
import { useBreadcrumbLabel } from '@/hooks/use-breadcrumbs';
import { useOrgs } from '@/hooks/use-orgs';
import { useOrgScopedLoad } from '@/hooks/use-org-scoped-load';
import { usePermission } from '@/hooks/use-permission';
import { usePermissions } from '@/hooks/use-permissions';
import { ApiError, apiGet, apiPut } from '@/lib/api';
import { invalidateAuthority } from '@/lib/query-cache';

type LoadState = 'loading' | 'ready' | 'not-found' | 'error';

/** The permission matrix of one role on its own page, reachable by link and reload (#1820). */
export default function RolePermissionsPage() {
  const t = useTranslations('ManageRolesPage');
  const { roleId } = useParams<{ roleId: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const permission = usePermission();
  const { data: permissionsData } = usePermissions();
  const { activeOrg } = useOrgs();
  // The same gate as the list: without it the matrix is shown but cannot be saved.
  const canManage = permission('org.role.manage', { orgId: activeOrg?.id });
  const [role, setRole] = useState<OrgRoleDetail | null>(null);
  const [state, setState] = useState<LoadState>('loading');
  const backRef = useRef<HTMLAnchorElement>(null);

  const load = useCallback(async () => {
    setState('loading');
    try {
      setRole(await apiGet<OrgRoleDetail>(`/api/v1/organization/roles/${roleId}`));
      setState('ready');
    } catch (error) {
      setState(error instanceof ApiError && error.status === 404 ? 'not-found' : 'error');
    }
  }, [roleId]);

  useOrgScopedLoad(load);
  useBreadcrumbLabel(roleId, role?.name);
  // The first control takes focus once the page has loaded, as on a dialog that opens.
  useEffect(() => {
    if (state === 'ready') backRef.current?.focus();
  }, [state]);

  async function handleSave(
    id: string,
    permissions: RolePermission[],
    entitlementProfile: EntitlementProfile | null,
  ) {
    try {
      // One request: the profile rides with the permission rows, so a failed
      // profile write can no longer leave a half-saved role behind a second PUT.
      await apiPut(`/api/v1/organization/roles/${id}/permissions`, {
        permissions,
        entitlementProfile,
      });
    } catch {
      toast.error(t('perms_save_failed'));
      return false;
    }
    toast.success(t('perms_saved'));
    // The saved role may be the caller's own (refused server-side) or a
    // colleague's: either way the nav and the editor gate must re-ask.
    invalidateAuthority(queryClient);
    router.push('/manage/roles');
    return true;
  }

  if (state === 'not-found') {
    return (
      <EntityNotFound
        titleKey="role_not_found"
        descriptionKey="role_not_found_desc"
        fallback={{ href: '/manage/roles', label: t('back_to_roles') }}
      />
    );
  }

  if (state === 'error') return <ErrorState onRetry={load} />;

  if (state === 'loading' || !role) {
    return (
      <div className="flex items-center justify-center h-64 text-muted-foreground">
        <Loader2 className="size-5 animate-spin mr-2" />
        {t('common_loading')}
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="flex items-start gap-3">
        <Button variant="ghost" size="icon" asChild className="shrink-0">
          <Link ref={backRef} href="/manage/roles" aria-label={t('back_to_roles')}>
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight break-words">
            {t('perms_title', { name: role.name })}
          </h1>
          {role.description && (
            <p className="text-sm text-muted-foreground break-words">{role.description}</p>
          )}
        </div>
      </div>
      <RolePermissionEditor
        key={role.id}
        role={role}
        t={t}
        callerScopes={permissionsData?.permissions}
        readOnly={!canManage}
        onSave={handleSave}
      />
    </div>
  );
}
