// Per-user telemetry opt-in preference (GET/PATCH /v1/me/telemetry).
// Stored on app.users.telemetry_opt_in (default true on production accounts; toggleable by the user).
import { TelemetryPreferenceSchema } from '@bos/contracts';
import { users } from '@bos/db';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  Patch,
} from '@nestjs/common';
import { and, eq } from 'drizzle-orm';

import { AnyAuthenticated } from '../../platform/authz/decorators';
import { principal } from '../../platform/authz/principal';
import { DB, type Db } from '../../platform/db/db.module';
import { ctx } from '../../platform/tenancy/request-context';

@Controller('v1/me/telemetry')
export class MyTelemetryController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @Get()
  @AnyAuthenticated()
  async get(): Promise<{ optIn: boolean }> {
    const c = ctx();
    const p = principal();
    const [row] = await this.db
      .select({ telemetryOptIn: users.telemetryOptIn })
      .from(users)
      .where(and(eq(users.tenantId, c.tenantId), eq(users.id, p.userId)))
      .limit(1);
    return { optIn: row?.telemetryOptIn ?? true };
  }

  @Patch()
  @AnyAuthenticated()
  async update(@Body() body: unknown): Promise<{ optIn: boolean }> {
    const parsed = TelemetryPreferenceSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Invalid telemetry preference');
    const c = ctx();
    const p = principal();
    await this.db
      .update(users)
      .set({ telemetryOptIn: parsed.data.optIn, updatedAt: new Date() })
      .where(and(eq(users.tenantId, c.tenantId), eq(users.id, p.userId)));
    return { optIn: parsed.data.optIn };
  }
}
