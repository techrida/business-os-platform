// HTTP routes for a project's PM configuration: states, labels, cycles and saved views. Thin controllers: Zod
// validation here, every record rule (project reach, read-only project, ownership) in the services. Reads carry
// `pm.work_item.read`, as every PM read does; each write carries its own configuration permission.
import {
  CreatePmCycleBodySchema,
  CreatePmLabelBodySchema,
  CreatePmSavedViewBodySchema,
  CreatePmStateBodySchema,
  type PmCycleDto,
  type PmLabelDto,
  type PmSavedViewDto,
  type PmStateDto,
  UpdatePmStateBodySchema,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';

import { Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import {
  ArchivePmCycleBodySchema,
  UpdatePmCycleBodySchema,
  UpdatePmLabelBodySchema,
  UpdatePmSavedViewBodySchema,
} from './pm-config.shared';
import { PmCyclesService } from './pm-cycles.service';
import { PmLabelsService } from './pm-labels.service';
import { PmStatesService } from './pm-states.service';
import { PmViewsService } from './pm-views.service';

@Controller('v1/pm/projects/:projectId/states')
export class PmStatesController {
  constructor(private readonly states: PmStatesService) {}

  /** 200, ordered by sequence. 404 when the project is out of reach. */
  @Get()
  @Can('pm.work_item.read')
  list(@Param('projectId', ParseUUIDPipe) projectId: string): Promise<PmStateDto[]> {
    return this.states.list(projectId);
  }

  /** 201. 422 duplicate name or read-only project, 403 out of reach. */
  @Post()
  @Can('pm.state.write')
  create(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() body: unknown,
  ): Promise<PmStateDto> {
    return this.states.create(projectId, parseOr400(CreatePmStateBodySchema, body));
  }

  /** 200. `isDefault: true` moves the project's default here. 404 unknown, 422 duplicate name. */
  @Patch(':id')
  @Can('pm.state.write')
  update(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PmStateDto> {
    return this.states.update(projectId, id, parseOr400(UpdatePmStateBodySchema, body));
  }

  /** 204. 422 when it is the default, still used by a work item, or the last state of its group. */
  @Delete(':id')
  @HttpCode(204)
  @Can('pm.state.write')
  remove(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    return this.states.remove(projectId, id);
  }
}

@Controller('v1/pm/projects/:projectId/labels')
export class PmLabelsController {
  constructor(private readonly labels: PmLabelsService) {}

  @Get()
  @Can('pm.work_item.read')
  list(@Param('projectId', ParseUUIDPipe) projectId: string): Promise<PmLabelDto[]> {
    return this.labels.list(projectId);
  }

  /** 201. 422 duplicate name or a parent outside this project. */
  @Post()
  @Can('pm.label.write')
  create(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() body: unknown,
  ): Promise<PmLabelDto> {
    return this.labels.create(projectId, parseOr400(CreatePmLabelBodySchema, body));
  }

  /** 200. 422 duplicate name, unknown parent, or a parent that would nest the label under itself. */
  @Patch(':id')
  @Can('pm.label.write')
  update(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PmLabelDto> {
    return this.labels.update(projectId, id, parseOr400(UpdatePmLabelBodySchema, body));
  }

  /** 204, removing the label from its work items. 422 while child labels exist. */
  @Delete(':id')
  @HttpCode(204)
  @Can('pm.label.write')
  remove(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    return this.labels.remove(projectId, id);
  }
}

@Controller('v1/pm/projects/:projectId/cycles')
export class PmCyclesController {
  constructor(private readonly cycles: PmCyclesService) {}

  /** 200 with the live (unarchived) cycles. */
  @Get()
  @Can('pm.work_item.read')
  list(@Param('projectId', ParseUUIDPipe) projectId: string): Promise<PmCycleDto[]> {
    return this.cycles.list(projectId);
  }

  /** 201, owned by the caller. */
  @Post()
  @Can('pm.cycle.write')
  create(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() body: unknown,
  ): Promise<PmCycleDto> {
    return this.cycles.create(projectId, parseOr400(CreatePmCycleBodySchema, body));
  }

  /** 200. 409 stale expectedVersion, 422 dates out of order or an archived cycle. */
  @Patch(':id')
  @Can('pm.cycle.write')
  update(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PmCycleDto> {
    return this.cycles.update(projectId, id, parseOr400(UpdatePmCycleBodySchema, body));
  }

  /** 200 with the archived cycle. 409 stale expectedVersion, 422 already archived. */
  @Post(':id/archive')
  @HttpCode(200)
  @Can('pm.cycle.write')
  archive(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PmCycleDto> {
    return this.cycles.archive(projectId, id, parseOr400(ArchivePmCycleBodySchema, body));
  }

  /** 204. 422 while work items are in the cycle: archive it instead. */
  @Delete(':id')
  @HttpCode(204)
  @Can('pm.cycle.write')
  remove(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    return this.cycles.remove(projectId, id);
  }
}

@Controller('v1/pm/projects/:projectId/views')
export class PmViewsController {
  constructor(private readonly views: PmViewsService) {}

  /** 200 with the shared views and the caller's own. */
  @Get()
  @Can('pm.work_item.read')
  list(@Param('projectId', ParseUUIDPipe) projectId: string): Promise<PmSavedViewDto[]> {
    return this.views.list(projectId);
  }

  /** 200. 404 for someone else's private view. */
  @Get(':id')
  @Can('pm.work_item.read')
  get(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<PmSavedViewDto> {
    return this.views.get(projectId, id);
  }

  /** 201, owned by the caller. 422 `invalid_filter` when the filters cannot be applied. */
  @Post()
  @Can('pm.view.write')
  create(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() body: unknown,
  ): Promise<PmSavedViewDto> {
    return this.views.create(projectId, parseOr400(CreatePmSavedViewBodySchema, body));
  }

  /**
   * 200. 403 someone else's locked view, or a non-owner changing `shared`/`isLocked`; 404 someone else's private
   * view; 409 stale expectedVersion; 422 `invalid_filter`.
   */
  @Patch(':id')
  @Can('pm.view.write')
  update(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PmSavedViewDto> {
    return this.views.update(projectId, id, parseOr400(UpdatePmSavedViewBodySchema, body));
  }

  /** 204. 403 someone else's locked view, 404 someone else's private view. */
  @Delete(':id')
  @HttpCode(204)
  @Can('pm.view.write')
  remove(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    return this.views.remove(projectId, id);
  }
}
