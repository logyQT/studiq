'use client';

import {
  BrandMark,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  OrgAvatar,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  Skeleton,
  useSidebar,
} from '@studiq/ui';
import { Check, ChevronsUpDown, LogIn, User } from 'lucide-react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useRef } from 'react';
import { useAuth } from '@/components/providers/AuthProvider';
import { useBranding } from '@/hooks/use-branding';
import { useOrgs } from '@/hooks/use-orgs';
import type { OrgMembership } from '@/lib/orgs';
import { canChoosePersonalScope, isPersonalWorkspaceActive } from '@/lib/personal-scope';

function displayRole(name: string | undefined | null, fallback: string): string {
  if (!name) return fallback;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function OrgOption({
  org,
  logoUrl,
  roleFallback,
  isSwitching,
  onSelect,
  showActive = false,
}: {
  org: OrgMembership;
  logoUrl: string | null;
  roleFallback: string;
  isSwitching: boolean;
  onSelect: () => void;
  showActive?: boolean;
}) {
  return (
    <DropdownMenuItem
      onClick={onSelect}
      disabled={isSwitching}
      className="gap-2 p-2"
      aria-current={showActive && org.isActive ? 'true' : undefined}
    >
      <div className="flex size-6 items-center justify-center">
        {logoUrl ? (
          <Image
            src={logoUrl}
            alt=""
            width={24}
            height={24}
            className="size-6 rounded-md border object-contain"
            unoptimized
          />
        ) : (
          <OrgAvatar orgId={org.id} name={org.name} size={24} />
        )}
      </div>
      <div className="flex flex-col flex-1 min-w-0">
        <span className="truncate text-sm font-medium">{org.name}</span>
        <span className="truncate text-xs text-muted-foreground">
          {displayRole(org.orgRoleDisplayName ?? org.orgRoleName, roleFallback)}
        </span>
      </div>
      {showActive && org.isActive && <Check className="ml-auto size-4 text-primary" />}
    </DropdownMenuItem>
  );
}

function PersonalOption({
  label,
  isActive,
  isSwitching,
  onSelect,
}: {
  label: string;
  isActive: boolean;
  isSwitching: boolean;
  onSelect: () => void;
}) {
  return (
    <DropdownMenuItem
      className="gap-2 p-2"
      onClick={onSelect}
      disabled={isSwitching}
      aria-current={isActive ? 'true' : undefined}
    >
      <User className="size-4" />
      <span>{label}</span>
      {isActive && <Check className="ml-auto size-4 text-primary" />}
    </DropdownMenuItem>
  );
}

export function OrgSwitcher() {
  const t = useTranslations('DashboardLayout');
  const { user } = useAuth();
  const {
    orgs,
    activeOrg,
    accountType,
    switchOrg,
    switchToPersonal,
    isSwitching,
    isLoading,
    hasOrgsData,
  } = useOrgs();
  const router = useRouter();
  const { isMobile, openMobile, setOpenMobile } = useSidebar();
  // Feature-gated inside the hook: null unless the org's plan entitles it,
  // so a stale logo_url never shows for a plan that lost branding (issue #108).
  const { logoUrl } = useBranding();

  // A switch that stays in the area it was made from — a student to the personal
  // workspace while on `/app`, a manager between two orgs while on `/manage` —
  // ends in a push to the pathname already on screen, so the shell's pathname
  // effect sees no navigation and the sheet sits over the page it just switched
  // to (#1889). The active org id is the switch's own result, so it closes the
  // sheet where the pathname cannot. The ref holds the id this effect last saw:
  // the first run after mount is not a change (the mobile sheet mounts its
  // content with the sheet, and the orgs payload arrives after a desktop mount),
  // and an open that changes only the sheet's state closes nothing.
  const activeOrgId = activeOrg?.id ?? null;
  const previousOrgId = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    // Nothing is known before the first answer: `activeOrg` is `null` while the
    // query loads AND while it is idle waiting for auth, so a landing payload
    // would read as `null → org` — a switch that never happened — and close a
    // sheet opened during the load. `hasOrgsData` is "the answer is on screen",
    // which is the only point where a change can be compared.
    if (!hasOrgsData) return;
    const previous = previousOrgId.current;
    previousOrgId.current = activeOrgId;
    if (previous === undefined || previous === activeOrgId || !openMobile) return;
    setOpenMobile(false);
  }, [activeOrgId, hasOrgsData, openMobile, setOpenMobile]);

  if (isLoading || !user) {
    return (
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton size="lg" disabled>
            <Skeleton className="size-8 rounded-lg shrink-0" />
            <div className="flex flex-col gap-1.5 leading-none group-data-[collapsible=icon]:hidden flex-1">
              <Skeleton className="h-4 w-28" />
              <Skeleton className="h-3 w-20" />
            </div>
            <ChevronsUpDown className="ml-auto size-4 shrink-0 group-data-[collapsible=icon]:hidden text-muted-foreground" />
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    );
  }

  const personalActive = isPersonalWorkspaceActive(activeOrg, accountType);

  if (!activeOrg) {
    return (
      <SidebarMenu>
        <SidebarMenuItem>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <SidebarMenuButton
                size="lg"
                className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
              >
                <div className="flex aspect-square size-8 items-center justify-center rounded-lg">
                  <BrandMark className="size-8" />
                </div>
                <div className="flex flex-col gap-0.5 leading-none group-data-[collapsible=icon]:hidden">
                  <span className="font-medium truncate max-w-32">{t('standalone')}</span>
                  {personalActive && (
                    <span className="text-xs text-muted-foreground truncate max-w-32">
                      {t('personal_workspace')}
                    </span>
                  )}
                </div>
                <ChevronsUpDown className="ml-auto size-4 shrink-0 group-data-[collapsible=icon]:hidden text-muted-foreground" />
              </SidebarMenuButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg"
              align="start"
              side={isMobile ? 'bottom' : 'right'}
              sideOffset={4}
            >
              <DropdownMenuLabel className="text-xs text-muted-foreground">
                {orgs.length > 0 ? t('orgs_label') : t('no_org')}
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              {orgs.map((org) => (
                <OrgOption
                  key={org.id}
                  org={org}
                  logoUrl={org.logo_url ?? null}
                  roleFallback={t('role_student')}
                  isSwitching={isSwitching}
                  onSelect={() => switchOrg(org.id)}
                />
              ))}
              {canChoosePersonalScope(accountType) && (
                <>
                  <DropdownMenuSeparator />
                  <PersonalOption
                    label={t('personal_workspace')}
                    isActive={personalActive}
                    isSwitching={isSwitching}
                    onSelect={() => switchToPersonal()}
                  />
                </>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="gap-2 p-2 text-muted-foreground"
                onClick={() => router.push('/setup?intent=join')}
              >
                <LogIn className="size-4" />
                <span>{t('join_org')}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </SidebarMenuItem>
      </SidebarMenu>
    );
  }

  const displayName = activeOrg.name || 'StudiQ';
  const roleLabel = displayRole(
    activeOrg.orgRoleDisplayName ?? activeOrg.orgRoleName,
    t('role_student'),
  );

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              size="lg"
              className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
            >
              <div className="flex aspect-square size-8 items-center justify-center rounded-lg">
                {logoUrl ? (
                  <Image
                    src={logoUrl}
                    alt=""
                    width={32}
                    height={32}
                    className="size-8 rounded-md border object-contain"
                    unoptimized
                  />
                ) : (
                  <OrgAvatar orgId={activeOrg.id} name={activeOrg.name} size={32} />
                )}
              </div>
              <div className="flex flex-col gap-0.5 leading-none group-data-[collapsible=icon]:hidden">
                <span className="font-medium truncate max-w-32">{displayName}</span>
                <span className="text-xs text-muted-foreground truncate max-w-32">{roleLabel}</span>
              </div>
              <ChevronsUpDown className="ml-auto size-4 shrink-0 group-data-[collapsible=icon]:hidden text-muted-foreground" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg"
            align="start"
            side={isMobile ? 'bottom' : 'right'}
            sideOffset={4}
          >
            <DropdownMenuLabel className="text-xs text-muted-foreground">
              {t('orgs_label')}
            </DropdownMenuLabel>
            {orgs.map((org) => {
              // Active org uses the plan-gated branding logo (same as the trigger);
              // other orgs fall back to the raw logo_url the orgs list carries.
              const itemLogoUrl = org.id === activeOrg.id ? logoUrl : (org.logo_url ?? null);
              return (
                <OrgOption
                  key={org.id}
                  org={org}
                  logoUrl={itemLogoUrl}
                  roleFallback={t('role_student')}
                  isSwitching={isSwitching}
                  onSelect={() => switchOrg(org.id)}
                  showActive
                />
              );
            })}
            {canChoosePersonalScope(accountType) && (
              <>
                <DropdownMenuSeparator />
                <PersonalOption
                  label={t('personal_workspace')}
                  isActive={personalActive}
                  isSwitching={isSwitching}
                  onSelect={() => switchToPersonal()}
                />
              </>
            )}
            <DropdownMenuSeparator />
            {/* UI_HIDDEN: classroom section — stale for org-managed flow */}
            <DropdownMenuItem
              className="gap-2 p-2 text-muted-foreground"
              onClick={() => router.push('/setup?intent=join')}
            >
              <LogIn className="size-4" />
              <span>{t('join_org')}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
