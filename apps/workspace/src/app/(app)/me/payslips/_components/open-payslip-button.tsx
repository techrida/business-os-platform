import { Button, LinkButton } from '@/components/ui/button';

export function OpenPayslipButton({ id, ready }: { id: string; ready: boolean }) {
  if (ready) {
    return (
      <LinkButton
        native
        variant="secondary"
        href={`/api/me/payslips/${encodeURIComponent(id)}/document`}
      >
        Open payslip
      </LinkButton>
    );
  }
  return (
    <div style={{ display: 'grid', gap: 4, justifyItems: 'start' }}>
      <Button variant="secondary" disabled>
        Preparing PDF
      </Button>
      <p style={{ margin: 0 }}>Ready in a minute. Reload the page.</p>
    </div>
  );
}
