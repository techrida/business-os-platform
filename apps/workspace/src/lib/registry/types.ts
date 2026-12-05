import type { IconName } from '@/components/ui/icon';
import type { NavItem } from '@/lib/nav';
import type { SettingsSection, SettingsIconName } from '@/lib/settings-nav';
import type { LaneIconName } from '@/components/ui/icons/lanes';

export type LaneId = 'core' | 'platform' | 'finance' | 'people' | 'supply' | 'commercial';

export type NavGroupId =
  | 'overview'
  | 'work'
  | 'crm'
  | 'sales'
  | 'purchasing'
  | 'inventory'
  | 'projects'
  | 'people'
  | 'finance'
  | 'insights'
  | 'system'
  // Ids of three as-built groups that X-U02 removes. No lane file may use them.
  | 'sales-management'
  | 'payments'
  | 'payables';

export interface NavGroupDef {
  id: NavGroupId;
  label: string;
}

/** One sidebar entry. Field names of NavItem (apps/workspace/src/lib/nav.ts:46-69) are kept. */
export interface NavEntry extends NavItem {
  /** `<lane>.<kebab-name>`, unique across all lanes, for example `finance.bank`. Never changes once merged. */
  id: string;
  group: NavGroupId;
  /** Place inside the group, ascending. Ties sort by `id`. */
  order: number;
}

/**
 * One URL tab of a hub page. Tabs are a list of their own, not a field of NavEntry,
 * because one hub takes tabs from more than one lane (Finance > Payments, People > Payroll).
 */
export interface NavTabEntry {
  /** `<lane>.<kebab-name>`, unique across all lanes, for example `finance.payments.vendor`. */
  id: string;
  /** `NavEntry.id` of the hub the tab belongs to. It may be an entry of another lane. */
  entry: string;
  label: string;
  href: string;
  /** Place inside the hub, ascending. Ties sort by `id`. */
  order: number;
  /** The permission, or any one of a list, that shows the tab. */
  permission: string | readonly string[];
  /** False until the tab's page exists (same meaning as SettingsSection.ready, apps/workspace/src/lib/settings-nav.ts:45-46). */
  ready: boolean;
}

export type SettingsGroupId =
  | 'company-setup'
  | 'organisation'
  | 'finance'
  | 'sales-and-purchasing'
  | 'people'
  | 'inventory'
  | 'integrations';

export interface SettingsGroupDef {
  id: SettingsGroupId;
  label: string;
  href: string;
  icon: SettingsIconName | LaneIconName;
  description: string;
}

/** One Settings section. Field names of SettingsSection (apps/workspace/src/lib/settings-nav.ts:36-47) are kept. */
export interface SettingsEntry extends SettingsSection {
  group: SettingsGroupId;
  /** Place inside the group, ascending. Ties sort by `id`. */
  order: number;
}

/** One quick-action tile. `key`, `label`, `href`, `icon` are QuickAction (apps/workspace/src/lib/overview-format.ts:64-69). */
export interface QuickActionEntry {
  key: string;
  label: string;
  href: string;
  icon: IconName;
  /** The permission, or any one of a list, that shows the tile. */
  permission: string | readonly string[];
  /** Ascending. Ties sort by `key`. */
  order: number;
}

/** One approval document type as the Inbox names it. */
export interface InboxTypeEntry {
  /** `approval_requests.document_type`, for example `purchase_request`. */
  documentType: string;
  /** Singular label of one request, for example `Purchase request`. */
  label: string;
  /** Label of the chip that counts it, for example `Purchases`. Types with the same chip share one chip. */
  chip: string;
}
