// Link owner source for payroll components (P7 F28; filled in Step 9).
import type { GlLinkOwnerSource } from '../../ledger/gl-link-owner.registry';

export const payrollComponentLinkOwner: GlLinkOwnerSource = {
  ownerType: 'payroll_component',
  listRows(_tx, _scope) {
    throw new Error('not implemented');
  },
};
