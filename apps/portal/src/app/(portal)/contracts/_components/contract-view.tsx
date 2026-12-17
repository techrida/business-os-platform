import type { PortalContractDto, PortalDisplay } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';

import styles from '@/components/portal/quotation.module.css';
import { Badge } from '@/components/ui/badge';
import { LinkButton } from '@/components/ui/button';
import { ViewDocument } from '@/components/ui/document-viewer';
import { displayFormat } from '@/lib/display';

import { CONTRACT_STATE_LABELS, CONTRACT_STATE_TONES } from './contract-state';
import { SignerList } from './signer-list';

export function ContractView({
  contract,
  display,
}: {
  contract: PortalContractDto;
  display?: PortalDisplay;
}) {
  const { day } = displayFormat(display);
  const when = (value: string | null) =>
    value === null ? '—' : day(kathmanduDateString(new Date(value)));

  return (
    <div>
      <header>
        <div className={styles.titleRow}>
          <h1 className={styles.docTitle}>{contract.number}</h1>
          <small>{contract.title}</small>
          <Badge tone={CONTRACT_STATE_TONES[contract.state]}>
            {CONTRACT_STATE_LABELS[contract.state]}
          </Badge>
        </div>
        <dl className={styles.facts}>
          <div>
            <dt>Sent</dt>
            <dd>{when(contract.sentAt)}</dd>
          </div>
          <div>
            <dt>Signed</dt>
            <dd>{when(contract.signedAt)}</dd>
          </div>
          <div>
            <dt>Ends</dt>
            <dd>{contract.effectiveTo === null ? '—' : day(contract.effectiveTo)}</dd>
          </div>
        </dl>
        <div className={styles.download}>
          <ViewDocument
            name={`${contract.number}.pdf`}
            previewUrl={`/contracts/${contract.id}/document/preview`}
            downloadUrl={`/contracts/${contract.id}/document`}
            variant="secondary"
            size="small"
          />
          <a href={`/contracts/${contract.id}/document`}>Download PDF</a>
          {contract.canSign ? (
            <LinkButton href={`/contracts/${contract.id}/sign`} size="small">
              Sign contract
            </LinkButton>
          ) : null}
        </div>
      </header>
      {contract.documentSha256 !== null ? (
        <p className={styles.checksum}>
          SHA-256 <code className={styles.hash}>{contract.documentSha256}</code>
        </p>
      ) : null}
      <SignerList
        signers={contract.signers}
        companyName={contract.companyName}
        {...(display === undefined ? {} : { display })}
      />
    </div>
  );
}
