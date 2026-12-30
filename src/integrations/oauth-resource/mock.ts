/**
 * Local mock OAuth authorization server for OAuth 2.1 resource-server tests (D48): serves discovery metadata and
 * JWKS on `127.0.0.1:0` with RSA and EC P-256 signing keys.
 */
import { createHmac, generateKeyPairSync, type KeyObject, sign } from 'node:crypto';
import { createServer, type Server } from 'node:http';

export type MockSigningKey = {
  readonly kid: string;
  readonly alg: 'RS256' | 'ES256';
  readonly privateKey: KeyObject;
  readonly publicKey: KeyObject;
};

export type MockIssuer = {
  readonly issuer: string;
  readonly jwksUri: string;
  readonly rsa: MockSigningKey;
  readonly ec: MockSigningKey;
  readonly publish: (key: MockSigningKey) => void;
  readonly setFailing: (failing: boolean) => void;
  readonly jwksRequests: () => number;
  readonly discoveryRequests: () => number;
  readonly close: () => Promise<void>;
};

export const createSigningKey = (alg: 'RS256' | 'ES256', kid: string): MockSigningKey => {
  const pair =
    alg === 'RS256'
      ? generateKeyPairSync('rsa', { modulusLength: 2048 })
      : generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return { kid, alg, privateKey: pair.privateKey, publicKey: pair.publicKey };
};

const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');

/** Signs a compact JWT with the given key and optional header overrides. */
export const signJwt = (
  key: MockSigningKey,
  claims: Record<string, unknown>,
  header: Record<string, unknown> = {},
): string => {
  const signingInput = `${encode({ alg: key.alg, typ: 'JWT', kid: key.kid, ...header })}.${encode(claims)}`;
  const signature =
    key.alg === 'RS256'
      ? sign('sha256', Buffer.from(signingInput), key.privateKey)
      : sign('sha256', Buffer.from(signingInput), { key: key.privateKey, dsaEncoding: 'ieee-p1363' });
  return `${signingInput}.${signature.toString('base64url')}`;
};

/** Unsigned (`alg: none`) JWT fixture. */
export const unsignedJwt = (claims: Record<string, unknown>, kid?: string): string =>
  `${encode({ alg: 'none', typ: 'JWT', ...(kid !== undefined ? { kid } : {}) })}.${encode(claims)}.`;

/** Classic HMAC alg-confusion fixture signing with an RSA public key PEM. */
export const algConfusionJwt = (key: MockSigningKey, claims: Record<string, unknown>): string => {
  const signingInput = `${encode({ alg: 'HS256', typ: 'JWT', kid: key.kid })}.${encode(claims)}`;
  const secret = key.publicKey.export({ type: 'spki', format: 'pem' });
  const mac = createHmac('sha256', secret).update(signingInput).digest('base64url');
  return `${signingInput}.${mac}`;
};

const publicJwk = (key: MockSigningKey): Record<string, unknown> => ({
  ...key.publicKey.export({ format: 'jwk' }),
  kid: key.kid,
  alg: key.alg,
  use: 'sig',
});

const listen = (server: Server): Promise<number> =>
  new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('mock issuer has no TCP address'));
        return;
      }
      resolve(address.port);
    });
  });

/** Starts a local mock OAuth issuer on `127.0.0.1:0`. */
export const startMockIssuer = async (
  options: { readonly discovery?: 'oauth' | 'openid' } = {},
): Promise<MockIssuer> => {
  const rsa = createSigningKey('RS256', 'rsa-1');
  const ec = createSigningKey('ES256', 'ec-1');
  const keys: MockSigningKey[] = [rsa, ec];
  const discovery = options.discovery ?? 'oauth';
  let failing = false;
  let jwksCount = 0;
  let discoveryCount = 0;
  let issuer = '';

  const server = createServer((request, response) => {
    const json = (status: number, body: unknown): void => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    if (
      request.url === '/.well-known/oauth-authorization-server' ||
      request.url === '/.well-known/openid-configuration'
    ) {
      discoveryCount += 1;
      const wanted =
        discovery === 'oauth' ? '/.well-known/oauth-authorization-server' : '/.well-known/openid-configuration';
      if (failing || request.url !== wanted) {
        json(failing ? 500 : 404, { error: 'not found' });
        return;
      }
      json(200, { issuer, jwks_uri: `${issuer}/jwks.json` });
      return;
    }
    if (request.url === '/jwks.json') {
      jwksCount += 1;
      if (failing) {
        json(500, { error: 'down' });
        return;
      }
      json(200, { keys: keys.map(publicJwk) });
      return;
    }
    json(404, { error: 'not found' });
  });

  const port = await listen(server);
  issuer = `http://127.0.0.1:${port}`;

  return {
    issuer,
    jwksUri: `${issuer}/jwks.json`,
    rsa,
    ec,
    publish: (key) => {
      keys.push(key);
    },
    setFailing: (value) => {
      failing = value;
    },
    jwksRequests: () => jwksCount,
    discoveryRequests: () => discoveryCount,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
};
