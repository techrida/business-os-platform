import type {
  ContractType,
  CreateDocumentTemplateBody,
  DocumentTemplateDto,
  DocumentTemplateType,
  ListDocumentTemplatesQuery,
  MergeFieldList,
  PreviewDocumentTemplateBody,
  TemplateSnapshot,
} from '@bos/contracts';
import { Inject, Injectable, Optional } from '@nestjs/common';

import { AuditService } from '../../platform/audit/audit.service';
import { AuthzService } from '../../platform/authz/authz.service';
import { DB, type Db } from '../../platform/db/db.module';
import type { DbTransaction, TxScope } from '../../platform/db/tx';
import { SettingsService } from '../../platform/settings/settings.service';
import { TEMPLATE_CLOCK, TEMPLATE_PREVIEW_PDF, type TemplatePdf } from './template-preview';

@Injectable()
export class DocumentTemplatesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    @Inject(TEMPLATE_PREVIEW_PDF) private readonly pdf: TemplatePdf | null,
    @Optional() @Inject(TEMPLATE_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  async defaultTemplate(
    tx: DbTransaction,
    scope: TxScope,
    documentType: DocumentTemplateType,
    contractType: ContractType | null,
  ): Promise<DocumentTemplateDto | null> {
    void [tx, scope, documentType, contractType];
    throw new Error('not implemented');
  }

  async snapshotOf(tx: DbTransaction, scope: TxScope, templateId: string): Promise<TemplateSnapshot> {
    void [tx, scope, templateId];
    throw new Error('not implemented');
  }

  async list(query: ListDocumentTemplatesQuery): Promise<DocumentTemplateDto[]> {
    void query;
    throw new Error('not implemented');
  }

  async get(id: string): Promise<DocumentTemplateDto> {
    void id;
    throw new Error('not implemented');
  }

  async create(body: CreateDocumentTemplateBody): Promise<DocumentTemplateDto> {
    void body;
    throw new Error('not implemented');
  }

  async update(id: string, rawBody: unknown): Promise<DocumentTemplateDto> {
    void [id, rawBody];
    throw new Error('not implemented');
  }

  async publish(id: string, rawBody: unknown): Promise<DocumentTemplateDto> {
    void [id, rawBody];
    throw new Error('not implemented');
  }

  async setDefault(id: string, rawBody: unknown): Promise<DocumentTemplateDto> {
    void [id, rawBody];
    throw new Error('not implemented');
  }

  async retire(id: string, rawBody: unknown): Promise<DocumentTemplateDto> {
    void [id, rawBody];
    throw new Error('not implemented');
  }

  async discard(id: string, rawBody: unknown): Promise<void> {
    void [id, rawBody];
    throw new Error('not implemented');
  }

  fields(documentType: DocumentTemplateType): MergeFieldList {
    void documentType;
    throw new Error('not implemented');
  }

  async preview(body: PreviewDocumentTemplateBody): Promise<Buffer> {
    void [body, this.db, this.authz, this.audit, this.settings, this.pdf, this.clock];
    throw new Error('not implemented');
  }
}
