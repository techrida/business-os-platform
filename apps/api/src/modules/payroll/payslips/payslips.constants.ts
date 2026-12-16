// Names shared by the payslip API module and the payslip render worker (P7 unit F31).
/** Document owner type of the generated payslip PDF (names/finance/keys.md:433). */
export const PAYSLIP_OWNER_TYPE = 'payslip';
/** The job name after `system:`: the only system actor that may store a payslip PDF. */
export const PAYSLIP_RENDER_JOB_PREFIX = 'payslip-render';
/** Notice dedupe key (names/finance/keys.md:172): one notice per payslip, even when it is published again. */
export const payslipPublishedDedupe = (payslipId: string): string =>
  `payslip:${payslipId}:published`;
export const MY_PAYSLIPS_PATH = '/me/payslips';
