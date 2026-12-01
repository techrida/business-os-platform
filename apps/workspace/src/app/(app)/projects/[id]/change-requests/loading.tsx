import { PageHeader } from '@/components/ui/page';

export default function Loading() {
  return (
    <>
      <PageHeader headingLevel={2} title="Change requests" />
      <p role="status">Loading change requests…</p>
    </>
  );
}
