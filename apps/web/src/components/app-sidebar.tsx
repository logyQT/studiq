'use client';

import { Sidebar, SidebarContent, SidebarFooter, SidebarHeader, SidebarRail } from '@studiq/ui';
import { usePathname } from 'next/navigation';
import { AreaSwitcher } from '@/components/layout/area-switcher';
import { OrgSwitcher } from '@/components/layout/org-switcher';
import { UserMenu } from '@/components/layout/user-menu';
import { NavMain } from '@/components/nav-main';
import { useAuth } from '@/components/providers/AuthProvider';
import { useApiQuery } from '@/hooks/use-api';
import { useEntitlement } from '@/hooks/use-entitlement';
import { usePermission } from '@/hooks/use-permission';
import type { DashboardArea } from '@/lib/dashboard-home';
import { activeNavId, navSections, type Space } from '@/lib/nav-manifest';
import { questionReportKeys } from '@/lib/query-keys';

export function AppSidebar({
  area,
  space,
  ...props
}: { area: DashboardArea; space: Space } & React.ComponentProps<typeof Sidebar>) {
  const pathname = usePathname();
  const { user } = useAuth();
  const entitlement = useEntitlement();
  const permission = usePermission();

  const { data: reportsUnread } = useApiQuery<{ count: number }>({
    queryKey: questionReportKeys.unreadCount,
    url: '/api/v1/question-reports/unread-count',
    // The surface is unreachable in the personal space, so its badge cannot
    // render and the poll is dead weight.
    enabled: !!user && space === 'shared',
    staleTime: 30 * 1000,
  });

  const groups = navSections(area, { permission, entitlement, space }, reportsUnread?.count);
  const activeId = activeNavId(
    pathname,
    groups.flatMap((group) => group.items),
  );

  return (
    <Sidebar collapsible="icon" {...props}>
      <SidebarHeader>
        <OrgSwitcher />
        <AreaSwitcher currentArea={area} />
      </SidebarHeader>
      <SidebarContent>
        {groups.map((group) => (
          <NavMain key={group.label} items={group.items} label={group.label} activeId={activeId} />
        ))}
      </SidebarContent>
      <SidebarFooter>
        <UserMenu />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
