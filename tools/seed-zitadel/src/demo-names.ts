// The demo customers' legal names and the name_norm the seed writes for each. No imports on purpose:
// apps/api/src/modules/customers/seed-customer-names.test.ts loads this file and checks every name_norm against the
// API's normalizeName, so a change on one side alone fails that test. Change the API first, then this file.

/** CUST-DEV, also the name of its ZITADEL organization. */
export const DEV_CUSTOMER_LEGAL_NAME = 'Dev Customer Co';
/** normalizeName(DEV_CUSTOMER_LEGAL_NAME): lower case, the form word "co" dropped. */
export const DEV_CUSTOMER_NAME_NORM = 'dev customer';
/** CUST-US-DEV. */
export const DEV_FOREIGN_CUSTOMER_NAME = 'Acme Robotics Inc';
/** normalizeName(DEV_FOREIGN_CUSTOMER_NAME): lower case, the form word "inc" dropped. */
export const DEV_FOREIGN_CUSTOMER_NAME_NORM = 'acme robotics';
