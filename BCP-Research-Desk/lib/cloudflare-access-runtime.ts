import { env } from 'cloudflare:workers';
import { verifyCloudflareAccessAssertion } from './cloudflare-access';

export function getVerifiedAccessSubject(request: Request): Promise<string | null> {
  if (import.meta.env.DEV) {
    const localSubject = request.headers.get('x-bcp-local-authenticated-user-id')?.trim();
    if (localSubject) return Promise.resolve(localSubject);
  }
  return verifyCloudflareAccessAssertion(request, {
    teamDomain: env.CF_ACCESS_TEAM_DOMAIN,
    audience: env.CF_ACCESS_AUD,
    allowLocalHttp: import.meta.env.DEV,
    localJwksJson: import.meta.env.DEV ? env.CF_ACCESS_TEST_JWKS : undefined,
    debug: import.meta.env.DEV
      ? (message) => console.warn('[Cloudflare Access] JWT rejected:', message)
      : undefined,
  }).then((subject) => {
    if (!subject && import.meta.env.DEV) {
      console.warn('[Cloudflare Access] verification failed', {
        assertionPresent: request.headers.has('Cf-Access-Jwt-Assertion'),
        teamDomainConfigured: Boolean(env.CF_ACCESS_TEAM_DOMAIN),
        audienceConfigured: Boolean(env.CF_ACCESS_AUD),
        localHttpAllowed: import.meta.env.DEV,
      });
    }
    return subject;
  });
}