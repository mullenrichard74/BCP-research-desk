import { env } from 'cloudflare:workers';
import { verifyCloudflareAccessAssertion } from './cloudflare-access';

export function getVerifiedAccessSubject(
  request: Request,
  options: { diagnosticLogging?: boolean } = {},
): Promise<string | null> {
  if (import.meta.env.DEV) {
    const localSubject = request.headers.get('x-bcp-local-authenticated-user-id')?.trim();
    if (localSubject) return Promise.resolve(localSubject);
  }
  return verifyCloudflareAccessAssertion(request, {
    teamDomain: env.CF_ACCESS_TEAM_DOMAIN,
    audience: env.CF_ACCESS_AUD,
    allowLocalHttp: import.meta.env.DEV,
    localJwksJson: import.meta.env.DEV ? env.CF_ACCESS_TEST_JWKS : undefined,
    onVerificationFailure: import.meta.env.DEV || options.diagnosticLogging
      ? (stage, reason) => console.warn('[Cloudflare Access] JWT verification failed', { stage, reason })
      : undefined,
  });
}