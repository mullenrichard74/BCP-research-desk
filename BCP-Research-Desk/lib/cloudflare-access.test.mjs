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
});