import type { ReactNode } from 'react';

import { getDocument } from '@/components/p2/crm/verification-api';
import {
  downloadHref,
  fileOf,
  previewHref,
  type FileView,
} from '@/components/p2/crm/verification-file';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { FilePreviewDialog } from '@/components/ui/file-preview-dialog';
import { Icon } from '@/components/ui/icon';
import { Panel } from '@/components/ui/panel';
import { formatBytes, scanLabel } from '@/lib/kernel-ui';
import type { Session } from '@/lib/session';

import styles from '../../../payments/payments.module.css';

type Proof = { documentId: string; file: FileView | null };

/** Each proof is read on its own, so one missing file does not hide the others. */
async function loadProofs(session: Session, ids: readonly string[]): Promise<Proof[]> {
  return Promise.all(
    ids.map(async (documentId): Promise<Proof> => {
      try {
        return { documentId, file: fileOf(await getDocument(session, documentId)) };
      } catch {
        return { documentId, file: null };
      }
    }),
  );
}

/** The proof files of a payout, with their scan status; a clean file opens in a preview. */
export async function ProofList(props: {
  session: Session;
  proofDocumentIds: readonly string[];
}): Promise<ReactNode> {
  const proofs = await loadProofs(props.session, props.proofDocumentIds);
  return (
    <Panel title="Proof">
      {proofs.length === 0 ? (
        <p className={styles.note}>No proof attached.</p>
      ) : (
        <ul className={styles.files}>
          {proofs.map(({ documentId, file }) => {
            if (file === null) {
              return (
                <li key={documentId} className={styles.file}>
                  <span className={styles.quiet}>
                    Payment proof could not be loaded. Reload the page to try again.
                  </span>
                </li>
              );
            }
            const scan = scanLabel(file.status);
            return (
              <li key={documentId} className={styles.file}>
                {file.status === 'clean' ? (
                  <FilePreviewDialog
                    name={file.filename}
                    mimeType={file.mimeType}
                    previewUrl={previewHref(file)}
                    downloadUrl={downloadHref(file)}
                    trigger={
                      <Button variant="tertiary" size="small" className={styles.fileTrigger}>
                        <Icon name="file-text" size={16} />
                        {file.filename}
                      </Button>
                    }
                  />
                ) : (
                  <span className={styles.wrap}>{file.filename}</span>
                )}
                <span className={styles.quiet}>{formatBytes(file.sizeBytes)}</span>
                <Badge
                  tone={
                    scan.tone === 'good' ? 'success' : scan.tone === 'wait' ? 'warning' : 'error'
                  }
                >
                  {scan.text}
                </Badge>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
