'use client';

export interface ReceiptCaptureProps {
  claimId: string | null;
  /** Creates the draft when claimId is null; null on failure (the form shows why). */
  ensureClaim: () => Promise<string | null>;
  documentIds: readonly string[];
  onChange: (documentIds: string[]) => void;
  disabled?: boolean | undefined;
}

/** Photographs a receipt, uploads it to the claim and follows its file check. */
export function ReceiptCapture(_props: ReceiptCaptureProps): React.JSX.Element {
  throw new Error('not implemented');
}
