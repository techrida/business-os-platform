import { BANK_FILE_FORMAT_LABEL } from '@bos/contracts';

import { Alert } from '@/components/ui/alert';

/** The bank has not confirmed that it accepts the exported file layout. */
export function FormatNotConfirmed() {
  return (
    <Alert tone="warning" role="status">
      {BANK_FILE_FORMAT_LABEL}
    </Alert>
  );
}
