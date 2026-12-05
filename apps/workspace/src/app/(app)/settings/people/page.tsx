import { redirectToSectionStart } from '../_components/section-index';

export default async function PeopleSectionPage(): Promise<void> {
  await redirectToSectionStart('people');
}
