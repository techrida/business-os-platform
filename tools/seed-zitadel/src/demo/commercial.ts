// Demo rows of the Commercial lane (P7): Commercial's four outbound switches on. Commercial units add the demo rows
// of their own tables here. Never imported by the production bootstrap.
import { turnOnDemoSwitches, type DemoSeedContext } from './context.js';

export async function seedDemoCommercial(ctx: DemoSeedContext): Promise<void> {
  await turnOnDemoSwitches(ctx, [
    'outbound.payment_reminders',
    'outbound.payment_notices',
    'outbound.customer_statement',
    'outbound.contract_signing',
  ]);
}
