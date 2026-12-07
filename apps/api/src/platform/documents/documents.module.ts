// Documents module (owner: U4): upload, virus scan hand-off, signed download links (the HTTP side).
// The scan itself runs in the worker (documents.worker.module.ts), so the API never consumes jobs.
// Serves NFR Security: ClamAV is deliberately NOT part of /health/ready (the API must stay up for
// everything except uploads when the scanner is down), so nothing here registers a readiness check.
import { Module } from '@nestjs/common';

import { DocumentsController } from './documents.controller';
import { DocumentsCoreModule } from './documents.core.module';
import { FilesController } from './files.controller';

@Module({
  // P7 (H05, RESOLUTIONS-R3 R-11): the service and its providers live in DocumentsCoreModule, which the worker imports too.
  imports: [DocumentsCoreModule],
  controllers: [DocumentsController, FilesController],
  // Other modules (U8) inject DocumentsService to register their owner policy and to call allClean().
  exports: [DocumentsCoreModule],
})
export class DocumentsModule {}
