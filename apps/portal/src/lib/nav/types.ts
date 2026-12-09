export interface PortalNavLink {
  /** `<lane>.<kebab-name>`, for example `commercial.contracts`. */
  id: string;
  label: string;
  href: string;
  /** Path bases the link is highlighted for (as built: `owns`, apps/portal/src/components/portal/top-bar-nav.tsx:9-13). */
  owns: readonly string[];
  /** Place in the bar, ascending. */
  order: number;
  /** False until the page exists. */
  ready: boolean;
  /** Shown only to the customer admin (as built: `showUsers`, top-bar-nav.tsx:24). */
  adminOnly?: boolean;
  /** Shown only when the person holds this permission. Absent: every customer user. */
  permission?: string;
}
