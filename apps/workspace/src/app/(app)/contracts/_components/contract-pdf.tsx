import type { ContractVersionDto } from '@bos/contracts';

import { PdfFailed } from '@/components/p2/quotations/pdf-failed';
import { ViewDocument } from '@/components/ui/view-document';

import styles from './contracts.module.css';

/**
 * The PDF of one contract version: a viewer, or the words that say why there is none yet. Nothing here requests the
 * document: the routes behind the links issue a single-use signed link on every call.
 */
export function ContractPdf({
  contractId,
  number,
  version,
  retry,
}: {
  contractId: string;
  number: string;
  version: ContractVersionDto;
  /** Offer Retry on a failed render: only to a viewer who may draft, as the retry route requires `contract.draft`. */
  retry: boolean;
}) {
  const href = `/contracts/${contractId}/versions/${version.id}/document`;
  if (version.status === 'draft' || version.status === 'returned') {
    return <p>The PDF is made when the contract is submitted.</p>;
  }
  if (version.renderState === 'rendered') {
    return (
      <ViewDocument
        name={`${number}-v${version.versionNo}.pdf`}
        previewUrl={`${href}/preview`}
        downloadUrl={href}
        label="View PDF"
        variant="link"
        withDownload
        downloadInApp
        pollWhilePreparing
        retryUrl={retry ? `${href}/retry` : undefined}
        context={`of version ${version.versionNo}`}
      />
    );
  }
  if (version.renderState === 'failed') {
    return (
      <span className={styles.pdfWords}>
        <PdfFailed retryHref={retry ? `${href}/retry` : undefined} />
      </span>
    );
  }
  return (
    <p>
      The PDF is being prepared. Reload the page in a minute.{' '}
      <a href={`/contracts/${contractId}`}>Reload</a>
    </p>
  );
}
