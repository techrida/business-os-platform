// A report that has its own page elsewhere: the hub lists it and links there, and never runs it.
import type { Permission } from '@bos/contracts';

export interface ReportLink {
  key: string;
  title: string;
  definition: string;
  group: string;
  permission: Permission;
  /** Workspace path of the report's own page, for example `/accounting/trial-balance`. */
  href: string;
}
