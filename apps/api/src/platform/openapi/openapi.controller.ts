import { buildOpenApiDocument, type OpenApiDocument } from '@bos/contracts';
import { Controller, Get } from '@nestjs/common';

import { Public } from '../auth/public.decorator';

/** The public API description. Open to anyone: it holds route shapes, never company data. */
@Controller('v1')
export class OpenApiController {
  private readonly doc: OpenApiDocument = buildOpenApiDocument();

  @Get('openapi.json')
  @Public()
  document(): OpenApiDocument {
    return this.doc;
  }
}
