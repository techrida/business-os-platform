// Routes of an employee's documents (P7 unit H07, plan names/people/api.md section 7). Thin: the path ids are
// parsed here, and the body is handed over raw, so the service validates it only after its scoped record lookup
// (a foreign or unknown employee or document is a 404, never a 400).
import {
  peopleId,
  type CreatedEmployeeDocumentDto,
  type EmployeeDocumentDto,
} from '@bos/contracts';
import { Body, Controller, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';

import { Can } from '../../platform/authz/decorators';
import { parseOr400 } from '../approvals/approvals.controller';
import { EmployeeDocumentsService } from './employee-documents.service';

@Controller('v1/employees')
export class EmployeeDocumentsController {
  constructor(private readonly service: EmployeeDocumentsService) {}

  @Get(':id/documents')
  @Can('employee.document.read')
  list(@Param('id') id: string): Promise<EmployeeDocumentDto[]> {
    return this.service.list(parseOr400(peopleId, id));
  }

  @Post(':id/documents')
  @HttpCode(201)
  @Can('employee.document.write')
  create(@Param('id') id: string, @Body() body: unknown): Promise<CreatedEmployeeDocumentDto> {
    return this.service.create(parseOr400(peopleId, id), body);
  }

  @Patch(':id/documents/:docId')
  @Can('employee.document.write')
  update(
    @Param('id') id: string,
    @Param('docId') docId: string,
    @Body() body: unknown,
  ): Promise<EmployeeDocumentDto> {
    return this.service.update(parseOr400(peopleId, id), parseOr400(peopleId, docId), body);
  }

  @Post(':id/documents/:docId/remove')
  @HttpCode(200)
  @Can('employee.document.write')
  remove(
    @Param('id') id: string,
    @Param('docId') docId: string,
    @Body() body: unknown,
  ): Promise<EmployeeDocumentDto> {
    return this.service.remove(parseOr400(peopleId, id), parseOr400(peopleId, docId), body);
  }
}
