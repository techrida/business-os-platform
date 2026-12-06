import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const APP = join(process.cwd(), 'src', 'app', '(app)');
const IMPORT_LINE =
  "import { RecordComments } from '@/components/ui/record-comments/record-comments';";

const PAGES: readonly { file: string; type: string }[] = [
  { file: 'leads/[id]/page.tsx', type: 'lead' },
  { file: 'opportunities/[id]/page.tsx', type: 'opportunity' },
  { file: 'customers/[id]/page.tsx', type: 'customer' },
  { file: 'quotations/[id]/(detail)/page.tsx', type: 'quotation' },
  { file: 'sales-orders/[id]/page.tsx', type: 'sales_order' },
  { file: 'invoices/[id]/page.tsx', type: 'invoice' },
  { file: 'payments/[id]/page.tsx', type: 'payment' },
  { file: 'projects/[id]/page.tsx', type: 'project' },
];

describe('record pages', () => {
  it('G1 eight record pages mount the comment panel with their subject type', () => {
    for (const { file, type } of PAGES) {
      const source = readFileSync(join(APP, file), 'utf8');
      expect(source, file).toContain(IMPORT_LINE);
      const mount = `<RecordComments subjectType="${type}" subjectId={id} />`;
      expect(source.split(mount).length - 1, file).toBe(1);
      expect(source.match(/<RecordComments /g)?.length, file).toBe(1);
    }
  });
});
