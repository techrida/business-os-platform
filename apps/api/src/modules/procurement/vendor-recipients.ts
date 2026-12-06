// Who a vendor email goes to (unit S02), and whether vendor emails are on. Shared by the RFQ and PO emails here and by
// the acknowledgement reminder (S07).
import type { DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import type { SettingsService } from '../../platform/settings/settings.service';

export interface VendorRecipients {
  emails: string[];
  usedPrimaryContact: boolean;
}

/**
 * The vendor's active portal users, lower-cased, de-duplicated and sorted; when it has none, its primary contact (if
 * that contact has an email); else nobody.
 */
export function resolveVendorRecipients(
  tx: DbTransaction,
  scope: TxScope,
  vendorId: string,
): Promise<VendorRecipients> {
  void tx;
  void scope;
  void vendorId;
  throw new Error('not implemented');
}

/** "Emails to vendors" (`outbound.vendor_emails`, off by default) for the acting company. */
export function vendorEmailsEnabled(settings: SettingsService, scope: TxScope): Promise<boolean> {
  void settings;
  void scope;
  throw new Error('not implemented');
}
