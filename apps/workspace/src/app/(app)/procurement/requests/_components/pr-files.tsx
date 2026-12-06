'use client';

import type { PurchaseRequestAttachmentView } from '@bos/contracts';
import type { JSX } from 'react';

export interface PrFilesProps {
  prId: string;
  files: PurchaseRequestAttachmentView[];
  /** True when the reader may not change files (approver, other reader, or the request is past draft or returned). */
  readOnly: boolean;
  isEmergency: boolean;
}

export function PrFiles(_props: PrFilesProps): JSX.Element | null {
  return null;
}
