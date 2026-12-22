'use client';

import {
  ENTITLEMENT_PROFILES,
  type EntitlementProfile,
  type CatalogScope,
  type PermissionCatalogKey,
} from '@studiq/authz';
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@studiq/ui';
import { useState } from 'react';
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

export function PermissionEditorDialog({
  open,
  onOpenChange,
  role,
  t,
  callerScopes,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  role: OrgRoleDetail | null;
  t: RolesTranslator;
  callerScopes: CallerScopeMap | undefined;
  onSave: (
    roleId: string,
    permissions: RolePermission[],
    entitlementProfile: EntitlementProfile | null,
  ) => Promise<void>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className="max-w-2xl max-h-[80vh] overflow-y-auto"
      >
        <DialogHeader>
          <DialogTitle>{t('perms_title', { name: role?.name ?? '' })}</DialogTitle>
        </DialogHeader>
        {/* Radix unmounts the content on close, so the editor state is rebuilt from
            the role the page just fetched every time the dialog opens. */}
        {role && (
          <PermissionEditorBody
            role={role}
            t={t}
            callerScopes={callerScopes}
            onSave={onSave}
            onCancel={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function PermissionEditorBody({
  role,
  t,
  callerScopes,
  onSave,
  onCancel,
}: {
  role: OrgRoleDetail;
  t: RolesTranslator;
  callerScopes: CallerScopeMap | undefined;
  onSave: (
    roleId: string,
    permissions: RolePermission[],
    entitlementProfile: EntitlementProfile | null,
  ) => Promise<void>;
  onCancel: () => void;
}) {
  const [scopes, setScopes] = useState<ScopeMap>(() => initialScopes(role));
  const [profile, setProfile] = useState<EntitlementProfile>(role.entitlementProfile);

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

  return (
    <>
      {/* ADR-0015 §4.4: the editor offers only what the caller can grant, but the
          whole catalog stays visible (a hidden key would delete its grant). */}
      <p className="text-xs text-muted-foreground">{t('perms_authority_hint')}</p>
      <p className="text-xs text-muted-foreground">{t('perms_hint')}</p>
      <div className="space-y-6 py-4">
        {CATALOG_SECTIONS.map((section) => (
          <div key={section.family}>
            <h3 className="text-sm font-semibold text-muted-foreground mb-2 uppercase tracking-wide">
              {sectionTitle(section.family, t)}
            </h3>
            <div className="space-y-2">
              {section.keys.map((key) => (
                <PermissionRow
                  key={key}
                  permissionKey={key}
                  scope={scopes[key] ?? null}
                  callerScopes={callerScopes}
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
          <fieldset className="space-y-2 border-t pt-4">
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
      <DialogFooter>
        <Button variant="outline" onClick={onCancel}>
          {t('common_cancel')}
        </Button>
        <Button
          onClick={() => {
            // The payload is the role's whole set: one entry per catalog key, so a
            // save can never delete a permission it did not render (D24).
            const permissions: RolePermission[] = CATALOG_KEYS.map((key) => ({
              permissionName: key,
              scope: scopes[key] ?? null,
            }));
            void onSave(role.id, permissions, role.isSystem ? null : profile);
          }}
        >
          {t('perms_save')}
        </Button>
      </DialogFooter>
    </>
  );
}
