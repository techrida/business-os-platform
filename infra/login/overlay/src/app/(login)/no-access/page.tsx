import { NoAccessNotice } from '@/components/auth/no-access-notice';
import { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('noAccess');
  return { title: t('title') };
}

export default async function Page(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { requestId } = await props.searchParams;

  return <NoAccessNotice requestId={typeof requestId === 'string' ? requestId : undefined} />;
}
