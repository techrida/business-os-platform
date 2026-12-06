import type { Session } from '@/lib/session';

export interface PortalTodoItem {
  /** Unique inside its source. */
  id: string;
  /** One line, for example `Invoice INV-2083/84-0031 due in 4 days`. */
  title: string;
  /** A second, muted part, for example `NPR 2,26,000.00`. */
  detail?: string;
  /** Portal path the item opens. */
  href: string;
  /** Label of the link, for example `Send payment proof`. Default `Open`. */
  action?: string;
  /** ISO date; items sort by it, earliest first, undated last. */
  dueOn?: string | null;
}

export interface PortalTodoSource {
  /** `<lane>.<kebab-name>`, for example `core.invoices-due`. */
  id: string;
  audience: 'customer' | 'vendor';
  /** True: shown to the customer admin only. */
  adminOnly?: boolean;
  /** Resolves to [] when the read is refused or fails. */
  load(session: Session): Promise<readonly PortalTodoItem[]>;
}
