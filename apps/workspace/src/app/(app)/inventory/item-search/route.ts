export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(_req: Request): Promise<Response> {
  return Promise.reject(new Error('not implemented'));
}
