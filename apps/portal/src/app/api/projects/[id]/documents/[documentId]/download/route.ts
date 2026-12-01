import { projectFile, type ProjectFileContext } from '@/app/api/projects/_lib/project-file';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(_req: Request, ctx: ProjectFileContext) {
  return projectFile(ctx, 'download');
}
