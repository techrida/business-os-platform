// The merge fields a template editor may offer (unit C11): GET /v1/document-template-fields?documentType.
import { DocumentTemplateTypeSchema, type MergeFieldList } from '@bos/contracts';
import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';

import { Can } from '../../platform/authz/decorators';
import { parseOr400 } from '../approvals/approvals.controller';
import { DocumentTemplatesService } from './document-templates.service';

const FieldsQuerySchema = z.strictObject({ documentType: DocumentTemplateTypeSchema });

@Controller('v1/document-template-fields')
export class DocumentTemplateFieldsController {
  constructor(private readonly templates: DocumentTemplatesService) {}

  @Get()
  @Can('templates.manage')
  fields(@Query() query: unknown): MergeFieldList {
    return this.templates.fields(parseOr400(FieldsQuerySchema, query).documentType);
  }
}
