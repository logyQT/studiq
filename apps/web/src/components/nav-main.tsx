'use client';

import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@studiq/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useNavPrefetch } from '@/hooks/use-nav-prefetch';
import type { NavId, NavItem } from '@/lib/nav-manifest';

export function NavMain({
  items,
  label,
  activeId,
}: {
  items: NavItem[];
  label: string;
  activeId: NavId | null;
}) {
  const t = useTranslations('DashboardLayout');
  // Both the pointer entering a link and the keyboard focus landing on it mean
  // the destination is likely next: warm its data before the click.
  const prefetch = useNavPrefetch();

  return (
    <SidebarGroup>
      <SidebarGroupLabel>{t(label)}</SidebarGroupLabel>
      <SidebarMenu>
        {items.map((item) => (
          <SidebarMenuItem key={item.id}>
            <SidebarMenuButton
              asChild
              isActive={item.id === activeId}
              tooltip={t(item.titleKey)}
              className="data-[active=true]:bg-sidebar-accent"
            >
              <Link
                href={item.route}
                prefetch={false}
                data-nav-id={item.id}
                onMouseEnter={() => prefetch(item.route)}
                onFocus={() => prefetch(item.route)}
              >
                <item.icon />
                <span className="flex-1">{t(item.titleKey)}</span>
                {!!item.badge && (
                  <span className="ml-auto flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1 text-[11px] font-semibold text-white">
                    {item.badge > 99 ? '99+' : item.badge}
                  </span>
                )}
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        ))}
      </SidebarMenu>
    </SidebarGroup>
  );
}
