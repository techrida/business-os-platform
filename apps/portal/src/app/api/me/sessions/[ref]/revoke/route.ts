import { sessionRouteHandlers } from '@/lib/api-sessions';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** `POST /api/me/sessions/:ref/revoke`: end one of this person's other sessions. */
export const POST = sessionRouteHandlers.revokeSession;
