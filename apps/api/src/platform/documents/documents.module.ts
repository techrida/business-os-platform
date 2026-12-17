// Documents module (owner: U4): upload, virus scan hand-off, signed download links (the HTTP side).
// The scan itself runs in the worker (documents.worker.module.ts), so the API never consumes jobs.
// Serves NFR Security: ClamAV is deliberately NOT part of /health/ready (the API must stay up for
// everything except uploads when the scanner is down), so nothing here registers a readiness check.
import { Module } from '@nestjs/common';

import { AppConfig } from '../config/config';
import { SCANNER_WAKE_PORT } from './clamd.client';
import { DocumentsController } from './documents.controller';
import { DocumentsCoreModule } from './documents.core.module';
import { FilesController } from './files.controller';
import { InventoryOwnerDocumentsController } from './inventory-owner-documents.controller';
import { ScannerWarmer } from './scanner-warmer';

@Module({
  // P7 (H05, RESOLUTIONS-R3 R-11): the service and its providers live in DocumentsCoreModule, which the worker imports too.
  imports: [DocumentsCoreModule],
  controllers: [DocumentsController, FilesController, InventoryOwnerDocumentsController],
  providers: [
    // POST /v1/documents/scanner/warm (X-C11). Only the API warms the scanner, so it lives here, not in the core module.
    {
      provide: ScannerWarmer,
      inject: [AppConfig],
      useFactory: (config: AppConfig) =>
        new ScannerWarmer(
          config.DOCUMENTS_SCAN_MODE === 'off'
            ? null
            : { host: config.CLAMD_HOST, port: SCANNER_WAKE_PORT },
        ),
    },
  ],
  // Other modules (U8) inject DocumentsService to register their owner policy and to call allClean().
  exports: [DocumentsCoreModule],
})
export class DocumentsModule {}
