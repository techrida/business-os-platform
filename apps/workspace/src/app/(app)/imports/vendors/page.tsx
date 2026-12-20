import { redirect } from 'next/navigation';

/** Old vendor import link: the one 19-column master schema now handles every party row. */
export default function LegacyVendorImportPage(): never {
  redirect('/imports');
}
