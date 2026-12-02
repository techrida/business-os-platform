import { Code } from '@connectrpc/connect';

// ZITADEL refuses the OIDC callback or SAML response with PermissionDenied when the project
// checks the user's role (Errors.User.GrantRequired) or the user's organisation
// (Errors.User.ProjectRequired). Both use the id OIDC-foSyH49RvL or SAML-foSyH49RvL.
const NO_ACCESS = /Errors\.User\.(GrantRequired|ProjectRequired)|\b(OIDC|SAML)-foSyH49RvL\b/;

export function isNoAccessError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const { code, message } = error as { code?: unknown; message?: unknown };
  return code === Code.PermissionDenied && typeof message === 'string' && NO_ACCESS.test(message);
}

/** `requestId` keeps its `oidc_` or `saml_` prefix so the sign-in link resumes the same request. */
export function noAccessUrl(requestId: string): string {
  return `/no-access?${new URLSearchParams({ requestId })}`;
}
