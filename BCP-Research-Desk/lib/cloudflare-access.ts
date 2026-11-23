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
  debug?: (message: string) => void;
};

type AccessJwk = JsonWebKey & { kid?: string; alg?: string; use?: string };
type CachedKeys = { expiresAt: number; keys: AccessJwk[] };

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
): Promise<AccessJwk[] | undefined> {
  const cached = jwksCache.get(issuer);
  if (!forceRefresh && cached && cached.expiresAt > now) return cached.keys;

  try {
    const response = await fetcher(`${issuer}/cdn-cgi/access/certs`, {
      headers: { Accept: 'application/json' },
      redirect: 'error',
    });
    if (!response.ok) return undefined;
    const body: unknown = await response.json();
    if (!body || typeof body !== 'object' || !Array.isArray((body as { keys?: unknown }).keys)) {
      return undefined;
    }
    const keys = (body as { keys: unknown[] }).keys.filter(
      (key): key is AccessJwk => !!key && typeof key === 'object' && !Array.isArray(key),
    );
    jwksCache.set(issuer, { expiresAt: now + JWKS_CACHE_TTL, keys });
    return keys;
  } catch {
    return undefined;
  }
}

export async function verifyCloudflareAccessAssertion(
  request: Request,
  config: AccessConfig,
): Promise<string | null> {
  const assertion = request.headers.get('Cf-Access-Jwt-Assertion');
  const audience = config.audience?.trim();
  const issuer = config.teamDomain ? accessIssuer(config.teamDomain, config.allowLocalHttp === true) : undefined;
  if (!assertion || assertion.length > MAX_ASSERTION_LENGTH || !audience || !issuer) return null;

  const parts = assertion.split('.');
  if (parts.length !== 3) return null;

  try {
    const header = decodeJsonSegment<{ alg?: unknown; kid?: unknown }>(parts[0]);
    const claims = decodeJsonSegment<AccessClaims>(parts[1]);
    if (header.alg !== 'RS256' || typeof header.kid !== 'string') {
      config.debug?.('JWT algorithm or key identifier is invalid');
      return null;
    }
    if (!Number.isFinite(claims.exp) || (claims.exp as number) <= (config.now ?? Date.now()) / 1000) return null;
    if (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || (claims.nbf as number) > (config.now ?? Date.now()) / 1000)) return null;
    const audiences = typeof claims.aud === 'string'
      ? [claims.aud]
      : Array.isArray(claims.aud) ? claims.aud : [];
    if (claims.iss !== issuer || typeof claims.sub !== 'string' || !claims.sub.trim() || !audiences.includes(audience)) {
      config.debug?.(`JWT claim checks failed (issuer=${claims.iss === issuer}, subject=${typeof claims.sub === 'string' && Boolean(claims.sub.trim())}, audience=${audiences.includes(audience)})`);
      return null;
    }

    const now = config.now ?? Date.now();
    const localKeys = config.allowLocalHttp && config.localJwksJson
      ? parseLocalJwks(config.localJwksJson)
      : undefined;
    const fetcher = config.fetcher ?? fetch;
    let keys = localKeys ?? await getJwks(issuer, fetcher, now);
    let key = keys?.find((candidate) => candidate.kid === header.kid);
    if (!key && !localKeys) {
      keys = await getJwks(issuer, fetcher, now, true);
      key = keys?.find((candidate) => candidate.kid === header.kid);
    }
    if (!key || key.kty !== 'RSA' || (key.use && key.use !== 'sig') || (key.alg && key.alg !== 'RS256')) return null;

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
    return valid ? claims.sub : null;
  } catch {
    return null;
  }
}