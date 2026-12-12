import { LinkButton } from '@/components/ui/button';
export function ExportCsvButton({ href }: { href: string }) {
  return (
    <LinkButton href={href} native download variant="secondary" size="small">
      Export CSV
    </LinkButton>
  );
}
