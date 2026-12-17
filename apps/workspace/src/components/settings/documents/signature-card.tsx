'use client';

import { useRouter } from 'next/navigation';

import { ImageUpload } from '@/components/ui/image-upload';
import { Panel } from '@/components/ui/panel';

import styles from './signature-card.module.css';

const DESCRIPTION =
  'Printed above the signature line of your quotations and invoices, next to the authorised signatory set on the company profile. Use a picture with a white or see-through background. Documents already issued keep the signature they were issued with.';

export interface SignatureCardProps {
  /** The entity the signature belongs to: the image owner. */
  organisationId: string;
  /** The current signature image, or null when none is set. */
  documentId: string | null;
}

export function SignatureCard({
  organisationId,
  documentId,
}: SignatureCardProps): React.JSX.Element {
  const router = useRouter();

  return (
    <Panel title="Signature" description={DESCRIPTION}>
      <ImageUpload
        ownerType="entity_signature"
        ownerId={organisationId}
        imageDocumentId={documentId}
        name="the signature"
        seedId={organisationId}
        shape="square"
        fit="contain"
        size="xlarge"
        label="Signature"
        placeholder={<span className={styles.empty}>No signature</span>}
        onChange={() => router.refresh()}
      />
    </Panel>
  );
}
