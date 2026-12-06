'use client';

import type { RfqAttachmentView } from '@bos/contracts';

export interface RfqFilesProps {
  rfqId: string;
  files: RfqAttachmentView[];
  /** True when the reader may not change files (no procurement.sourcing, or the RFQ is not open). */
  readOnly: boolean;
}

export function RfqFiles(_props: RfqFilesProps): null {
  return null;
}
