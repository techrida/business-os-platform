// Vendor email notices (unit S02): what the RFQ and PO reads say about the email sent to a vendor.
import { z } from 'zod';

export const VENDOR_EMAIL_TEMPLATES = [
  'procurement.rfq_invited',
  'procurement.po_issued',
  'procurement.po_amended',
  'procurement.po_ack_reminder',
] as const;
export const VendorEmailTemplateSchema = z.enum(VENDOR_EMAIL_TEMPLATES);
export type VendorEmailTemplate = z.infer<typeof VendorEmailTemplateSchema>;

export const VendorEmailNoticeSchema = z.strictObject({
  template: VendorEmailTemplateSchema,
  /** When the newest batch of this email was queued; null when none was. */
  sentAt: z.string().nullable(),
  /** Recipients of the newest batch; 0 when none was queued. */
  recipientCount: z.number().int(),
  /** True when the newest batch went to the primary contact because the vendor has no active portal user. */
  usedPrimaryContact: z.boolean(),
  /** True when "Emails to vendors" is off for the acting company now. */
  switchedOff: z.boolean(),
});
export type VendorEmailNotice = z.infer<typeof VendorEmailNoticeSchema>;
