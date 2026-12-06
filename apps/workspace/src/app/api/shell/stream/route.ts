// The shell's live badge stream (X-C17): passes the API's event stream through. Reads the session without sliding it,
// so an open tab does not keep a session alive. The token never leaves the server.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(_req: Request): Promise<Response> {
  return Promise.reject(new Error('not implemented'));
}
