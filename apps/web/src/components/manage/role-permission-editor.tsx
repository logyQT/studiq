'use client';

import {
  ENTITLEMENT_PROFILES,
  type EntitlementProfile,
  type CatalogScope,
  type PermissionCatalogKey,
} from '@studiq/authz';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@studiq/ui';
import Link from 'next/link';
import { useState } from 'react';
import { useLeaveGuard } from '@/hooks/use-leave-guard';
import {
  CATALOG_KEYS,
  CATALOG_SECTIONS,
  initialScopes,
  PermissionRow,
  type RolesTranslator,
  type ScopeMap,
  sectionTitle,
} from '@/components/manage/role-permission-matrix';
import { type CallerScopeMap, startScopeFor } from '@/lib/role-grants';

export interface OrgRoleDetail {
  id: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  entitlementProfile: EntitlementProfile;
  permissions: { permissionName: string; scope: string }[];
}

export interface RolePermission {
  permissionName: string;
  scope: CatalogScope | null;
}

interface RolePermissionEditorProps {
  role: OrgRoleDetail;
  t: RolesTranslator;
  callerScopes: CallerScopeMap | undefined;
  /** A caller without `org.role.manage` sees the matrix but cannot change or save it. */
  readOnly: boolean;
  /** Resolves `true` when the save went through. */
  onSave: (
    roleId: string,
    permissions: RolePermission[],
    entitlementProfile: EntitlementProfile | null,
  ) => Promise<boolean>;
}

/**
 * The permission matrix of one role, as the body of `/manage/roles/[roleId]` (#1820). The state is
 * built from the role the page fetched, so a reload or a deep link starts from the stored grants.
 */
export function RolePermissionEditor({
  role,
  t,
  callerScopes,
  readOnly,
  onSave,
}: RolePermissionEditorProps) {
  const [baseline] = useState<ScopeMap>(() => initialScopes(role));
  const [scopes, setScopes] = useState<ScopeMap>(baseline);
  const [profile, setProfile] = useState<EntitlementProfile>(role.entitlementProfile);
  const [saving, setSaving] = useState(false);
  const dirty =
    profile !== role.entitlementProfile ||
    CATALOG_KEYS.some((key) => scopes[key] !== baseline[key]);
  const guard = useLeaveGuard(dirty && !saving);

  function grant(key: PermissionCatalogKey, granted: boolean) {
    // A granted key starts at the narrowest scope the caller may grant
    // (ADR-0015 §4.1); an unresolved authority map falls back to the catalog's
    // first scope, and the server's own 403 is then the answer.
    const next = granted ? startScopeFor(callerScopes ?? {}, key) : null;
    setScopes((current) => ({ ...current, [key]: next }));
  }

  function setScope(key: PermissionCatalogKey, scope: CatalogScope) {
    setScopes((current) => ({ ...current, [key]: scope }));
  }

  async function save() {
    setSaving(true);
    // The payload is the role's whole set: one entry per catalog key, so a
    // save can never delete a permission it did not render (D24).
    const permissions: RolePermission[] = CATALOG_KEYS.map((key) => ({
      permissionName: key,
      scope: scopes[key] ?? null,
    }));
    const saved = await onSave(role.id, permissions, role.isSystem ? null : profile);
    // A saved draft is the new baseline only once the page has left; a failed save keeps it.
    if (!saved) setSaving(false);
  }

  return (
    <>
      {/* ADR-0015 §4.4: the editor offers only what the caller can grant, but the
          whole catalog stays visible (a hidden key would delete its grant). */}
      <p className="text-xs text-muted-foreground">
        {readOnly ? t('perms_read_only') : t('perms_authority_hint')}
      </p>
      <p className="text-xs text-muted-foreground">{t('perms_hint')}</p>
      <div className="space-y-6 py-4">
        {CATALOG_SECTIONS.map((section) => (
          <div key={section.family}>
            <h2 className="text-sm font-semibold text-muted-foreground mb-2 uppercase tracking-wide">
              {sectionTitle(section.family, t)}
            </h2>
            <div className="space-y-3 sm:space-y-2">
              {section.keys.map((key) => (
                <PermissionRow
                  key={key}
                  permissionKey={key}
                  scope={scopes[key] ?? null}
                  callerScopes={callerScopes}
                  readOnly={readOnly}
                  t={t}
                  onGrant={(granted) => grant(key, granted)}
                  onScope={(scope) => setScope(key, scope)}
                />
              ))}
            </div>
          </div>
        ))}

        {/* A system role's profile is what its entitlement surface rests on: the
            Admin role's `all` must not be movable from the dictionary editor. */}
        {!role.isSystem && (
          <fieldset className="space-y-2 border-t pt-4" disabled={readOnly}>
            <legend className="text-sm font-semibold text-muted-foreground mb-2 uppercase tracking-wide">
              {t('profile_title')}
            </legend>
            <p className="text-xs text-muted-foreground">{t('profile_hint')}</p>
            <div className="flex flex-wrap gap-4">
              {ENTITLEMENT_PROFILES.map((candidate) => (
                <label key={candidate} className="flex items-center gap-1.5 text-sm cursor-pointer">
                  <input
                    type="radio"
                    name="entitlement-profile"
                    value={candidate}
                    checked={profile === candidate}
                    onChange={() => setProfile(candidate)}
                    data-profile-radio="true"
                    className="size-4"
                  />
                  <span>{t(`profile_${candidate}`)}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" asChild>
          <Link href="/manage/roles">{t('common_cancel')}</Link>
        </Button>
        <Button disabled={readOnly || !dirty || saving} onClick={() => void save()}>
          {t('perms_save')}
        </Button>
      </div>

      <Dialog open={guard.pendingHref !== null} onOpenChange={(open) => !open && guard.stay()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('leave_title')}</DialogTitle>
            <DialogDescription>{t('leave_desc')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={guard.stay}>
              {t('leave_stay')}
            </Button>
            <Button variant="destructive" onClick={guard.leave}>
              {t('leave_discard')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
