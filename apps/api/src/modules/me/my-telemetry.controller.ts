// Per-user telemetry opt-in preference (GET/PATCH /v1/me/telemetry).
// Stored on app.users.telemetry_opt_in (default true on production accounts; toggleable by the user).
import { Body, Controller, Get, Header, Patch } from '@nestjs/common';

import { AnyAuthenticated } from '../../platform/authz/decorators';
import { MyTelemetryService } from './my-telemetry.service';

@Controller('v1/me/telemetry')
export class MyTelemetryController {
  constructor(private readonly telemetry: MyTelemetryService) {}

  @Get()
  @AnyAuthenticated()
  @Header('Cache-Control', 'no-store')
  get(): Promise<{ optIn: boolean }> {
    return this.telemetry.get();
  }

  @Patch()
  @AnyAuthenticated()
  @Header('Cache-Control', 'no-store')
  update(@Body() body: unknown): Promise<{ optIn: boolean }> {
    return this.telemetry.update(body);
  }
}
