import { sessionRouteHandlers } from '@/lib/api-sessions';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** `GET /api/me/sign-ins`: this person's recent sign-in history. */
export const GET = sessionRouteHandlers.listSignIns;
