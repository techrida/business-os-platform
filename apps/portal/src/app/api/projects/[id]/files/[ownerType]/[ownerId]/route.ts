import { AllowedMimeSchema, CreateDocumentBodySchema, MAX_UPLOAD_BYTES } from '@bos/contracts';

import { customerRoute, jsonReply } from '@/app/api/projects/_lib/route-helpers';
import { uploadPortalProjectFile } from '@/lib/api-projects';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ id: string; ownerType: string; ownerId: string }> };

export async function POST(req: Request, ctx: Context) {
  const { id, ownerType, ownerId } = await ctx.params;
  return customerRoute(
    req,
    [id, ownerId],
    'Could not upload the file. Please try again.',
    async (session) => {
      if (
        ownerType !== 'project_shared_document' &&
        ownerType !== 'change_request' &&
        ownerType !== 'uat_package'
      ) {
        return jsonReply({ error: 'Not found.' }, 404);
      }
      let filename: string;
      try {
        filename = decodeURIComponent(req.headers.get('x-file-name') ?? '');
      } catch {
        return jsonReply({ error: 'The file name could not be read.' }, 400);
      }
      if (!CreateDocumentBodySchema.shape.filename.safeParse(filename).success) {
        return jsonReply({ error: 'Choose a file with a valid name.' }, 400);
      }
      const length = req.headers.get('content-length');
      if (!length || !/^\d+$/.test(length))
        return jsonReply({ error: 'The file size is missing or invalid.' }, 411);
      const size = Number(length);
      if (size > MAX_UPLOAD_BYTES) return jsonReply({ error: 'Choose a file up to 25 MB.' }, 413);
      if (!req.body || !size) return jsonReply({ error: 'The file is empty.' }, 422);
      const mime = req.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
      const accepted = AllowedMimeSchema.safeParse(mime);
      if (!accepted.success) return jsonReply({ error: 'This file type is not supported.' }, 415);

      const uploaded = await uploadPortalProjectFile(session, id, ownerType, ownerId, {
        filename,
        mime: accepted.data,
        size,
        body: req.body,
      });
      return { ...uploaded, filename };
    },
  );
}
