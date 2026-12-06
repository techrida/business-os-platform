// Demo rows of the Supply lane (P7): Supply's two outbound switches on. Supply units add the demo rows of their own
// tables here. Never imported by the production bootstrap.
import { turnOnDemoSwitches, type DemoSeedContext } from './context.js';

export async function seedDemoSupply(ctx: DemoSeedContext): Promise<void> {
  await turnOnDemoSwitches(ctx, ['outbound.vendor_emails', 'outbound.vendor_payment_status']);
}
