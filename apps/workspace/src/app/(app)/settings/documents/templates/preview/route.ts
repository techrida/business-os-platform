import { PreviewDocumentTemplateBodySchema } from '@bos/contracts';

import { apiFetch } from '@/lib/api';
import { PREVIEW_PATH } from '@/lib/api-templates';
import { forbiddenOrigin, isSameOrigin, jsonResponse, routeSession } from '@/lib/bff';

import { unknownFieldKeys, unknownFieldsMessage } from '../_components/labels';

// The editor's Preview: the unsaved template drawn on the sample quotation, as PDF bytes the dialog draws with
// PdfPages. A route handler gets no layout, so it checks the Origin and the staff session itself; the API checks
// templates.manage. Error text is ours, never the API's.

const reply = (message: string, status: number): Response =>
  jsonResponse({ error: { message } }, status);

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

export async function POST(req: Request): Promise<Response> {
  if (!isSameOrigin(req)) return forbiddenOrigin();
  const session = await routeSession();
  if (session instanceof Response) return session;
  const parsed = PreviewDocumentTemplateBodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return reply('The template could not be read.', 400);

  let res: Response;
  try {
    res = await apiFetch(session, PREVIEW_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(parsed.data),
    });
  } catch {
    return reply('The preview could not be drawn.', 502);
  }
  if (res.ok) {
    return new Response(await res.arrayBuffer(), {
      status: 200,
      headers: { 'content-type': 'application/pdf', 'cache-control': 'no-store' },
    });
  }
  const error = (
    (await readBody(res)) as { error?: { code?: unknown; details?: unknown } } | undefined
  )?.error;
  if (res.status === 400 && error?.code === 'unknown_merge_field') {
    return reply(unknownFieldsMessage(unknownFieldKeys(error.details)), 400);
  }
  if (res.status === 403) return reply('You cannot preview templates.', 403);
  if (res.status === 503) {
    return reply(
      'The preview is not available right now. Save the draft and try again later.',
      503,
    );
  }
  return reply('The preview could not be drawn.', 502);
}
