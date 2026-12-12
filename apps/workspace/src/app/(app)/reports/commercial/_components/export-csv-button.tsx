import { LinkButton } from '@/components/ui/button';

/** Downloads a report section as CSV. A plain anchor, so the browser saves the handler's body. */
export function ExportCsvButton({ href }: { href: string }) {
  return (
    <LinkButton href={href} native download variant="secondary" size="small">
      Export CSV
    </LinkButton>
  );
}
