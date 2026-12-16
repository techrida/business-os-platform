import { redirect } from 'next/navigation';

/** Old vendor import link: one master schema now handles every party row. */
export default function LegacyVendorImportPage(): never {
  redirect('/imports');
}
