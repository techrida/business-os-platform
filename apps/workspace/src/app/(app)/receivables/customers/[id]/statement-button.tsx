import { defaultStatementPeriod } from '@bos/contracts';

import { DownloadButton } from '@/components/ui/download-button';

/** Download this customer's statement for the last 90 days, from the customer's receivables page (P7 C26). */
export function StatementButton({
  customerId,
  today,
}: {
  customerId: string;
  today: string;
}): React.JSX.Element {
  const { from, to } = defaultStatementPeriod(today);
  return (
    <DownloadButton
      url={
        '/receivables/statements/download?' +
        new URLSearchParams({ customer: customerId, from, to }).toString()
      }
      name={`statement-${from}-${to}.pdf`}
      expectType="application/pdf"
      variant="secondary"
    >
      Download statement
    </DownloadButton>
  );
}
