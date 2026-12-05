import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { describe, it } from "node:test";
import { verifyCloudflareAccessAssertion } from "./cloudflare-access.ts";

const issuer = "http://127.0.0.1:8787";
const audience = "bcp-test-audience";
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { format: "jwk" },
  privateKeyEncoding: { format: "pem", type: "pkcs8" },
});
const jwk = { ...publicKey, kid: "test-key", use: "sig", alg: "RS256" };

function token(claimOverrides = {}, signingKey = privateKey) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = encode({ alg: "RS256", typ: "JWT", kid: "test-key" });
  const claims = encode({
    iss: issuer,
    aud: audience,
    sub: "verified-reviewer-17",
    exp: Math.floor(Date.now() / 1000) + 60,
    ...claimOverrides,
  });
  const signingInput = `${header}.${claims}`;
  return `${signingInput}.${sign("RSA-SHA256", Buffer.from(signingInput), signingKey).toString("base64url")}`;
}

function fetchJwks() {
  return async () => Response.json({ keys: [jwk] });
}

describe("Cloudflare Access reviewer identity verification", () => {
  it("returns the signed subject only for matching issuer and audience", async () => {
    const request = new Request("https://desk.example.test/api/workspace", {
      headers: { "Cf-Access-Jwt-Assertion": token() },
    });

    assert.equal(await verifyCloudflareAccessAssertion(request, {
      teamDomain: issuer,
      audience,
      allowLocalHttp: true,
      fetcher: fetchJwks(),
    }), "verified-reviewer-17");
  });

  it("does not trust OAI identity headers without an Access assertion", async () => {
    const request = new Request("https://desk.example.test/api/workspace", {
      headers: { "oai-authenticated-user-id": "attacker-controlled-id" },
    });

    assert.equal(await verifyCloudflareAccessAssertion(request, {
      teamDomain: issuer,
      audience,
      allowLocalHttp: true,
      fetcher: fetchJwks(),
    }), null);
  });

  it("rejects forged signatures, wrong audiences, expired tokens and non-Access issuers", async () => {
    const anotherKey = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { format: "pem", type: "pkcs8" },
    }).privateKey;
    const assertions = [
      token({}, anotherKey),
      token({ aud: "other-app" }),
      token({ exp: Math.floor(Date.now() / 1000) - 1 }),
      token({ iss: "https://attacker.example" }),
    ];

    for (const assertion of assertions) {
      const request = new Request("https://desk.example.test/api/workspace", {
        headers: { "Cf-Access-Jwt-Assertion": assertion },
      });
      assert.equal(await verifyCloudflareAccessAssertion(request, {
        teamDomain: issuer,
        audience,
        allowLocalHttp: true,
        fetcher: fetchJwks(),
      }), null);
    }
  });

  it("fails closed when Access configuration is missing or local HTTP is requested in production mode", async () => {
    const request = new Request("https://desk.example.test/api/workspace", {
      headers: { "Cf-Access-Jwt-Assertion": token() },
    });

    assert.equal(await verifyCloudflareAccessAssertion(request, {
      teamDomain: issuer,
      audience,
      fetcher: fetchJwks(),
    }), null);
    assert.equal(await verifyCloudflareAccessAssertion(request, {
      teamDomain: issuer,
      audience,
      allowLocalHttp: false,
      fetcher: fetchJwks(),
    }), null);
    assert.equal(await verifyCloudflareAccessAssertion(request, {
      audience,
      allowLocalHttp: true,
      fetcher: fetchJwks(),
    }), null);
  });

  it("reports only fixed stages and reasons for workspace authentication failures", async () => {
    const failures = [];
    const reportFailure = (stage, reason) => failures.push({ stage, reason });
    const verify = (request, overrides = {}) => verifyCloudflareAccessAssertion(request, {
      teamDomain: issuer,
      audience,
      allowLocalHttp: true,
      fetcher: fetchJwks(),
      onVerificationFailure: reportFailure,
      ...overrides,
    });

    assert.equal(await verify(new Request("https://desk.example.test/api/workspace")), null);
    assert.deepEqual(failures.pop(), { stage: "assertion", reason: "missing-assertion" });

    assert.equal(await verify(new Request("https://desk.example.test/api/workspace", {
      headers: { "Cf-Access-Jwt-Assertion": "x".repeat(16_385) },
    })), null);
    assert.deepEqual(failures.pop(), { stage: "assertion", reason: "invalid-assertion-length" });

    const wrongIssuer = token({ iss: "http://127.0.0.1:8788" });
    assert.equal(await verify(new Request("https://desk.example.test/api/workspace", {
      headers: { "Cf-Access-Jwt-Assertion": wrongIssuer },
    })), null);
    assert.deepEqual(failures.pop(), { stage: "claims", reason: "issuer-mismatch" });

    const wrongAudience = token({ aud: "other-app" });
    assert.equal(await verify(new Request("https://desk.example.test/api/workspace", {
      headers: { "Cf-Access-Jwt-Assertion": wrongAudience },
    })), null);
    assert.deepEqual(failures.pop(), { stage: "claims", reason: "audience-mismatch" });

    const keylessIssuer = "http://127.0.0.1:8790";
    const withUnknownKey = token({ iss: keylessIssuer });
    assert.equal(await verify(new Request("https://desk.example.test/api/workspace", {
      headers: { "Cf-Access-Jwt-Assertion": withUnknownKey },
    }), {
      teamDomain: keylessIssuer,
      fetcher: async () => Response.json({
        keys: [{ ...jwk, kid: "different-key" }],
      }),
    }), null);
    assert.deepEqual(failures.pop(), { stage: "jwks", reason: "signing-key-not-found" });

    const differentKey = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { format: "pem", type: "pkcs8" },
    }).privateKey;
    const forgedSignature = token({}, differentKey);
    assert.equal(await verify(new Request("https://desk.example.test/api/workspace", {
      headers: { "Cf-Access-Jwt-Assertion": forgedSignature },
    })), null);
    assert.deepEqual(failures.pop(), { stage: "signature", reason: "signature-verification-failure" });
    assert.equal(failures.length, 0);
  });

  it("reports distinct fixed JWKS failure categories and rejects redirects", async () => {
    const cases = [
      {
        port: 8791,
        reason: "jwks-network-failure",
        fetcher: async () => { throw new Error("sensitive network detail"); },
      },
      {
        port: 8792,
        reason: "jwks-redirect-rejected",
        fetcher: async () => Response.redirect("https://redirect.example.test/certs", 302),
      },
      {
        port: 8793,
        reason: "jwks-http-failure",
        fetcher: async () => new Response("sensitive response body", { status: 503 }),
      },
      {
        port: 8794,
        reason: "jwks-invalid-json",
        fetcher: async () => new Response("{invalid json", {
          headers: { "Content-Type": "application/json" },
        }),
      },
      {
        port: 8795,
        reason: "jwks-invalid-structure",
        fetcher: async () => Response.json({ keys: [null] }),
      },
    ];

    for (const testCase of cases) {
      const testIssuer = `http://127.0.0.1:${testCase.port}`;
      const failures = [];
      let calls = 0;
      const fetcher = async (url, options) => {
        calls += 1;
        assert.equal(url, `${testIssuer}/cdn-cgi/access/certs`);
        assert.equal(options.redirect, "manual");
        return testCase.fetcher();
      };
      const request = new Request("https://desk.example.test/api/workspace", {
        headers: { "Cf-Access-Jwt-Assertion": token({ iss: testIssuer }) },
      });

      assert.equal(await verifyCloudflareAccessAssertion(request, {
        teamDomain: testIssuer,
        audience,
        allowLocalHttp: true,
        fetcher,
        onVerificationFailure: (stage, reason) => failures.push({ stage, reason }),
      }), null);
      assert.equal(calls, 2);
      assert.deepEqual(failures, [{ stage: "jwks", reason: testCase.reason }]);
    }
  });
});