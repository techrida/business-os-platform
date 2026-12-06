export const dynamic = 'force-dynamic';

export async function GET(_req: Request): Promise<Response> {
  await Promise.resolve();
  throw new Error('not implemented');
}
