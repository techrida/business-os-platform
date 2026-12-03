// The people a settings card picks from, read under the setting's own permission (R4a Q10).
// GET /v1/admin/settings/crm.default_lead_owner/people answers DefaultLeadOwnerPeople: the people a new lead may fall
// back to, for anyone who may edit that setting, whether or not they work leads themselves. Only what a picker shows:
// no address, roles or department.
import { z } from 'zod';

export const SettingsPersonSchema = z.object({
  userId: z.guid(),
  displayName: z.string(),
  /** Job title and department, shown muted after the name in the member picker (BOS-UI-001). */
  role: z.string().nullable().optional(),
});
export type SettingsPerson = z.infer<typeof SettingsPersonSchema>;

export const DefaultLeadOwnerPeopleSchema = z.object({
  /** Whom the card may offer: never a hidden user (a service user, the first-instance admin). */
  options: z.array(SettingsPersonSchema),
  /**
   * The Sales head, whom an unset Default lead owner stands for, so the card names them. May be a hidden user, so it
   * is named here and never put among the options. Absent when there is no Sales head.
   */
  fallback: SettingsPersonSchema.optional(),
  /** The saved default owner when the options leave them out (a hidden user new leads still go to), by name. */
  current: SettingsPersonSchema.optional(),
});
export type DefaultLeadOwnerPeople = z.infer<typeof DefaultLeadOwnerPeopleSchema>;
