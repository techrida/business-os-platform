import { sessionRouteHandlers } from '@/lib/api-sessions';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** `POST /api/me/sessions/revoke-others`: end every other live session after a recent sign-in. */
export const POST = sessionRouteHandlers.revokeOtherSessions;
