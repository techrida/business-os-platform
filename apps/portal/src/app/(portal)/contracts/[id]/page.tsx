import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';

import styles from '@/components/portal/page.module.css';
import { ApiError } from '@/lib/api';
import { getPortalContract } from '@/lib/api.contracts';
import { getPortalDisplay } from '@/lib/portal-display';
import { getSession } from '@/lib/session';

import { ContractView } from '../_components/contract-view';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Contract' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function ContractPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();

  const returnTo = `/auth/login?returnTo=${encodeURIComponent(`/contracts/${id}`)}`;
  const session = await getSession();
  if (!session) redirect(returnTo);

  let contract: Awaited<ReturnType<typeof getPortalContract>>;
  try {
    contract = await getPortalContract(session, id);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 403)) notFound();
    if (error instanceof ApiError && error.status === 401) redirect(returnTo);
    throw error;
  }

  return (
    <main className={styles.main}>
      <p className={styles.back}>
        <Link href="/contracts">← Your contracts</Link>
      </p>
      <ContractView contract={contract} display={await getPortalDisplay(session)} />
    </main>
  );
}
