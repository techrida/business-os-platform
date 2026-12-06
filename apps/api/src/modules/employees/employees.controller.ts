// HTTP routes of the employee record (P7 unit H02; US-501, US-106). Thin on purpose: parsing here (the contracts of
// people/employees.ts), every rule in the three services. The three creates need an Idempotency-Key. Writes to
// identity numbers and bank accounts, and their reveals, need a recent sign-in: the ID token in `x-bos-id-token` is
// checked here, before the service opens its transaction (it may call the sign-in service).
import type {
  EmployeeBankAccountDto,
  EmployeeDto,
  EmployeeIdentifierDto,
  EmployeeListItemDto,
  RevealedValueDto,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Inject,
  Optional,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';

import type { AuthenticatedRequest } from '../../platform/auth/claims';
import { JwtVerifier } from '../../platform/auth/jwt-verifier';
import {
  DEFAULT_STEP_UP_MAX_AGE_SECONDS,
  ID_TOKEN_HEADER,
  STEP_UP_MAX_AGE_SECONDS,
} from '../../platform/auth/step-up';
import { Can } from '../../platform/authz/decorators';
import { EmployeeBankAccountsService } from './employee-bank-accounts.service';
import { EmployeeIdentifiersService } from './employee-identifiers.service';
import { EmployeesService } from './employees.service';

@Controller('v1/employees')
export class EmployeesController {
  constructor(
    private readonly employees: EmployeesService,
    private readonly identifiers: EmployeeIdentifiersService,
    private readonly bank: EmployeeBankAccountsService,
    private readonly verifier: JwtVerifier,
    @Optional()
    @Inject(STEP_UP_MAX_AGE_SECONDS)
    private readonly stepUpMaxAge: number = DEFAULT_STEP_UP_MAX_AGE_SECONDS,
  ) {}

  /** Throws 401 step_up_required unless x-bos-id-token is a recent sign-in of the caller. Call it first, before any service call. */
  private stepUp(req: AuthenticatedRequest, idToken: string | undefined): Promise<void> {
    throw new Error('not implemented');
  }

  // ------------------------------------------------------------------------------------------- the record

  @Get()
  @Can('employee.directory.read')
  list(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<EmployeeListItemDto[]> {
    throw new Error('not implemented');
  }

  @Post()
  @Can('employee.write')
  create(
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<EmployeeDto> {
    throw new Error('not implemented');
  }

  @Get(':id')
  @Can('employee.directory.read')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<EmployeeDto> {
    throw new Error('not implemented');
  }

  @Patch(':id')
  @Can('employee.write')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<EmployeeDto> {
    throw new Error('not implemented');
  }

  @Patch(':id/personal')
  @Can('employee.personal.write')
  updatePersonal(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<EmployeeDto> {
    throw new Error('not implemented');
  }

  @Post(':id/activate')
  @HttpCode(200)
  @Can('employee.write')
  activate(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<EmployeeDto> {
    throw new Error('not implemented');
  }

  @Post(':id/suspend')
  @HttpCode(200)
  @Can('employee.write')
  suspend(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<EmployeeDto> {
    throw new Error('not implemented');
  }

  @Post(':id/resume')
  @HttpCode(200)
  @Can('employee.write')
  resume(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<EmployeeDto> {
    throw new Error('not implemented');
  }

  @Post(':id/exit')
  @HttpCode(200)
  @Can('employee.write')
  recordExit(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<EmployeeDto> {
    throw new Error('not implemented');
  }

  @Post(':id/rehire')
  @Can('employee.write')
  rehire(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<EmployeeDto> {
    throw new Error('not implemented');
  }

  @Post(':id/link-user')
  @HttpCode(200)
  @Can('employee.write')
  linkUser(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<EmployeeDto> {
    throw new Error('not implemented');
  }

  @Delete(':id/link-user')
  @Can('employee.write')
  unlinkUser(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: unknown,
  ): Promise<EmployeeDto> {
    throw new Error('not implemented');
  }

  // ------------------------------------------------------------------------------------------- identity numbers

  @Put(':id/identifiers/:kind')
  @Can('employee.write')
  setIdentifier(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('kind') rawKind: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Headers(ID_TOKEN_HEADER) idToken?: string,
  ): Promise<EmployeeIdentifierDto> {
    throw new Error('not implemented');
  }

  @Post(':id/identifiers/:kind/reveal')
  @HttpCode(200)
  @Can('employee.identifier.read')
  revealIdentifier(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('kind') rawKind: string,
    @Req() req: AuthenticatedRequest,
    @Headers(ID_TOKEN_HEADER) idToken?: string,
  ): Promise<RevealedValueDto> {
    throw new Error('not implemented');
  }

  // ------------------------------------------------------------------------------------------- bank accounts

  @Get(':id/bank-accounts')
  @Can('employee.bank.read')
  listBankAccounts(@Param('id', ParseUUIDPipe) id: string): Promise<EmployeeBankAccountDto[]> {
    throw new Error('not implemented');
  }

  @Post(':id/bank-accounts')
  @Can('employee.bank.write')
  createBankAccount(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Headers(ID_TOKEN_HEADER) idToken?: string,
  ): Promise<EmployeeBankAccountDto> {
    throw new Error('not implemented');
  }

  @Post(':id/bank-accounts/:accountId/retire')
  @HttpCode(200)
  @Can('employee.bank.write')
  retireBankAccount(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Headers(ID_TOKEN_HEADER) idToken?: string,
  ): Promise<EmployeeBankAccountDto> {
    throw new Error('not implemented');
  }

  @Post(':id/bank-accounts/:accountId/set-primary')
  @HttpCode(200)
  @Can('employee.bank.write')
  setPrimaryBankAccount(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Headers(ID_TOKEN_HEADER) idToken?: string,
  ): Promise<EmployeeBankAccountDto> {
    throw new Error('not implemented');
  }

  @Post(':id/bank-accounts/:accountId/reveal')
  @HttpCode(200)
  @Can('employee.bank.read')
  revealBankAccount(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Req() req: AuthenticatedRequest,
    @Headers(ID_TOKEN_HEADER) idToken?: string,
  ): Promise<RevealedValueDto> {
    throw new Error('not implemented');
  }
}
