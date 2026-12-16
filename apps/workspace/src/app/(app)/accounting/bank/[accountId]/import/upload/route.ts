import { BANK_STATEMENT_MAX_BYTES } from '@bos/contracts';

import { isGuid } from '@/components/p2/customers/format';
import { previewBankStatement } from '@/lib/api-bank-statements';
import { forbiddenOrigin, isSameOrigin, jsonResponse, routeSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { statementFailure } from '../_lib/failure';

export const dynamic = 'force-dynamic';

/** Room for the multipart boundaries and part headers around one file of at most the statement limit. */
const MAX_BODY = BANK_STATEMENT_MAX_BYTES + 16_384;
const TOO_LARGE =
  'The file is larger than 5 MB. Split it by month and upload the parts one by one.';

async function readBounded(req: Request, max: number): Promise<Uint8Array | null> {
  if (req.body === null) return new Uint8Array();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

const importPage = (accountId: string) => `/accounting/bank/${accountId}/import`;

const back = (accountId: string, message: string): Response =>
  new Response(null, {
    status: 303,
    headers: {
      location: `${importPage(accountId)}?${new URLSearchParams({ error: message.slice(0, 300) })}`,
      'cache-control': 'no-store',
    },
  });

/**
 * `POST /accounting/bank/:accountId/import/upload`: the upload form's target. The origin is checked first, the file
 * is read with its size capped, and the bytes go to the API as raw `text/csv`; nothing is kept in the workspace.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ accountId: string }> },
): Promise<Response> {
  if (!isSameOrigin(req)) return forbiddenOrigin();
  const session = await routeSession();
  if (session instanceof Response) return session;
  const { accountId } = await params;
  if (!isGuid(accountId))
    return jsonResponse({ error: { message: 'There is no bank account with that id.' } }, 404);
  if (!(await getPermissionCheck(session))('bank.statement.import'))
    return back(accountId, 'Your roles do not include importing statements.');

  const contentType = req.headers.get('content-type') ?? '';
  if (!/^multipart\/form-data\s*;/i.test(contentType))
    return back(accountId, 'Send the file as a file upload.');
  const length = req.headers.get('content-length');
  if (length !== null && Number(length) > MAX_BODY) return back(accountId, TOO_LARGE);
  const raw = await readBounded(req, MAX_BODY);
  if (raw === null) return back(accountId, TOO_LARGE);
  let file: FormDataEntryValue | null;
  try {
    const form = await new Response(raw as Uint8Array<ArrayBuffer>, {
      headers: { 'content-type': contentType },
    }).formData();
    file = form.get('file');
  } catch {
    return back(accountId, 'The upload could not be read.');
  }
  if (!(file instanceof File) || file.size === 0)
    return back(accountId, 'Choose a CSV file to upload.');
  if (file.size > BANK_STATEMENT_MAX_BYTES) return back(accountId, TOO_LARGE);

  try {
    const statement = await previewBankStatement(
      session,
      accountId,
      file.name || 'statement.csv',
      new Uint8Array(await file.arrayBuffer()),
    );
    return new Response(null, {
      status: 303,
      headers: {
        location: `${importPage(accountId)}?statement=${statement.id}`,
        'cache-control': 'no-store',
      },
    });
  } catch (err) {
    return back(accountId, statementFailure(err).message);
  }
}
