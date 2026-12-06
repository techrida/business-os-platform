// Receipt photos of an expense claim. The API's owner policy is the real check (`expense.claim` over the
// claim's employee, claim in draft or returned); this route answers the plain refusals first.

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Params = { params: Promise<{ id: string }> };

export function POST(_req: Request, _params: Params): Promise<Response> {
  throw new Error('not implemented');
}

export function GET(_req: Request, _params: Params): Promise<Response> {
  throw new Error('not implemented');
}
