// HTTP routes of Settings > Tax (tax codes) and Settings > Saved terms (payment terms), F1-Q49. Thin: parsing
// here, the rules in MasterDataService. One @Can names one permission and these routes accept either of two
// (settings.finance.write or admin.settings.write), so they carry @AnyAuthenticated and the service checks the
// grant before reading or writing anything.
import {
  DeleteSalesReferenceBodySchema,
  CreateSalesLineTitleBodySchema,
  UpdateSalesLineTitleBodySchema,
  CreateSalesLineDefaultBodySchema,
  UpdateSalesLineDefaultBodySchema,
  CancelTaxCodeChangeBodySchema,
  ChangeTaxCodeBodySchema,
  CreatePaymentTermBodySchema,
  CreateTaxCodeBodySchema,
  RetireTaxCodeBodySchema,
  TaxCodeCodeSchema,
  UpdatePaymentTermBodySchema,
  CreateUnitBodySchema,
  UpdateUnitBodySchema,
  type AdminUnit,
  CreateHsCodeBodySchema,
  UpdateHsCodeBodySchema,
  type AdminHsCode,
  type AdminPaymentTerm,
  type AdminTaxCode,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';

import { AnyAuthenticated } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { MasterDataService } from './master-data.service';

/** A code that cannot exist is a missing resource, not a malformed request. */
function taxCode(raw: string): string {
  const parsed = TaxCodeCodeSchema.safeParse(raw);
  if (!parsed.success) {
    throw new NotFoundException({ code: 'not_found', message: 'Tax code not found' });
  }
  return parsed.data;
}

@Controller('v1/admin')
export class MasterDataController {
  constructor(private readonly masterData: MasterDataService) {}

  /** 200 with every tax code and its periods, oldest first. */
  @Get('tax-codes')
  @AnyAuthenticated()
  listTaxCodes(): Promise<AdminTaxCode[]> {
    return this.masterData.listTaxCodes();
  }

  /** 201 with the new code. 400 bad body or a start before today; 409 the code exists. */
  @Post('tax-codes')
  @HttpCode(201)
  @AnyAuthenticated()
  createTaxCode(@Body() body: unknown): Promise<AdminTaxCode> {
    this.masterData.assertEditor();
    return this.masterData.createTaxCode(parseOr400(CreateTaxCodeBodySchema, body));
  }

  /** 201 with the code and its new period. 404 unknown code; 409 stale or retired; 400 a day too early. */
  @Post('tax-codes/:code/changes')
  @HttpCode(201)
  @AnyAuthenticated()
  changeTaxCode(@Param('code') code: string, @Body() body: unknown): Promise<AdminTaxCode> {
    this.masterData.assertEditor();
    return this.masterData.changeTaxCode(taxCode(code), parseOr400(ChangeTaxCodeBodySchema, body));
  }

  /** 200 with the code, its scheduled change removed. 404 unknown; 409 stale, started, retired or used. */
  @Post('tax-codes/:code/changes/cancel')
  @HttpCode(200)
  @AnyAuthenticated()
  cancelTaxCodeChange(@Param('code') code: string, @Body() body: unknown): Promise<AdminTaxCode> {
    this.masterData.assertEditor();
    return this.masterData.cancelTaxCodeChange(
      taxCode(code),
      parseOr400(CancelTaxCodeChangeBodySchema, body),
    );
  }

  /** 200 with the code, retired from the given day. 404 unknown; 409 stale or already retired. */
  @Post('tax-codes/:code/retire')
  @HttpCode(200)
  @AnyAuthenticated()
  retireTaxCode(@Param('code') code: string, @Body() body: unknown): Promise<AdminTaxCode> {
    this.masterData.assertEditor();
    return this.masterData.retireTaxCode(taxCode(code), parseOr400(RetireTaxCodeBodySchema, body));
  }

  /** 200 with every payment term, retired ones included. */
  @Get('payment-terms')
  @AnyAuthenticated()
  listPaymentTerms(): Promise<AdminPaymentTerm[]> {
    return this.masterData.listPaymentTerms();
  }

  /** 201 with the new term. 409 when its code or name is taken. */
  @Post('payment-terms')
  @HttpCode(201)
  @AnyAuthenticated()
  createPaymentTerm(@Body() body: unknown): Promise<AdminPaymentTerm> {
    this.masterData.assertEditor();
    return this.masterData.createPaymentTerm(parseOr400(CreatePaymentTermBodySchema, body));
  }

  /** 200 with the term. 404 unknown; 409 stale version or a name already used. */
  @Patch('payment-terms/:id')
  @AnyAuthenticated()
  updatePaymentTerm(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<AdminPaymentTerm> {
    this.masterData.assertEditor();
    return this.masterData.updatePaymentTerm(id, parseOr400(UpdatePaymentTermBodySchema, body));
  }

  @Get('units')
  @AnyAuthenticated()
  listUnits(): Promise<AdminUnit[]> {
    return this.masterData.listUnits();
  }

  @Post('units')
  @AnyAuthenticated()
  createUnit(@Body() body: unknown): Promise<AdminUnit> {
    this.masterData.assertEditor();
    return this.masterData.createUnit(parseOr400(CreateUnitBodySchema, body));
  }

  @Patch('units/:id')
  @AnyAuthenticated()
  updateUnit(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<AdminUnit> {
    this.masterData.assertEditor();
    return this.masterData.updateUnit(id, parseOr400(UpdateUnitBodySchema, body));
  }

  @Get('hs-codes')
  @AnyAuthenticated()
  listHsCodes(): Promise<AdminHsCode[]> {
    return this.masterData.listHsCodes();
  }

  @Post('hs-codes')
  @AnyAuthenticated()
  createHsCode(@Body() body: unknown): Promise<AdminHsCode> {
    this.masterData.assertEditor();
    return this.masterData.createHsCode(parseOr400(CreateHsCodeBodySchema, body));
  }

  @Patch('hs-codes/:id')
  @AnyAuthenticated()
  updateHsCode(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<AdminHsCode> {
    this.masterData.assertEditor();
    return this.masterData.updateHsCode(id, parseOr400(UpdateHsCodeBodySchema, body));
  }

  @Delete('units/:id')
  @HttpCode(204)
  @AnyAuthenticated()
  deleteUnit(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    this.masterData.assertEditor();
    return this.masterData.deleteReference(
      'salesUnits',
      id,
      parseOr400(DeleteSalesReferenceBodySchema, body).expectedVersion,
    );
  }

  @Delete('hs-codes/:id')
  @HttpCode(204)
  @AnyAuthenticated()
  deleteHsCode(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    this.masterData.assertEditor();
    return this.masterData.deleteReference(
      'hsCodes',
      id,
      parseOr400(DeleteSalesReferenceBodySchema, body).expectedVersion,
    );
  }

  @Post('sales-line-titles')
  @AnyAuthenticated()
  createSalesLineTitle(@Body() body: unknown) {
    this.masterData.assertEditor();
    return this.masterData.createSalesLineTitle(parseOr400(CreateSalesLineTitleBodySchema, body));
  }

  @Patch('sales-line-titles/:id')
  @AnyAuthenticated()
  updateSalesLineTitle(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    this.masterData.assertEditor();
    return this.masterData.updateSalesLineTitle(
      id,
      parseOr400(UpdateSalesLineTitleBodySchema, body),
    );
  }

  @Get('sales-line-titles')
  @AnyAuthenticated()
  listSalesLineTitles() {
    return this.masterData.listSalesLineTitles();
  }

  @Delete('sales-line-titles/:id')
  @HttpCode(204)
  @AnyAuthenticated()
  deleteSalesLineTitle(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    this.masterData.assertEditor();
    return this.masterData.deleteReference(
      'salesLineTitles',
      id,
      parseOr400(DeleteSalesReferenceBodySchema, body).expectedVersion,
    );
  }

  @Post('sales-line-defaults')
  @AnyAuthenticated()
  createSalesLineDefault(@Body() body: unknown) {
    this.masterData.assertEditor();
    return this.masterData.createSalesLineDefault(
      parseOr400(CreateSalesLineDefaultBodySchema, body),
    );
  }

  @Patch('sales-line-defaults/:id')
  @AnyAuthenticated()
  updateSalesLineDefault(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    this.masterData.assertEditor();
    return this.masterData.updateSalesLineDefault(
      id,
      parseOr400(UpdateSalesLineDefaultBodySchema, body),
    );
  }

  @Get('sales-line-defaults')
  @AnyAuthenticated()
  listSalesLineDefaults() {
    return this.masterData.listSalesLineDefaults();
  }

  @Delete('sales-line-defaults/:id')
  @HttpCode(204)
  @AnyAuthenticated()
  deleteSalesLineDefault(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    this.masterData.assertEditor();
    return this.masterData.deleteReference(
      'salesLineDefaults',
      id,
      parseOr400(DeleteSalesReferenceBodySchema, body).expectedVersion,
    );
  }

  @Get('sales-line-suggestions')
  @AnyAuthenticated()
  listSuggestions() {
    return this.masterData.listSuggestions();
  }

  @Delete('sales-line-suggestions/:id')
  @HttpCode(204)
  @AnyAuthenticated()
  clearSuggestion(@Param('id', ParseUUIDPipe) id: string) {
    return this.masterData.resolveSuggestion(id, false);
  }

  @Post('sales-line-suggestions/:id/add')
  @HttpCode(204)
  @AnyAuthenticated()
  addSuggestion(@Param('id', ParseUUIDPipe) id: string) {
    return this.masterData.resolveSuggestion(id, true);
  }
}
