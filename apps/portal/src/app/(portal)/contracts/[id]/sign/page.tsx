import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';

import { Alert } from '@/components/portal/alert';
import { ViewDocument } from '@/components/ui/document-viewer';
import { LinkButton } from '@/components/ui/button';
import { ApiError } from '@/lib/api';
import { getPortalContract, recordPortalContractViewed } from '@/lib/api.contracts';
import { getSession } from '@/lib/session';

import { DeclineDialog } from './_components/decline-dialog';
import { SignForm } from './_components/sign-form';
import styles from './sign.module.css';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Sign contract' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function SignContractPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const returnTo = `/auth/login?returnTo=${encodeURIComponent(`/contracts/${id}/sign`)}`;
  const session = await getSession();
  if (!session) redirect(returnTo);
  if (session.orgKind !== 'customer') notFound();

  let contract;
  try {
    contract = await getPortalContract(session, id);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) redirect(returnTo);
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) notFound();
    throw error;
  }

  // GET remains READ_ONLY. First view is recorded through its dedicated, idempotent POST route.
  await recordPortalContractViewed(session, id).catch(() => undefined);
  const caller = contract.signers.find((signer) => signer.isCaller);
  if (!contract.canSign && !contract.canDecline) {
    const message =
      caller?.status === 'signed'
        ? 'You signed this contract.'
        : caller?.status === 'declined'
          ? 'You declined this contract.'
          : caller?.status === 'pending'
            ? 'It is not your turn to sign yet. We will email you when it is.'
            : 'There is nothing for you to sign on this contract.';
    return (
      <main className={styles.page}>
        <p>
          <Link href="/">← Back to home</Link>
        </p>
        <h1>Sign contract {contract.number}</h1>
        <p>{contract.title}</p>
        <Alert>{message}</Alert>
        <LinkButton href={`/contracts/${id}/document`} variant="secondary">
          Download PDF
        </LinkButton>
      </main>
    );
  }

  return (
    <main className={styles.page}>
      <p>
        <Link href="/">← Back to home</Link>
      </p>
      <header>
        <h1>Sign contract {contract.number}</h1>
        <p>{contract.title}</p>
      </header>
      <p>
        Signing as {contract.signerName ?? ''}
        {contract.signerTitle ? `, ${contract.signerTitle}` : ''}
        {contract.companyName ? `, ${contract.companyName}` : ''}
      </p>
      <ViewDocument
        name={`${contract.number}.pdf`}
        previewUrl={`/contracts/${id}/document/preview`}
        downloadUrl={`/contracts/${id}/document`}
        label="View PDF"
        variant="secondary"
        withDownload
      />
      {contract.canSign ? (
        <SignForm
          contractId={id}
          documentSha256={contract.documentSha256 ?? ''}
          consentText={contract.consentText}
          consentTextVersion={contract.consentTextVersion}
        />
      ) : null}
      <p>Signed copies are stored with the time and a fingerprint of this file.</p>
      {contract.canDecline ? <DeclineDialog contractId={id} /> : null}
    </main>
  );
}
