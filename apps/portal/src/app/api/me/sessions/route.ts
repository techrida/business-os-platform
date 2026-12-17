import { sessionRouteHandlers } from '@/lib/api-sessions';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** `GET /api/me/sessions`: this person's live sessions, including this app's private session times. */
export const GET = sessionRouteHandlers.listSessions;
