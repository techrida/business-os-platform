import { OIDC_GRANT_TYPES, type AppInfo, type ZitadelApi } from './zitadel-client.js';

/**
 * Gives an existing OIDC app back the grant types its BFF needs (OIDC_GRANT_TYPES). An app updated without them, by
 * an older seed or by hand, keeps only the code grant: ZITADEL then refuses every refresh and the BFF signs the person
 * out when the access token expires. Calls ZITADEL only when a grant is missing: an update that changes nothing is an
 * error there.
 */
export async function ensureGrantTypes(o: {
  api: Pick<ZitadelApi, 'setOidcAppGrantTypes'>;
  projectId: string;
  name: string;
  app: AppInfo;
  changed: (message: string) => void;
}): Promise<void> {
  if (OIDC_GRANT_TYPES.every((grant) => o.app.grantTypes.includes(grant))) return;
  await o.api.setOidcAppGrantTypes(o.projectId, o.app.id);
  o.changed(
    `restored the grant types of OIDC app "${o.name}" (code + refresh token, was ${o.app.grantTypes.join(', ') || 'none'})`,
  );
}
