'use client';

import { guardedLeave } from '@/lib/leave-guard';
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
import { Check, ChevronsUpDown, LogIn } from 'lucide-react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { type ReactNode, useEffect, useRef } from 'react';
import { useAuth } from '@/components/providers/AuthProvider';
import { useBranding } from '@/hooks/use-branding';
import { useOrgs } from '@/hooks/use-orgs';
import type { OrgMembership } from '@/lib/orgs';
import { canChoosePersonalScope, isPersonalWorkspaceActive } from '@/lib/personal-scope';

function displayRole(name: string | undefined | null, fallback: string): string {
  if (!name) return fallback;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** An org's 24 px tile: the plan-gated branding logo, else its avatar. */
function orgIcon(org: OrgMembership, logoUrl: string | null) {
  if (!logoUrl) return <OrgAvatar orgId={org.id} name={org.name} size={24} />;
  return (
    <Image
      src={logoUrl}
      alt=""
      width={24}
      height={24}
      className="size-6 rounded-md border object-contain"
      unoptimized
    />
  );
}

function SpaceOption({
  icon,
  title,
  subtitle,
  active,
  disabled,
  onSelect,
}: {
  icon: ReactNode;
  title: string;
  subtitle: string;
  active: boolean;
  disabled: boolean;
  onSelect: () => void;
}) {
  return (
    <DropdownMenuItem
      onClick={onSelect}
      disabled={disabled}
      className="gap-2 p-2"
      aria-current={active ? 'true' : undefined}
    >
      <div className="flex size-6 items-center justify-center">{icon}</div>
      <div className="flex flex-col flex-1 min-w-0">
        <span className="truncate text-sm font-medium">{title}</span>
        <span className="truncate text-xs text-muted-foreground">{subtitle}</span>
      </div>
      {active && <Check className="ml-auto size-4 text-primary" />}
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
  // The palette URL and accent exist in the first HTML; the active-org trigger
  // paints the server logo while the client membership query settles.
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
            {logoUrl ? (
              <Image
                src={logoUrl}
                alt=""
                width={32}
                height={32}
                className="size-8 shrink-0 rounded-md border object-contain"
                unoptimized
              />
            ) : (
              <Skeleton className="size-8 rounded-lg shrink-0" />
            )}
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

  const spaceOptions = (
    <>
      {canChoosePersonalScope(accountType) && (
        <SpaceOption
          icon={<BrandMark className="size-6" />}
          title={t('standalone')}
          subtitle={t('personal_workspace')}
          active={personalActive}
          disabled={isSwitching}
          onSelect={() => switchToPersonal()}
        />
      )}
      {orgs.map((org) => {
        // Active org uses the plan-gated branding logo (same as the trigger);
        // other orgs fall back to the raw logo_url the orgs list carries.
        const itemLogoUrl = org.id === activeOrg?.id ? logoUrl : (org.logo_url ?? null);
        return (
          <SpaceOption
            key={org.id}
            icon={orgIcon(org, itemLogoUrl)}
            title={org.name}
            subtitle={displayRole(org.orgRoleDisplayName ?? org.orgRoleName, t('role_student'))}
            active={org.isActive}
            disabled={isSwitching}
            onSelect={() => switchOrg(org.id)}
          />
        );
      })}
    </>
  );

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
                {t('spaces_label')}
              </DropdownMenuLabel>
              {spaceOptions}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="gap-2 p-2 text-muted-foreground"
                onClick={() => guardedLeave(() => router.push('/setup?intent=join'))}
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
              {t('spaces_label')}
            </DropdownMenuLabel>
            {spaceOptions}
            <DropdownMenuSeparator />
            {/* UI_HIDDEN: classroom section — stale for org-managed flow */}
            <DropdownMenuItem
              className="gap-2 p-2 text-muted-foreground"
              onClick={() => guardedLeave(() => router.push('/setup?intent=join'))}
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
