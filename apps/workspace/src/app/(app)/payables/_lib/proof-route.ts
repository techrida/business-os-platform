import { UUID } from '@/components/p2/crm/action-helpers';
import { handleProofUploadRoute } from '@/lib/proof-route';
import type { Session } from '@/lib/session';

export interface ProofUploadRouteOptions {
  ownerHeaderName: string;
  forbiddenMessage: string;
  invalidOwnerMessage: string;
  notFoundMessage: string;
  conflictMessage: string;
  upload: (
    session: Session,
    input: {
      ownerId: string;
      idempotencyKey: string;
      filename: string;
      mime: string;
      size: number;
      body: ReadableStream<Uint8Array>;
    },
  ) => Promise<string>;
}

export function createProofUploadRoute(
  opts: ProofUploadRouteOptions,
): (req: Request) => Promise<Response> {
  return (req: Request) =>
    handleProofUploadRoute(req, {
      permission: 'payables.payout.record',
      forbiddenMessage: opts.forbiddenMessage,
      notFoundMessage: opts.notFoundMessage,
      conflictMessage: opts.conflictMessage,
      parseOwner: (r) => {
        const ownerId = r.headers.get(opts.ownerHeaderName) ?? '';
        if (!UUID.test(ownerId)) {
          return { ok: false, message: opts.invalidOwnerMessage, status: 400 };
        }
        const idempotencyKey = r.headers.get('idempotency-key') ?? '';
        if (!UUID.test(idempotencyKey)) {
          return { ok: false, message: 'Reload the page before adding proof.', status: 400 };
        }
        return { ok: true, value: { ownerId, idempotencyKey } };
      },
      upload: (session, { owner, ...rest }) =>
        opts.upload(session, {
          ownerId: owner.ownerId,
          idempotencyKey: owner.idempotencyKey,
          ...rest,
        }),
    });
}
