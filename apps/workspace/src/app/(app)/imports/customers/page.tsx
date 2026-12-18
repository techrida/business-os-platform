import { redirect } from 'next/navigation';

/** Old customer import link: one master schema now handles every party row. */
export default function LegacyCustomerImportPage(): never {
  redirect('/imports');
}
