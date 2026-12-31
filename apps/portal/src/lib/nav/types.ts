import type { IconName } from '@/components/ui/icon';

export interface PortalNavLink {
  /** `<lane>.<kebab-name>`, for example `commercial.contracts`. */
  id: string;
  label: string;
  href: string;
  /** Sidebar icon; every name is drawn by apps/portal/src/components/ui/icon.tsx. */
  icon: IconName;
  /** Path bases the link is highlighted for (as built: `owns`, apps/portal/src/lib/nav/owns.ts). */
  owns: readonly string[];
  /** Place in the sidebar, ascending. */
  order: number;
  /** False until the page exists. */
  ready: boolean;
  /** Shown only to the customer admin. */
  adminOnly?: boolean;
  /** Shown only when the person holds this permission. Absent: every customer user. */
  permission?: string;
}
