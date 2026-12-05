type AccessClaims = {
  iss?: unknown;
  aud?: unknown;
  sub?: unknown;
  exp?: unknown;
  nbf?: unknown;
};

type AccessConfig = {
  teamDomain?: string;
  audience?: string;
  allowLocalHttp?: boolean;
  localJwksJson?: string;
  fetcher?: typeof fetch;
  now?: number;
  onVerificationFailure?: (
    stage: AccessVerificationStage,
    reason: AccessVerificationFailure,
  ) => void;
};

type AccessVerificationStage = 'assertion' | 'configuration' | 'claims' | 'jwks' | 'signature';
type AccessVerificationFailure =
  | 'missing-assertion'
  | 'invalid-assertion-length'
  | 'invalid-access-configuration'
  | 'invalid-assertion-format'
  | 'invalid-assertion-header'
  | 'invalid-time-claims'
  | 'issuer-mismatch'
  | 'missing-subject'
  | 'audience-mismatch'
  | 'jwks-network-failure'
  | 'jwks-redirect-rejected'
  | 'jwks-http-failure'
  | 'jwks-invalid-json'
  | 'jwks-invalid-structure'
  | 'signing-key-not-found'
  | 'invalid-signing-key'
  | 'signature-verification-failure';

type AccessJwk = JsonWebKey & { kid?: string; alg?: string; use?: string };
type CachedKeys = { expiresAt: number; keys: AccessJwk[] };
type JwksFailure = Extract<
  AccessVerificationFailure,
  | 'jwks-network-failure'
  | 'jwks-redirect-rejected'
  | 'jwks-http-failure'
  | 'jwks-invalid-json'
  | 'jwks-invalid-structure'
>;
type JwksResult = { keys: AccessJwk[] } | { failure: JwksFailure };

const jwksCache = new Map<string, CachedKeys>();
const JWKS_CACHE_TTL = 5 * 60 * 1000;
const MAX_ASSERTION_LENGTH = 16_384;

function accessIssuer(teamDomain: string, allowLocalHttp: boolean): string | undefined {
  try {
    const rawDomain = teamDomain.trim();
    const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(rawDomain)
      ? rawDomain
      : `https://${rawDomain}`);
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return undefined;
    const localHost = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
    if (url.protocol === 'https:' && url.hostname.endsWith('.cloudflareaccess.com')) {
      return url.origin;
    }
    if (allowLocalHttp && localHost && url.protocol === 'http:' && url.port) {
      return url.origin;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function decodeBase64Url(value: string): Uint8Array {
  const base64 = value.replaceAll('-', '+').replaceAll('_', '/');
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function decodeJsonSegment<T>(value: string): T {
  return JSON.parse(new TextDecoder().decode(decodeBase64Url(value))) as T;
}

function parseLocalJwks(value: string): AccessJwk[] | undefined {
  try {
    const body: unknown = JSON.parse(value);
    if (!body || typeof body !== 'object' || !Array.isArray((body as { keys?: unknown }).keys)) {
      return undefined;
    }
    return (body as { keys: unknown[] }).keys.filter(
      (key): key is AccessJwk => !!key && typeof key === 'object' && !Array.isArray(key),
    );
  } catch {
    return undefined;
  }
}

async function getJwks(
  issuer: string,
  fetcher: typeof fetch,
  now: number,
  forceRefresh = false,
): Promise<JwksResult> {
  const cached = jwksCache.get(issuer);
  if (!forceRefresh && cached && cached.expiresAt > now) return { keys: cached.keys };

  let response: Response;
  try {
    response = await fetcher(`${issuer}/cdn-cgi/access/certs`, {
      headers: { Accept: 'application/json' },
      redirect: 'manual',
    });
  } catch {
    return { failure: 'jwks-network-failure' };
  }

  if (response.type === 'opaqueredirect' ||
      (response.status >= 300 && response.status < 400 && response.headers.has('Location'))) {
    return { failure: 'jwks-redirect-rejected' };
  }
  if (!response.ok) return { failure: 'jwks-http-failure' };

  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    return {
      failure: error instanceof SyntaxError ? 'jwks-invalid-json' : 'jwks-network-failure',
    };
  }
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      !Array.isArray((body as { keys?: unknown }).keys)) {
    return { failure: 'jwks-invalid-structure' };
  }
  const rawKeys = (body as { keys: unknown[] }).keys;
  if (rawKeys.some((key) => !key || typeof key !== 'object' || Array.isArray(key))) {
    return { failure: 'jwks-invalid-structure' };
  }
  const keys = rawKeys as AccessJwk[];
  jwksCache.set(issuer, { expiresAt: now + JWKS_CACHE_TTL, keys });
  return { keys };
}

export async function verifyCloudflareAccessAssertion(
  request: Request,
  config: AccessConfig,
): Promise<string | null> {
  const assertion = request.headers.get('Cf-Access-Jwt-Assertion');
  const audience = config.audience?.trim();
  const issuer = config.teamDomain ? accessIssuer(config.teamDomain, config.allowLocalHttp === true) : undefined;
  const reportFailure = (stage: AccessVerificationStage, reason: AccessVerificationFailure) => {
    config.onVerificationFailure?.(stage, reason);
  };
  if (!assertion) {
    reportFailure('assertion', 'missing-assertion');
    return null;
  }
  if (assertion.length > MAX_ASSERTION_LENGTH) {
    reportFailure('assertion', 'invalid-assertion-length');
    return null;
  }
  if (!audience || !issuer) {
    reportFailure('configuration', 'invalid-access-configuration');
    return null;
  }

  const parts = assertion.split('.');
  if (parts.length !== 3) {
    reportFailure('assertion', 'invalid-assertion-format');
    return null;
  }

  let header: { alg?: unknown; kid?: unknown };
  let claims: AccessClaims;
  try {
    header = decodeJsonSegment<{ alg?: unknown; kid?: unknown }>(parts[0]);
    claims = decodeJsonSegment<AccessClaims>(parts[1]);
  } catch {
    reportFailure('assertion', 'invalid-assertion-format');
    return null;
  }

  try {
    if (header.alg !== 'RS256' || typeof header.kid !== 'string') {
      reportFailure('assertion', 'invalid-assertion-header');
      return null;
    }
    if (!Number.isFinite(claims.exp) || (claims.exp as number) <= (config.now ?? Date.now()) / 1000) {
      reportFailure('claims', 'invalid-time-claims');
      return null;
    }
    if (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || (claims.nbf as number) > (config.now ?? Date.now()) / 1000)) {
      reportFailure('claims', 'invalid-time-claims');
      return null;
    }
    if (claims.iss !== issuer) {
      reportFailure('claims', 'issuer-mismatch');
      return null;
    }
    if (typeof claims.sub !== 'string' || !claims.sub.trim()) {
      reportFailure('claims', 'missing-subject');
      return null;
    }
    const audiences = typeof claims.aud === 'string'
      ? [claims.aud]
      : Array.isArray(claims.aud) ? claims.aud : [];
    if (!audiences.includes(audience)) {
      reportFailure('claims', 'audience-mismatch');
      return null;
    }

    const now = config.now ?? Date.now();
    const localKeys = config.allowLocalHttp && config.localJwksJson
      ? parseLocalJwks(config.localJwksJson)
      : undefined;
    const fetcher = config.fetcher ?? fetch;
    let key: AccessJwk | undefined;
    if (localKeys) {
      key = localKeys.find((candidate) => candidate.kid === header.kid);
    } else {
      let result = await getJwks(issuer, fetcher, now);
      key = 'keys' in result ? result.keys.find((candidate) => candidate.kid === header.kid) : undefined;
      if (!key) {
        result = await getJwks(issuer, fetcher, now, true);
        key = 'keys' in result ? result.keys.find((candidate) => candidate.kid === header.kid) : undefined;
      }
      if ('failure' in result) {
        reportFailure('jwks', result.failure);
        return null;
      }
    }
    if (!key) {
      reportFailure('jwks', 'signing-key-not-found');
      return null;
    }
    if (key.kty !== 'RSA' || (key.use && key.use !== 'sig') || (key.alg && key.alg !== 'RS256')) {
      reportFailure('jwks', 'invalid-signing-key');
      return null;
    }

    const publicKey = await crypto.subtle.importKey(
      'jwk',
      key,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    const signedContent = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    const signature = decodeBase64Url(parts[2]);
    const signatureBuffer = new ArrayBuffer(signature.byteLength);
    new Uint8Array(signatureBuffer).set(signature);
    const valid = await crypto.subtle.verify(
      { name: 'RSASSA-PKCS1-v1_5' },
      publicKey,
      signatureBuffer,
      signedContent,
    );
    if (!valid) {
      reportFailure('signature', 'signature-verification-failure');
      return null;
    }
    return claims.sub;
  } catch {
    reportFailure('signature', 'signature-verification-failure');
    return null;
  }
}