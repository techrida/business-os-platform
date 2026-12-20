import { redirect } from 'next/navigation';

/** Old customer import link: the one 19-column master schema now handles every party row. */
export default function LegacyCustomerImportPage(): never {
  redirect('/imports');
}
