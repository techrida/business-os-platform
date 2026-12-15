// Read-only picker route for stored posting events used in posting-rule previews (P7 unit F34).
import { PostingEventPickQuerySchema, type PostingEventPickDto } from '@bos/contracts';
import { Controller, Get, Query } from '@nestjs/common';

import { Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { PostingEventPickerService } from './posting-event-picker.service';

@Controller('v1/gl')
export class GlPostingEventsController {
  constructor(private readonly picker: PostingEventPickerService) {}

  @Get('posting-events')
  @Can('gl.account.read')
  list(@Query() raw: unknown): Promise<PostingEventPickDto[]> {
    return this.picker.list(parseOr400(PostingEventPickQuerySchema, raw));
  }
}
