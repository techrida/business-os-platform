import type { PortalDisplay, SignerDto } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';

import styles from '@/components/portal/quotation.module.css';
import { Card } from '@/components/ui/card';
import { displayFormat } from '@/lib/display';

import { SIGNER_STATUS_LABELS } from './contract-state';

export function SignerList({
  signers,
  companyName,
  display,
}: {
  signers: readonly SignerDto[];
  companyName: string;
  display?: PortalDisplay;
}) {
  const { day } = displayFormat(display);
  const when = (value: string) => day(kathmanduDateString(new Date(value)));

  return (
    <Card as="section" aria-labelledby="signers-h" className={styles.section}>
      <h2 id="signers-h" className={styles.sectionTitle}>
        Signers
      </h2>
      {signers.length === 0 ? (
        <p className={styles.muted}>No one has been asked to sign yet.</p>
      ) : (
        <ol>
          {[...signers]
            .sort((left, right) => left.seq - right.seq)
            .map((signer) => {
              const side =
                signer.party === 'customer'
                  ? 'Your company'
                  : companyName === ''
                    ? 'Supplier'
                    : companyName;
              return (
                <li key={signer.id}>
                  {signer.name}
                  {signer.title !== null ? `, ${signer.title}` : ''} · {side} ·{' '}
                  {SIGNER_STATUS_LABELS[signer.status]}
                  {signer.signedAt !== null ? ` on ${when(signer.signedAt)}` : ''}
                </li>
              );
            })}
        </ol>
      )}
    </Card>
  );
}
