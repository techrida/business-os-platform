import { useTranslations } from 'next-intl';
import Link from 'next/link';
import type { NoAccessReason } from '@/lib/no-access';
import { AuthHeading } from './auth-heading';
import { InfoIcon } from './icons';

/**
 * Shown when ZITADEL refuses to finish sign-in because the account has no role in the project.
 * Reuses the `.bos-pending*` layout from styles/bos-form.css.
 */
export function NoAccessNotice({ requestId }: { requestId?: string; reason?: NoAccessReason }) {
  const t = useTranslations('noAccess');
  const signInHref = requestId ? `/loginname?${new URLSearchParams({ requestId })}` : '/loginname';

  return (
    <div className="bos-pending">
      <span className="bos-pending__tile" aria-hidden="true">
        <InfoIcon />
      </span>
      <AuthHeading compact largeLead title={t('heading')} lead={t('description')} />
      <div className="bos-pending__actions">
        <Link className="bos-btn bos-btn--primary" href={signInHref}>
          {t('switchAccount')}
        </Link>
      </div>
    </div>
  );
}
