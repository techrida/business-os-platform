// The setup status route: what the acting entity still has to set up, and whether each step is done.
// Founder-only by default through admin.settings.write.
import type { SetupStatusDto } from '@bos/contracts';
import { Controller, Get } from '@nestjs/common';

import { Can } from '../authz/decorators';
import { requestTx } from '../db/tx';
import { SetupService } from './setup.service';

@Controller('v1/admin/setup-status')
export class SetupController {
  constructor(private readonly setup: SetupService) {}

  @Get()
  @Can('admin.settings.write')
  status(): Promise<SetupStatusDto> {
    return this.setup.status(requestTx().scope);
  }
}
