// Posting rules module (P7 unit F06): the rule set routes, the posting preview and the gl_rule_set approval subject.
// The subject runs only from ApprovalsService.act (an API route), so the worker never needs it.
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { ApprovalsModule } from '../../approvals/approvals.module';
import { ApprovalsService } from '../../approvals/requests.service';
import { GlEngineModule } from '../engine/gl-engine.module';
import { GlRuleSetSubject } from './gl-rule-set.subject';
import { GlRulesCaller } from './gl-rules.caller';
import { GlRulesController } from './gl-rules.controller';
import { GlRulesService } from './gl-rules.service';
import { GlPostingEventsController } from './gl-posting-events.controller';
import { PostingEventPickerService } from './posting-event-picker.service';

@Module({
  imports: [AuditModule, ApprovalsModule, GlEngineModule],
  controllers: [GlRulesController, GlPostingEventsController],
  providers: [GlRulesCaller, GlRulesService, PostingEventPickerService],
})
export class GlRulesModule implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly rules: GlRulesService,
  ) {}

  /** The registry throws on a duplicate, so this runs once, when the module starts. */
  onModuleInit(): void {
    this.approvals.registerSubject(new GlRuleSetSubject(this.rules));
  }
}
