import { listWarehouses } from '@/lib/api-warehouses';
import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The active warehouses of the acting entity with their active locations, for WarehousePicker and LocationPicker.
 * Gate: inventory.stock.read, the same grant the API's warehouse reads need.
 */
export async function GET(): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  if (!hasGrant(await getGrants(session), 'inventory.stock.read'))
    return jsonResponse({ error: { message: 'Your roles do not include seeing stock.' } }, 403);
  try {
    const rows = await listWarehouses(session, { status: ['active'] });
    return jsonResponse({
      warehouses: rows.map((w) => ({
        id: w.id,
        code: w.code,
        name: w.name,
        isDefault: w.isDefault,
        locations: w.locations
          .filter((l) => l.status === 'active')
          .map((l) => ({ id: l.id, code: l.code, name: l.name, kind: l.kind })),
      })),
    });
  } catch (err) {
    return errorResponse(err);
  }
}
