import type { PeopleGoLiveDto } from '@bos/contracts';
import { Controller, Get } from '@nestjs/common';

import { Can } from '../../platform/authz/decorators';
import { PeopleGoLiveService } from './go-live.service';

@Controller('v1/people/go-live')
export class PeopleGoLiveController {
  constructor(private readonly goLive: PeopleGoLiveService) {}

  @Get()
  @Can('people.retention.manage')
  get(): Promise<PeopleGoLiveDto> {
    return this.goLive.get();
  }
}
