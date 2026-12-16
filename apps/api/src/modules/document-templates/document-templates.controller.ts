// Routes of the template library (unit C11, names/commercial/api.md 1.6). Thin: every rule is in
// DocumentTemplatesService. Routes keyed by an id hand the raw body over, so the service finds the row first (R-78).
import {
  CreateDocumentTemplateBodySchema,
  type DocumentTemplateDto,
  ListDocumentTemplatesQuerySchema,
  PreviewDocumentTemplateBodySchema,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  StreamableFile,
} from '@nestjs/common';

import { AnyAuthenticated, Can } from '../../platform/authz/decorators';
import { parseOr400 } from '../approvals/approvals.controller';
import { DocumentTemplatesService } from './document-templates.service';

@Controller('v1/document-templates')
export class DocumentTemplatesController {
  constructor(private readonly templates: DocumentTemplatesService) {}

  @Get()
  @AnyAuthenticated()
  list(@Query() query: unknown): Promise<DocumentTemplateDto[]> {
    return this.templates.list(parseOr400(ListDocumentTemplatesQuerySchema, query));
  }

  // Declared before `:id` so `preview` is never read as an id.
  @Post('preview')
  @Can('templates.manage')
  @HttpCode(200)
  @Header('Content-Type', 'application/pdf')
  async preview(@Body() body: unknown): Promise<StreamableFile> {
    const pdf = await this.templates.preview(parseOr400(PreviewDocumentTemplateBodySchema, body));
    return new StreamableFile(pdf);
  }

  @Get(':id')
  @AnyAuthenticated()
  get(@Param('id', ParseUUIDPipe) id: string): Promise<DocumentTemplateDto> {
    return this.templates.get(id);
  }

  @Post()
  @Can('templates.manage')
  create(@Body() body: unknown): Promise<DocumentTemplateDto> {
    return this.templates.create(parseOr400(CreateDocumentTemplateBodySchema, body));
  }

  @Patch(':id')
  @Can('templates.manage')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<DocumentTemplateDto> {
    return this.templates.update(id, body);
  }

  @Post(':id/publish')
  @Can('templates.manage')
  @HttpCode(200)
  publish(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<DocumentTemplateDto> {
    return this.templates.publish(id, body);
  }

  @Post(':id/set-default')
  @Can('templates.manage')
  @HttpCode(200)
  setDefault(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<DocumentTemplateDto> {
    return this.templates.setDefault(id, body);
  }

  @Post(':id/retire')
  @Can('templates.manage')
  @HttpCode(200)
  retire(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<DocumentTemplateDto> {
    return this.templates.retire(id, body);
  }

  @Post(':id/confirm-wording')
  @Can('contract.sign')
  @HttpCode(200)
  confirmWording(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<DocumentTemplateDto> {
    return this.templates.confirmWording(id, body);
  }

  @Post(':id/discard')
  @Can('templates.manage')
  @HttpCode(204)
  discard(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<void> {
    return this.templates.discard(id, body);
  }
}
