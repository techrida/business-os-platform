// Routes of attendance devices and the dated mapping of device user ids to employees (P7 unit H17). Thin: parse here,
// every rule and the tenant/entity scope in the services. Raw device punches and the mapping are HR and founder only
// (AC-11): reading needs attendance.raw.read, changing a device or a mapping attendance.config.manage.
import {
  CreateAttendanceDeviceBodySchema,
  CreateAttendanceDeviceUserBodySchema,
  ListAttendanceDeviceUsersQuerySchema,
  UpdateAttendanceDeviceBodySchema,
  UpdateAttendanceDeviceUserBodySchema,
  type AttendanceDeviceDto,
  type AttendanceDeviceUserDto,
  type UnmappedDeviceUserDto,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';

import { Can } from '../../platform/authz/decorators';
import { parseOr400 } from '../approvals/approvals.controller';
import { AttendanceDeviceUsersService } from './device-users.service';
import { AttendanceDevicesService } from './devices.service';

@Controller('v1/attendance')
export class AttendanceDevicesController {
  constructor(
    private readonly devices: AttendanceDevicesService,
    private readonly deviceUsers: AttendanceDeviceUsersService,
  ) {}

  @Get('devices')
  @Can('attendance.raw.read')
  listDevices(): Promise<AttendanceDeviceDto[]> {
    return this.devices.list();
  }

  @Post('devices')
  @HttpCode(201)
  @Can('attendance.config.manage')
  createDevice(@Body() body: unknown): Promise<AttendanceDeviceDto> {
    return this.devices.create(parseOr400(CreateAttendanceDeviceBodySchema, body));
  }

  @Patch('devices/:id')
  @Can('attendance.config.manage')
  updateDevice(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<AttendanceDeviceDto> {
    return this.devices.update(id, parseOr400(UpdateAttendanceDeviceBodySchema, body));
  }

  // Static before the dynamic mapping route, so `unmapped` is never read as a record id.
  @Get('device-users/unmapped')
  @Can('attendance.raw.read')
  listUnmapped(): Promise<UnmappedDeviceUserDto[]> {
    return this.deviceUsers.unmapped();
  }

  @Get('device-users')
  @Can('attendance.raw.read')
  listDeviceUsers(@Query() query: unknown): Promise<AttendanceDeviceUserDto[]> {
    return this.deviceUsers.list(parseOr400(ListAttendanceDeviceUsersQuerySchema, query));
  }

  @Post('device-users')
  @HttpCode(201)
  @Can('attendance.config.manage')
  createDeviceUser(@Body() body: unknown): Promise<AttendanceDeviceUserDto> {
    return this.deviceUsers.create(parseOr400(CreateAttendanceDeviceUserBodySchema, body));
  }

  @Patch('device-users/:id')
  @Can('attendance.config.manage')
  updateDeviceUser(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<AttendanceDeviceUserDto> {
    return this.deviceUsers.update(id, parseOr400(UpdateAttendanceDeviceUserBodySchema, body));
  }
}
