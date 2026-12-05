import { redirectToSectionStart } from '../_components/section-index';

export default async function InventorySectionPage(): Promise<void> {
  await redirectToSectionStart('inventory');
}
