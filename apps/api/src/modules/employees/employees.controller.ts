// HTTP routes of the employee record (P7 unit H02; US-501, US-106). Thin on purpose: parsing here (the contracts of
// people/employees.ts), every rule in the three services. The three creates need an Idempotency-Key. Writes to
// identity numbers and bank accounts, and their reveals, need a recent sign-in: the ID token in `x-bos-id-token` is
// checked here, before the service opens its transaction (it may call the sign-in service).
import {
  CreateEmployeeBankAccountBodySchema,
  CreateEmployeeBodySchema,
  EmployeeIdentifierKindSchema,
  EmployeeStatusMoveBodySchema,
  LinkEmployeeUserBodySchema,
  ListEmployeesQuerySchema,
  PeopleVersionBodySchema,
  RecordEmployeeExitBodySchema,
  RehireEmployeeBodySchema,
  SetEmployeeIdentifierBodySchema,
  UnlinkEmployeeUserQuerySchema,
  UpdateEmployeeBodySchema,
  UpdateEmployeePersonalBodySchema,
  type EmployeeBankAccountDto,
  type EmployeeDto,
  type EmployeeIdentifierDto,
  type EmployeeListItemDto,
  type EmployeeNextNumberDto,
  type RevealedValueDto,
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
  assertRecentIdToken,
  DEFAULT_STEP_UP_MAX_AGE_SECONDS,
  ID_TOKEN_HEADER,
  STEP_UP_MAX_AGE_SECONDS,
} from '../../platform/auth/step-up';
import { Can } from '../../platform/authz/decorators';
import { setTotalCount } from '../../platform/list';
import { parseOr400 } from '../approvals/approvals.controller';
import { requireIdempotencyKey } from '../customers/customers.types';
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
    return assertRecentIdToken(
      this.verifier,
      idToken,
      req.auth?.userId,
      Math.floor(Date.now() / 1000),
      this.stepUpMaxAge,
    );
  }

  // ------------------------------------------------------------------------------------------- the record

  @Get()
  @Can('employee.directory.read')
  async list(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<EmployeeListItemDto[]> {
    const { items, total } = await this.employees.list(parseOr400(ListEmployeesQuerySchema, query));
    setTotalCount(res, total);
    return items;
  }

  /** The next employee number the pattern would issue, read-only: the Add employee form pre-fills it. */
  @Get('next-number')
  @Can('employee.write')
  nextNumber(): Promise<EmployeeNextNumberDto> {
    return this.employees.nextNumber();
  }

  @Post()
  @Can('employee.write')
  create(
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<EmployeeDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.employees.create(parseOr400(CreateEmployeeBodySchema, body), key);
  }

  @Get(':id')
  @Can('employee.directory.read')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<EmployeeDto> {
    return this.employees.get(id);
  }

  @Patch(':id')
  @Can('employee.write')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<EmployeeDto> {
    return this.employees.update(id, parseOr400(UpdateEmployeeBodySchema, body));
  }

  @Patch(':id/personal')
  @Can('employee.personal.write')
  updatePersonal(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<EmployeeDto> {
    return this.employees.updatePersonal(id, parseOr400(UpdateEmployeePersonalBodySchema, body));
  }

  @Post(':id/activate')
  @HttpCode(200)
  @Can('employee.write')
  activate(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<EmployeeDto> {
    return this.employees.activate(id, parseOr400(EmployeeStatusMoveBodySchema, body));
  }

  @Post(':id/suspend')
  @HttpCode(200)
  @Can('employee.write')
  suspend(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<EmployeeDto> {
    return this.employees.suspend(id, parseOr400(EmployeeStatusMoveBodySchema, body));
  }

  @Post(':id/resume')
  @HttpCode(200)
  @Can('employee.write')
  resume(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<EmployeeDto> {
    return this.employees.resume(id, parseOr400(EmployeeStatusMoveBodySchema, body));
  }

  @Post(':id/exit')
  @HttpCode(200)
  @Can('employee.write')
  recordExit(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<EmployeeDto> {
    return this.employees.recordExit(id, parseOr400(RecordEmployeeExitBodySchema, body));
  }

  @Post(':id/rehire')
  @Can('employee.write')
  rehire(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<EmployeeDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.employees.rehire(id, parseOr400(RehireEmployeeBodySchema, body), key);
  }

  @Post(':id/link-user')
  @HttpCode(200)
  @Can('employee.write')
  linkUser(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<EmployeeDto> {
    return this.employees.linkUser(id, parseOr400(LinkEmployeeUserBodySchema, body));
  }

  @Delete(':id/link-user')
  @Can('employee.write')
  unlinkUser(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: unknown,
  ): Promise<EmployeeDto> {
    const { expectedVersion } = parseOr400(UnlinkEmployeeUserQuerySchema, query);
    return this.employees.unlinkUser(id, expectedVersion);
  }

  // ------------------------------------------------------------------------------------------- identity numbers

  @Put(':id/identifiers/:kind')
  @Can('employee.write')
  async setIdentifier(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('kind') rawKind: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Headers(ID_TOKEN_HEADER) idToken?: string,
  ): Promise<EmployeeIdentifierDto> {
    await this.stepUp(req, idToken);
    const kind = parseOr400(EmployeeIdentifierKindSchema, rawKind);
    return this.identifiers.set(id, kind, parseOr400(SetEmployeeIdentifierBodySchema, body));
  }

  @Post(':id/identifiers/:kind/reveal')
  @HttpCode(200)
  @Can('employee.identifier.read')
  async revealIdentifier(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('kind') rawKind: string,
    @Req() req: AuthenticatedRequest,
    @Headers(ID_TOKEN_HEADER) idToken?: string,
  ): Promise<RevealedValueDto> {
    await this.stepUp(req, idToken);
    return this.identifiers.reveal(id, parseOr400(EmployeeIdentifierKindSchema, rawKind));
  }

  // ------------------------------------------------------------------------------------------- bank accounts

  @Get(':id/bank-accounts')
  @Can('employee.bank.read')
  listBankAccounts(@Param('id', ParseUUIDPipe) id: string): Promise<EmployeeBankAccountDto[]> {
    return this.bank.list(id);
  }

  @Post(':id/bank-accounts')
  @Can('employee.bank.write')
  async createBankAccount(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Headers(ID_TOKEN_HEADER) idToken?: string,
  ): Promise<EmployeeBankAccountDto> {
    await this.stepUp(req, idToken);
    const key = requireIdempotencyKey(idempotencyKey);
    return this.bank.create(id, parseOr400(CreateEmployeeBankAccountBodySchema, body), key);
  }

  @Post(':id/bank-accounts/:accountId/retire')
  @HttpCode(200)
  @Can('employee.bank.write')
  async retireBankAccount(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Headers(ID_TOKEN_HEADER) idToken?: string,
  ): Promise<EmployeeBankAccountDto> {
    await this.stepUp(req, idToken);
    const { expectedVersion } = parseOr400(PeopleVersionBodySchema, body);
    return this.bank.retire(id, accountId, expectedVersion);
  }

  @Post(':id/bank-accounts/:accountId/set-primary')
  @HttpCode(200)
  @Can('employee.bank.write')
  async setPrimaryBankAccount(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Headers(ID_TOKEN_HEADER) idToken?: string,
  ): Promise<EmployeeBankAccountDto> {
    await this.stepUp(req, idToken);
    const { expectedVersion } = parseOr400(PeopleVersionBodySchema, body);
    return this.bank.setPrimary(id, accountId, expectedVersion);
  }

  @Post(':id/bank-accounts/:accountId/reveal')
  @HttpCode(200)
  @Can('employee.bank.read')
  async revealBankAccount(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Req() req: AuthenticatedRequest,
    @Headers(ID_TOKEN_HEADER) idToken?: string,
  ): Promise<RevealedValueDto> {
    await this.stepUp(req, idToken);
    return this.bank.reveal(id, accountId);
  }
}
