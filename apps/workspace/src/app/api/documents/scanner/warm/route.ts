// Starts the virus scanner when an upload screen opens (X-C11). Best effort: always 204 once the caller is signed in.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  void req;
  throw new Error('not implemented');
}
