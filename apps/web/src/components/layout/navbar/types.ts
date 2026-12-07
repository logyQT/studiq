import type { NavId } from '@/lib/nav-manifest';

/**
 * A header nav destination.
 *
 * `namespace` exists because the header shows two kinds of link: public ones whose
 * labels live in `Navbar`, and dashboard ones whose labels live in `DashboardLayout`
 * — the namespace the sidebar translates them with. Reading the dashboard links
 * from the same keys as the sidebar is what stops the header drifting from it.
 *
 * `id` is the manifest id for a dashboard link, so the header carries the same
 * `data-nav-id` the sidebar does. A public link has none.
 */
export interface NavLink {
  id?: NavId;
  labelKey: string;
  href: string;
  namespace?: 'Navbar' | 'DashboardLayout';
}
