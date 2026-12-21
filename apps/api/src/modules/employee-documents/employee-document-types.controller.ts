// Routes of the employee document types (P7 unit H07, plan names/people/api.md section 7). Thin: parse, call. The
// PATCH body is parsed inside the service after its scoped lookup, so a foreign id is a 404 and not a 400.
import {
  CreateEmployeeDocumentTypeBodySchema,
  peopleId,
  type EmployeeDocumentTypeDto,
} from '@bos/contracts';
import { Body, Controller, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';

import { Can } from '../../platform/authz/decorators';
import { parseOr400 } from '../approvals/approvals.controller';
import { EmployeeDocumentsCaller } from './employee-documents.caller';
import { EmployeeDocumentTypesService } from './employee-document-types.service';

@Controller('v1/people/document-types')
export class EmployeeDocumentTypesController {
  constructor(
    private readonly types: EmployeeDocumentTypesService,
    private readonly caller: EmployeeDocumentsCaller,
  ) {}

  @Get()
  @Can('employee.document.read')
  list(): Promise<EmployeeDocumentTypeDto[]> {
    const { scope, actor } = this.caller.current();
    return this.types.list(scope, actor);
  }

  @Post()
  @HttpCode(201)
  @Can('employee.document.write')
  create(@Body() body: unknown): Promise<EmployeeDocumentTypeDto> {
    const { scope, actor } = this.caller.current();
    return this.types.create(scope, actor, parseOr400(CreateEmployeeDocumentTypeBodySchema, body));
  }

  @Patch(':id')
  @Can('employee.document.write')
  update(@Param('id') id: string, @Body() body: unknown): Promise<EmployeeDocumentTypeDto> {
    const { scope, actor } = this.caller.current();
    return this.types.update(scope, actor, parseOr400(peopleId, id), body);
  }
}
