// What every demo seed function gets (P7, plan names/platform/api.md section 4m). Created by H01 so the People
// seed file compiles; X-U08 adds run.ts and the other lane files beside it.
import type { Pool } from 'pg';

export interface DemoSeedContext {
  /** Owner-role pool of the stack being seeded. */
  pool: Pool;
  tenantId: string;
  organizationId: string;
  /** Persona key (PersonaSpec.key) to `app.users.id`. */
  users: ReadonlyMap<string, string>;
  correlationId: string;
}
