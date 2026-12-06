import { redirectToSectionStart } from '../_components/section-index';

export default async function IntegrationsSectionPage(): Promise<void> {
  await redirectToSectionStart('integrations');
}
