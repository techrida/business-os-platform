import { isGuid } from '@/components/p2/customers/format';
import { handleProofUploadRoute } from '@/lib/proof-route';

import { uploadTaxProof } from '../_lib/proof-upload';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function POST(req: Request): Promise<Response> {
  return handleProofUploadRoute<{
    ownerType: 'tax_return' | 'tax_payment';
    taxReturnId?: string;
  }>(req, {
    permission: 'tax.return.file',
    forbiddenMessage: 'Your roles do not include filing VAT returns and recording tax payments.',
    notFoundMessage: 'We could not find that return. Reload the page.',
    conflictMessage: 'This return is already filed.',
    parseOwner: (r) => {
      const ownerType = r.headers.get('x-proof-owner');
      if (ownerType !== 'tax_return' && ownerType !== 'tax_payment') {
        return {
          ok: false,
          message: 'Open the VAT return again before adding proof.',
          status: 400,
        };
      }
      const taxReturnId = r.headers.get('x-tax-return-id') ?? '';
      if (ownerType === 'tax_return' && !isGuid(taxReturnId)) {
        return {
          ok: false,
          message: 'Open the VAT return again before adding proof.',
          status: 400,
        };
      }
      return {
        ok: true,
        value: { ownerType, ...(ownerType === 'tax_return' ? { taxReturnId } : {}) },
      };
    },
    upload: (session, { owner, ...rest }) => uploadTaxProof(session, { ...owner, ...rest }),
  });
}
