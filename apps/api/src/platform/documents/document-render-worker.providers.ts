// Controller-free NestJS providers shared by every PDF render worker module (R-10).
// Builds a module-local DocumentsService wired for the generated-file path only (disk storage, scan queue producer,
// real audit, links that refuse to issue/redeem, authz that fails closed) plus the Gotenberg PDF renderer.
import { ForbiddenException, type Provider } from '@nestjs/common';

import { AuditService } from '../audit/audit.service';
import { CoreConfig } from '../config/config';
import { RENDER_GATE, gatedPdfRenderer, type RenderGate } from '../render/render-gate';
import { GotenbergClient } from '../../modules/quotations/render/gotenberg.client';
import { AUDIT_PORT, AUTHZ_PORT, DOCS_SCAN_MODE } from './documents.ports';
import { DocumentsService } from './documents.service';
import { SignedLinks } from './signed-link';
import { DiskStorageAdapter, STORAGE_ADAPTER } from './storage.adapter';

export interface DocumentRenderWorkerProvidersOptions {
  /** DI token for the Gotenberg PDF renderer in this worker module. */
  pdfToken: symbol;
  /** Wrap GotenbergClient in the shared RENDER_GATE from DocumentRenderModule (default: true). */
  gated?: boolean;
}

export function documentRenderWorkerProviders(
  options: DocumentRenderWorkerProvidersOptions,
): Provider[] {
  const gated = options.gated ?? true;
  const createGotenberg = (config: CoreConfig): GotenbergClient => {
    // Required in the worker's production config and defaulted elsewhere, so this is a guard, not a path.
    if (config.GOTENBERG_URL === undefined) throw new Error('GOTENBERG_URL is not set');
    return new GotenbergClient(config.GOTENBERG_URL, {
      timeoutMs: config.GOTENBERG_TIMEOUT_MS,
      maxBytes: config.GOTENBERG_MAX_BYTES,
    });
  };

  const pdfProvider: Provider = gated
    ? {
        provide: options.pdfToken,
        inject: [CoreConfig, RENDER_GATE],
        useFactory: (config: CoreConfig, gate: RenderGate) =>
          gatedPdfRenderer(createGotenberg(config), gate),
      }
    : {
        provide: options.pdfToken,
        inject: [CoreConfig],
        useFactory: (config: CoreConfig) => createGotenberg(config),
      };

  return [
    {
      provide: STORAGE_ADAPTER,
      inject: [CoreConfig],
      useFactory: (config: CoreConfig) => new DiskStorageAdapter(config.FILES_ROOT),
    },
    {
      provide: SignedLinks,
      useFactory: () =>
        new SignedLinks(undefined, {
          claim: () => Promise.reject(new Error('download links are not available in the worker')),
        }),
    },
    {
      provide: AUTHZ_PORT,
      useValue: {
        assert: (): never => {
          throw new ForbiddenException({ code: 'forbidden', reason: 'no_permission' });
        },
      },
    },
    { provide: AUDIT_PORT, useExisting: AuditService },
    {
      provide: DOCS_SCAN_MODE,
      inject: [CoreConfig],
      useFactory: (config: CoreConfig) => config.DOCUMENTS_SCAN_MODE,
    },
    DocumentsService,
    pdfProvider,
  ];
}
