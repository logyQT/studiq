'use client';

import { Separator, SidebarInset, SidebarProvider, SidebarTrigger } from '@studiq/ui';
import type React from 'react';
import { AppSidebar } from '@/components/app-sidebar';
import { AppSearch } from '@/components/layout/app-search';
import { AreaGate } from '@/components/layout/area-gate';
import { BrandingPreviewBadge } from '@/components/layout/branding-preview-badge';
import { DashboardBreadcrumbs } from '@/components/layout/DashboardBreadcrumbs';
import { GlobalShortcuts, ShortcutsButton } from '@/components/layout/global-shortcuts';
import { NotificationBell } from '@/components/layout/notification-bell';
import { ScopeGate } from '@/components/layout/scope-gate';
import { BreadcrumbProvider } from '@/components/providers/BreadcrumbProvider';
import type { DashboardArea } from '@/lib/dashboard-home';
import type { Space } from '@/lib/nav-manifest';
import { cn } from '@/lib/utils';

/**
 * The one dashboard shell. It receives the active area and the caller's space
 * instead of reading them itself, so each area layout states them once and the
 * sidebar renders from the one manifest. `/app` waits for the active scope
 * (`ScopeGate`); `/manage` and `/edu` keep the permission gate, whose first step
 * is the same wait.
 */
export function AppShell({
  area,
  space,
  children,
  fullWidth = false,
}: {
  area: DashboardArea;
  space: Space;
  children: React.ReactNode;
  fullWidth?: boolean;
}) {
  return (
    <BreadcrumbProvider>
      <SidebarProvider style={{ maxHeight: '100dvh' }}>
        <AppSidebar area={area} space={space} />
        <SidebarInset className="bg-app-surface">
          {/*
            Sticky and stacked for the status bar, not for scrolling: WebKit blurs the
            layer behind the status bar, and an in-flow header makes it sample
            `bg-app-surface` through the flat paint. A positioned, stacked header is
            its own layer, which is why the marketing navbar never showed this.
          */}
          <header
            data-top-bar="app"
            className="print:hidden sticky top-0 z-10 shrink-0 border-b bg-background pt-[var(--safe-top)] transition-[width,height] duration-[140ms]"
          >
            <div className="flex h-14 items-center gap-2 group-has-data-[collapsible=icon]/sidebar-wrapper:h-12">
              <div className="flex items-center gap-2 px-4">
                <SidebarTrigger className="-ml-1" />
                <Separator orientation="vertical" className="mr-2 h-4" />
                <DashboardBreadcrumbs />
              </div>
              <div className="ml-auto flex items-center gap-1 px-4">
                <BrandingPreviewBadge />
                <ShortcutsButton />
                <NotificationBell />
              </div>
            </div>
          </header>
          <div className="flex flex-1 flex-col min-h-0">
            {/*
              `relative` makes this scrollport the containing block for
              absolutely positioned page content. Without it the nearest one is
              the 100dvh inset, so a stray box (Radix renders the switch's bubble
              input as an absolute sibling) becomes document scroll and the paper
              surface ends on a seam.
            */}
            <main
              data-scroll-container
              className={cn(
                'relative flex-1 min-h-0 overflow-y-auto scrollbar-gutter-stable',
                fullWidth ? 'flex flex-col' : 'p-content',
              )}
            >
              {area === '/app' ? (
                <ScopeGate>{children}</ScopeGate>
              ) : (
                <AreaGate area={area}>{children}</AreaGate>
              )}
            </main>
          </div>
        </SidebarInset>
        <AppSearch />
        <GlobalShortcuts space={space} />
      </SidebarProvider>
    </BreadcrumbProvider>
  );
}
