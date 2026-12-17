import type { SignatureRequestDto } from '@bos/contracts';

import { Table, Td, Th } from '@/components/ui/table';

import styles from './contracts.module.css';

const STATUS: Record<string, string> = {
  pending: 'Waiting',
  signed: 'Signed',
  declined: 'Declined',
};

function dateTime(value: string | null): string {
  if (value === null) return '—';
  return new Intl.DateTimeFormat('en', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Kathmandu',
  }).format(new Date(value));
}

export function SignersCard({ request }: { request: SignatureRequestDto }) {
  const open = request.status === 'sent' || request.status === 'partially_signed';
  return (
    <div className={styles.signingStack}>
      <p className={styles.status}>
        {open ? 'Expires on ' + dateTime(request.expiresAt) : null}
        {request.status === 'voided' ? 'Voided: ' + (request.voidReason ?? '—') : null}
      </p>
      <p className={styles.status}>Fingerprint {request.documentSha256.slice(0, 12)}…</p>
      <Table caption="Signers" minWidth={680}>
        <thead>
          <tr>
            <Th>Order</Th>
            <Th>Name</Th>
            <Th>Party</Th>
            <Th>Status</Th>
            <Th>Signed</Th>
          </tr>
        </thead>
        <tbody>
          {request.signers.map((signer) => (
            <tr key={signer.id}>
              <Td>{signer.seq}</Td>
              <Td>
                <div>{signer.name}</div>
                {signer.title ? <div className={styles.secondary}>{signer.title}</div> : null}
                {signer.status === 'declined' && signer.declineReason ? (
                  <div className={styles.secondary}>Reason: {signer.declineReason}</div>
                ) : null}
              </Td>
              <Td>{signer.party === 'customer' ? 'Customer' : 'Company'}</Td>
              <Td>{STATUS[signer.status]}</Td>
              <Td>{dateTime(signer.signedAt)}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  );
}
