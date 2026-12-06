import 'reflect-metadata';

import { randomBytes } from 'node:crypto';

import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { PortalVendorAcknowledgementModule } from '../portal-vendor/acknowledgement/portal-vendor-acknowledgement.module';
import { PortalVendorDeliveryNoticesModule } from '../portal-vendor/delivery-notices/portal-vendor-delivery-notices.module';
import { PoAcknowledgementModule } from '../procurement/orders/acknowledgement/po-acknowledgement.module';
import { ProcurementReportsModule } from '../procurement/reports/procurement-reports.module';
import { RfqComparisonModule } from '../procurement/sourcing/comparison/rfq-comparison.module';
import { StockMatchModule } from '../payables/bills/stock-match/stock-match.module';
import { VendorHistoryModule } from '../vendors/history/vendor-history.module';
import { CatalogueModule } from '../catalogue/catalogue.module';
import { DeliveriesModule } from './deliveries/deliveries.module';
import { InventoryModule } from './inventory.module';
import { NoopSerialRegisterAdapter } from './ports/noop-serial-register.adapter';
import { NoopStockAvailabilityAdapter } from './ports/noop-stock-availability.adapter';
import { NoopStockPostingAdapter } from './ports/noop-stock-posting.adapter';
import { NoopStockReceivingAdapter } from './ports/noop-stock-receiving.adapter';
import { SERIAL_REGISTER_PORT } from './ports/serial-register.port';
import { STOCK_AVAILABILITY_PORT } from './ports/stock-availability.port';
import { STOCK_POSTING_PORT } from './ports/stock-posting.port';
import { STOCK_RECEIVING_PORT } from './ports/stock-receiving.port';
import { ReorderModule } from './reorder/reorder.module';
import { StockModule } from './stock/stock.module';

// Production wiring of the Supply lane (P7 S00): compiles the real AppModule (as app.lost-wiring.test.ts does: no
// init(), no connection, the URLs point at a closed port) and asks it for the four ports and the Supply modules.
describe('AppModule: the Supply modules and ports are wired', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    Object.assign(process.env, {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgres://nobody:nothing@127.0.0.1:1/none',
      VALKEY_URL: 'redis://127.0.0.1:1',
      GOTENBERG_URL: 'http://127.0.0.1:1',
      FILES_ROOT: 'inventory-wiring-test-files',
      OIDC_ISSUER: 'http://127.0.0.1:1',
      OIDC_AUDIENCE: 'inventory-wiring-test',
      OIDC_CLIENT_ID: 'inventory-wiring-test-client',
      FIELD_ENC_KEYS: `k1:${randomBytes(32).toString('base64')}`,
    });
    const { AppModule } = await import('../../app.module');
    moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  }, 60_000);

  afterAll(async () => {
    await moduleRef?.close();
  });

  it('binds the four ports to their default adapters', () => {
    expect(moduleRef.get(STOCK_RECEIVING_PORT, { strict: false })).toBeInstanceOf(
      NoopStockReceivingAdapter,
    );
    expect(moduleRef.get(STOCK_POSTING_PORT, { strict: false })).toBeInstanceOf(
      NoopStockPostingAdapter,
    );
    expect(moduleRef.get(SERIAL_REGISTER_PORT, { strict: false })).toBeInstanceOf(
      NoopSerialRegisterAdapter,
    );
    expect(moduleRef.get(STOCK_AVAILABILITY_PORT, { strict: false })).toBeInstanceOf(
      NoopStockAvailabilityAdapter,
    );
  });

  it.each([
    InventoryModule,
    CatalogueModule,
    RfqComparisonModule,
    PoAcknowledgementModule,
    PortalVendorAcknowledgementModule,
    PortalVendorDeliveryNoticesModule,
    VendorHistoryModule,
    ProcurementReportsModule,
    StockMatchModule,
    StockModule,
    DeliveriesModule,
    ReorderModule,
  ])('registers every Supply module in the API: %o', (module) => {
    expect(moduleRef.get(module, { strict: false })).toBeDefined();
  });
});
