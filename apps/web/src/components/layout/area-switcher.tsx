'use client';

import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@studiq/ui';
import { BookOpen, Building2, GraduationCap, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useNavPrefetch } from '@/hooks/use-nav-prefetch';
import { usePermissions } from '@/hooks/use-permissions';
import { areaLinks, type DashboardArea } from '@/lib/dashboard-home';
import type en from '@/i18n/messages/en.json';

const AREA_ICONS: Record<DashboardArea, LucideIcon> = {
  '/manage': Building2,
  '/edu': GraduationCap,
  '/app': BookOpen,
};

type DashboardLayoutKey = keyof (typeof en)['DashboardLayout'];

/** A `DashboardLayout` message key per area, kept short for the compact row. */
const AREA_LABEL_KEYS = {
  '/manage': 'area_manage',
  '/edu': 'area_edu',
  '/app': 'student_dashboard',
} as const satisfies Record<DashboardArea, DashboardLayoutKey>;

/**
 * The way out of an area the landing did not choose. It reads the same
 * `/me/permissions` map as the nav gates, so `/manage` and `/edu` appear only
 * when the landing's own identity keys are held; `/app` always does. One compact
 * row, and nothing at all for a caller with no other shell to reach.
 *
 * The existing sidebar primitives keep the collapsed icon mode working: the
 * tooltip carries the label and the text span stays in the DOM as the link's
 * accessible name. The header, not `SidebarContent`, hosts the row so the
 * sidebar's labelled-group list keeps its shape.
 */
export function AreaSwitcher({ currentArea }: { currentArea: DashboardArea }) {
  const t = useTranslations('DashboardLayout');
  const { data } = usePermissions();
  const prefetch = useNavPrefetch();

  const links = areaLinks(data?.permissions, currentArea);
  if (links.length === 0) return null;

  return (
    <SidebarMenu aria-label={t('area_switch')}>
      {links.map((area) => {
        const Icon = AREA_ICONS[area];
        const label = t(AREA_LABEL_KEYS[area]);
        return (
          <SidebarMenuItem key={area}>
            <SidebarMenuButton asChild size="sm" tooltip={label}>
              <Link
                href={area}
                data-area-link={area}
                onMouseEnter={() => prefetch(area)}
                onFocus={() => prefetch(area)}
              >
                <Icon />
                <span className="flex-1">{label}</span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        );
      })}
    </SidebarMenu>
  );
}
