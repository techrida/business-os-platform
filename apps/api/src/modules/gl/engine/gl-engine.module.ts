// The posting engine (P7 unit F06): registries other units plug into, the journal builder, the poster, the preview
// and the nudge. No controllers, so the worker may import it (R-10).
import { BullModule } from '@nestjs/bullmq';
import { Module, type OnModuleInit } from '@nestjs/common';

import { NotifyModule } from '../../../platform/notify/notify.module';
import { SettingsModule } from '../../../platform/settings/settings.module';
import { ExampleConfigRegistry } from './example-config.registry';
import { glAccountsExampleSource, postingRuleSetsExampleSource } from './example-config.sources';
import { GL_POST_QUEUE } from './gl-post.constants';
import { GlPostNudge } from './gl-post.nudge';
import { GlPosterService } from './gl-poster.service';
import { JournalBuilder } from './journal-builder';
import { PostingGateRegistry } from './posting-gate.registry';
import { PostingLoaderRegistry } from './posting-loader.registry';
import { PostingPreviewService } from './posting-preview.service';
import { TieOutRegistry } from './tie-out.registry';

@Module({
  imports: [SettingsModule, NotifyModule, BullModule.registerQueue({ name: GL_POST_QUEUE })],
  providers: [
    JournalBuilder,
    PostingLoaderRegistry,
    PostingGateRegistry,
    ExampleConfigRegistry,
    TieOutRegistry,
    PostingPreviewService,
    GlPosterService,
    GlPostNudge,
  ],
  exports: [
    PostingLoaderRegistry,
    PostingGateRegistry,
    ExampleConfigRegistry,
    TieOutRegistry,
    PostingPreviewService,
    GlPosterService,
    GlPostNudge,
  ],
})
export class GlEngineModule implements OnModuleInit {
  constructor(private readonly examples: ExampleConfigRegistry) {}

  onModuleInit(): void {
    this.examples.register(glAccountsExampleSource);
    this.examples.register(postingRuleSetsExampleSource);
  }
}
