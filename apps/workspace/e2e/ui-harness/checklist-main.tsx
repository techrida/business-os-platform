import type { ChecklistItem } from '@bos/contracts';
import { createRoot } from 'react-dom/client';

import '@/styles/tokens.css';
import '@/styles/token-overrides.css';
import '@/styles/globals.css';

import { ChecklistFile } from '@/app/(app)/verification/[id]/checklist-file';
import { WorkspaceToaster } from '@/components/ui/toast';

/**
 * One checklist row of a draft KYB case with the real attach dialog. `?key=` picks the item. The upload
 * route, the file preview and the attach action (see case-actions-stub.ts) are answered by the test with
 * `page.route`, so the dialog runs in a real browser with no stack.
 */
const key = (new URLSearchParams(window.location.search).get('key') ??
  'tax_clearance') as ChecklistItem['key'];
const label = key === 'tax_clearance' ? 'Tax clearance certificate' : 'Other document';

function Row() {
  return (
    <table style={{ margin: 24 }}>
      <tbody>
        <tr>
          <th scope="row">{label}</th>
          <td>
            <ChecklistFile
              caseId="7b0f1f8e-6a4e-4d5c-9a51-1d2c3b4a5f60"
              version={3}
              caseStatus="draft"
              item={{ key, required: true, status: 'missing', documentId: null, expiresOn: null }}
              label={label}
              file={null}
              mayAttach
              mayRemove
              allowedMime={['image/png', 'application/pdf']}
              maxBytes={10 * 1024 * 1024}
            />
          </td>
        </tr>
      </tbody>
    </table>
  );
}

createRoot(document.getElementById('root')!).render(
  <>
    <Row />
    <WorkspaceToaster />
  </>,
);
