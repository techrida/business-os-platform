// Finance module of modules/assets (P7). Filled by F23.
import { Inject, Module, type OnModuleInit } from '@nestjs/common';
import { AuditModule } from '../../platform/audit/audit.module';
import { DB, type Db } from '../../platform/db/db.module';
import { DocumentsModule } from '../../platform/documents/documents.module';
import { DocumentsService } from '../../platform/documents/documents.service';
import { SettingsModule } from '../../platform/settings/settings.module';
import { LedgerModule } from '../ledger/ledger.module';
import { GlLinkOwnerRegistry } from '../ledger/gl-link-owner.registry';
import { GlEngineModule } from '../gl/engine/gl-engine.module';
import { ExampleConfigRegistry } from '../gl/engine/example-config.registry';
import { AssetClassesController } from './asset-classes.controller';
import { AssetClassesService } from './asset-classes.service';
import { assetClassesExampleSource } from './asset-classes-example.source';
import { assetClassLinkOwner } from './asset-class-link-owner';
import { AssetsCaller } from './assets.caller';
import { AssetsController } from './assets.controller';
import { AssetsService } from './assets.service';
import {
  drizzleFixedAssetHeadLoader,
  FixedAssetDocumentOwnerPolicy,
} from './fixed-asset-owner.policy';
@Module({
  imports: [AuditModule, DocumentsModule, SettingsModule, LedgerModule, GlEngineModule],
  controllers: [AssetClassesController, AssetsController],
  providers: [AssetsCaller, AssetClassesService, AssetsService],
})
export class AssetsModule implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly documents: DocumentsService,
    private readonly linkOwners: GlLinkOwnerRegistry,
    private readonly examples: ExampleConfigRegistry,
  ) {}
  onModuleInit(): void {
    this.documents.registerOwner(
      new FixedAssetDocumentOwnerPolicy(drizzleFixedAssetHeadLoader(this.db)),
    );
    this.linkOwners.register(assetClassLinkOwner);
    this.examples.register(assetClassesExampleSource);
  }
}
