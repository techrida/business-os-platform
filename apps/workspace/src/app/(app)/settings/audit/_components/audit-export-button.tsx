'use client';

// Export CSV on the audit log: a same-origin POST, because the route records every export. Not the shared
// DownloadButton: that cannot read the response headers, and a cut-short export (X-BOS-Export-Truncated) must say so.
// The save steps copy components/ui/download-file.ts.
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { filenameFromDisposition } from '@/components/ui/download-file';
import { toast } from '@/components/ui/toast';

export const EXPORT_TRUNCATED_MESSAGE =
  'Only the newest 50,000 events were exported. Narrow the filters to get the rest.';

const NETWORK_MESSAGE = 'The download did not start. Check your connection and try again.';
const FALLBACK_MESSAGE = 'The file could not be downloaded.';
/** A refusal longer than this is not one of the route's sentences, so it is not shown. */
const MAX_MESSAGE_LENGTH = 200;

function save(blob: Blob, name: string) {
  const href = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.download = name;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  // The browser reads the object URL after the click returns; free it once the save has had time to start.
  setTimeout(() => URL.revokeObjectURL(href), 30_000);
}

export function AuditExportButton({ href }: { href: string }): React.JSX.Element {
  const [busy, setBusy] = useState(false);

  async function run() {
    if (busy) return;
    setBusy(true);
    try {
      let response: Response;
      try {
        response = await fetch(href, {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
        });
      } catch {
        toast.error(NETWORK_MESSAGE, { id: 'audit-export' });
        return;
      }
      if (!response.ok) {
        const text = (await response.text()).trim();
        toast.error(text !== '' && text.length <= MAX_MESSAGE_LENGTH ? text : FALLBACK_MESSAGE, {
          id: 'audit-export',
        });
        return;
      }
      let blob: Blob;
      try {
        blob = await response.blob();
      } catch {
        toast.error(NETWORK_MESSAGE, { id: 'audit-export' });
        return;
      }
      save(
        blob,
        filenameFromDisposition(response.headers.get('content-disposition')) ?? 'audit-log.csv',
      );
      if (response.headers.get('x-bos-export-truncated') === 'true') {
        toast.warning(EXPORT_TRUNCATED_MESSAGE, { id: 'audit-export-truncated' });
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button
      variant="secondary"
      aria-busy={busy || undefined}
      disabled={busy}
      onClick={() => void run()}
    >
      Export CSV
    </Button>
  );
}
