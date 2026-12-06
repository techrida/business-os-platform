// HTTP routes of an employee's dated position and manager rows and line manager (P7 unit H03). Thin on purpose:
// parsing here, every rule in the services. The creates need an Idempotency-Key. A route with the `own` grant
// `employee.read` is reached by everyone holding it; the service answers 404 for a record the grant does not reach.
import {
  CreateManagerAssignmentBodySchema,
  CreatePositionAssignmentBodySchema,
  EndAssignmentBodySchema,
  LineManagerQuerySchema,
  type LineManagerDto,
  type ManagerAssignmentDto,
  type PositionAssignmentDto,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';

import { Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { ManagerAssignmentsService } from './manager-assignments.service';
import { PositionAssignmentsService } from './position-assignments.service';
import { StructureReadService } from './structure-read.service';

@Controller('v1/employees')
export class EmployeeStructureController {
  constructor(
    private readonly positionRows: PositionAssignmentsService,
    private readonly managerRows: ManagerAssignmentsService,
    private readonly read: StructureReadService,
  ) {}

  @Get(':id/positions')
  @Can('employee.read')
  listPositions(@Param('id', ParseUUIDPipe) id: string): Promise<PositionAssignmentDto[]> {
    return this.positionRows.list(id);
  }

  @Post(':id/positions')
  @Can('people.structure.manage')
  addPosition(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<PositionAssignmentDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.positionRows.add(id, parseOr400(CreatePositionAssignmentBodySchema, body), key);
  }

  @Post(':id/positions/:assignmentId/end')
  @HttpCode(200)
  @Can('people.structure.manage')
  endPosition(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('assignmentId', ParseUUIDPipe) assignmentId: string,
    @Body() body: unknown,
  ): Promise<PositionAssignmentDto> {
    return this.positionRows.end(id, assignmentId, parseOr400(EndAssignmentBodySchema, body));
  }

  @Get(':id/managers')
  @Can('employee.read')
  listManagers(@Param('id', ParseUUIDPipe) id: string): Promise<ManagerAssignmentDto[]> {
    return this.managerRows.list(id);
  }

  @Post(':id/managers')
  @Can('people.structure.manage')
  addManager(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<ManagerAssignmentDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.managerRows.add(id, parseOr400(CreateManagerAssignmentBodySchema, body), key);
  }

  @Post(':id/managers/:assignmentId/end')
  @HttpCode(200)
  @Can('people.structure.manage')
  endManager(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('assignmentId', ParseUUIDPipe) assignmentId: string,
    @Body() body: unknown,
  ): Promise<ManagerAssignmentDto> {
    return this.managerRows.end(id, assignmentId, parseOr400(EndAssignmentBodySchema, body));
  }

  @Get(':id/line-manager')
  @Can('employee.read')
  lineManager(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: unknown,
  ): Promise<LineManagerDto> {
    return this.read.lineManager(id, parseOr400(LineManagerQuerySchema, query).on);
  }
}
