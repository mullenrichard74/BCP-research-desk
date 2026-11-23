import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const wranglerConfigPath = path.join(projectRoot, "dist/server/wrangler.json");
const journalPath = path.join(projectRoot, "drizzle/meta/_journal.json");
const wranglerCli = path.join(projectRoot, "node_modules/wrangler/bin/wrangler.js");
const viteCli = path.join(projectRoot, "node_modules/vite/bin/vite.js");

function run(command, args, label) {
  const result = spawnSync(command, args, {
    cwd: projectRoot,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0) {
    throw new Error(`${label} failed:\n${result.stdout}\n${result.stderr}`);
  }
  return result.stdout;
}

function getPort(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

function encode(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function makeAccessToken(privateKey, issuer, audience, subject, overrides = {}) {
  const header = encode({ alg: "RS256", typ: "JWT", kid: "phase4a-local-key" });
  const payload = encode({
    iss: issuer,
    aud: audience,
    sub: subject,
    exp: Math.floor(Date.now() / 1000) + 300,
    ...overrides,
  });
  const signedContent = `${header}.${payload}`;
  return `${signedContent}.${sign("RSA-SHA256", Buffer.from(signedContent), privateKey).toString("base64url")}`;
}

async function waitForApi(baseUrl, child, readLogs) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Local Vite server exited early:\n${readLogs()}`);
    try {
      const response = await fetch(`${baseUrl}/api/workspace`);
      if (response.status === 401) return;
    } catch {
      // The server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Local Vite server did not start:\n${readLogs()}`);
}

function accessHeaders(token, extra = {}) {
  return {
    ...(token ? { "Cf-Access-Jwt-Assertion": token } : {}),
    ...extra,
  };
}

async function getWorkspace(baseUrl, token) {
  const response = await fetch(`${baseUrl}/api/workspace`, {
    headers: accessHeaders(token),
    cache: "no-store",
  });
  if (response.status !== 200) throw new Error(`Workspace GET failed: ${await response.text()}`);
  return response.json();
}

async function putWorkspace(baseUrl, data, token, extraHeaders = {}) {
  return fetch(`${baseUrl}/api/workspace`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      ...accessHeaders(token, extraHeaders),
    },
    body: JSON.stringify(data),
  });
}

if (!existsSync(wranglerConfigPath)) {
  throw new Error("Build first with `npm run build` so the local D1 binding can be verified.");
}
const generatedConfig = JSON.parse(readFileSync(wranglerConfigPath, "utf8"));
assert.equal(generatedConfig.name, "bcp-research-desk");
const generatedDatabase = generatedConfig.d1_databases?.find((database) => database.binding === "DB");
assert.ok(generatedDatabase, "generated Worker config is missing the DB binding");
assert.equal(generatedDatabase.database_name, "bcp-research-desk-db");
assert.equal(generatedDatabase.database_id, "53b9b409-19f6-419e-9733-16c1cb607dc2");
const journal = JSON.parse(readFileSync(journalPath, "utf8"));
const migrations = journal.entries.slice().sort((left, right) => left.idx - right.idx);
assert.deepEqual(migrations.map((entry) => entry.tag), [
  "0000_skinny_mercury",
  "0001_minor_frog_thor",
]);

const isolatedRoot = mkdtempSync(path.join(tmpdir(), "bcp-phase4a-local-d1-"));
const persistPath = path.join(isolatedRoot, "d1-state");
for (const migration of migrations) {
  const migrationPath = path.join(projectRoot, "drizzle", `${migration.tag}.sql`);
  run(process.execPath, [
    wranglerCli,
    "d1",
    "execute",
    "DB",
    "--local",
    "--config",
    wranglerConfigPath,
    "--persist-to",
    persistPath,
    "--file",
    migrationPath,
  ], `Local-only migration ${migration.tag}`);
}

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { format: "jwk" },
  privateKeyEncoding: { format: "pem", type: "pkcs8" },
});
const jwk = { ...publicKey, kid: "phase4a-local-key", use: "sig", alg: "RS256" };
const issuer = "https://phase4a-local.cloudflareaccess.com";
const audience = "bcp-phase4a-local-integration";
const verificationDate = new Date().toISOString().slice(0, 10);
const appPort = await getPort(createServer());
const baseUrl = `http://127.0.0.1:${appPort}`;
const child = spawn(process.execPath, [
  viteCli,
  "--config",
  "vite.config.ts",
  "--host",
  "127.0.0.1",
  "--port",
  String(appPort),
  "--strictPort",
], {
  cwd: projectRoot,
  env: {
    ...process.env,
    BCP_TEST_PERSIST_PATH: persistPath,
    BCP_TEST_ACCESS_JWKS_URL: issuer,
    BCP_TEST_ACCESS_AUD: audience,
    BCP_TEST_ACCESS_JWKS: JSON.stringify({ keys: [jwk] }),
    WRANGLER_SEND_METRICS: "false",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLogs = "";
child.stdout.setEncoding("utf8").on("data", (chunk) => { serverLogs += chunk; });
child.stderr.setEncoding("utf8").on("data", (chunk) => { serverLogs += chunk; });

try {
  await waitForApi(baseUrl, child, () => serverLogs);

  const spoofHeaders = {
    "oai-authenticated-user-id": "attacker-supplied-id",
    "x-bcp-local-authenticated-user-id": "attacker-supplied-local-id",
  };
  assert.equal((await fetch(`${baseUrl}/api/workspace`, { headers: spoofHeaders })).status, 401);
  assert.equal((await fetch(`${baseUrl}/api/viewer-opportunities`, { headers: spoofHeaders })).status, 401);
  assert.equal((await putWorkspace(baseUrl, { opportunities: [] }, null, spoofHeaders)).status, 401);
  const localSignIn = await fetch(`${baseUrl}/signin-with-chatgpt?return_to=%2F`, { redirect: "manual" });
  assert.equal(localSignIn.status, 302);
  const localCookie = localSignIn.headers.get("set-cookie")?.split(";", 1)[0];
  assert.ok(localCookie?.startsWith("__sites_local_auth=1"));
  const localWorkspace = await fetch(`${baseUrl}/api/workspace`, {
    headers: { cookie: localCookie, ...spoofHeaders },
  });
  assert.equal(localWorkspace.status, 200, await localWorkspace.text());
  const invalidToken = makeAccessToken(privateKey, issuer, "wrong-audience", "attacker");
  assert.equal((await fetch(`${baseUrl}/api/workspace`, {
    headers: accessHeaders(invalidToken, spoofHeaders),
  })).status, 401);

  const verifiedReviewer = "verified-access-subject-17";
  const token = makeAccessToken(privateKey, issuer, audience, verifiedReviewer);
  const sources = [{
    id: "source-1",
    title: "Procurement notice",
    url: "https://public.example.test/notice",
    publisher: "Public buyer",
    accessed: verificationDate,
    evidence: "Confirmed",
    notes: "SECRET_SOURCE_NOTES",
  }];
  const draft = {
    id: "draft-1",
    project: "Local integration draft",
    company: "Local buyer",
    category: "Utilities",
    classification: "HOLD",
    evidence: "Unknown",
    publish: "No",
    reviewer: "Manually entered researcher",
    classificationReason: "Initial local research lead",
  };
  let response = await putWorkspace(baseUrl, {
    opportunities: [draft],
    sources,
    relationships: [],
    unanswered: [],
    episodes: [],
  }, token, spoofHeaders);
  assert.equal(response.status, 200, await response.text());

  let saved = await getWorkspace(baseUrl, token);
  assert.equal(saved.opportunities.length, 1, "incomplete private draft was saved");
  assert.equal(saved.auditHistory[0].eventType, "created");
  assert.equal(saved.auditHistory[0].reviewerIdentity, verifiedReviewer);
  assert.notEqual(saved.auditHistory[0].reviewerIdentity, spoofHeaders["oai-authenticated-user-id"]);
  assert.equal(saved.auditHistory[0].reviewerName, "Manually entered researcher");

  const invalidPublish = {
    ...draft,
    id: "invalid-publish",
    classification: "PATHWAY",
    publish: "Yes",
    classificationReason: "Attempted incomplete publication",
    summary: "",
    source: "not-registered",
  };
  response = await putWorkspace(baseUrl, {
    ...saved,
    opportunities: [...saved.opportunities, invalidPublish],
  }, token);
  assert.equal(response.status, 400, await response.text());

  const pathway = {
    id: "published-pathway",
    project: "Grid supplier pathway",
    company: "Local buyer",
    category: "Utilities",
    scope: "Supplier packages are under review",
    eligibility: "Qualified local suppliers",
    source: "source-1",
    deadline: "Unknown",
    value: "Unknown",
    verified: verificationDate,
    reviewer: "Publication approver entered name",
    limitationsReviewed: "No",
    limitations: "No currently open bid has been verified.",
    classification: "PATHWAY",
    classificationReason: "Verified access pathway; no open bid confirmed.",
    status: "Relationship building",
    evidence: "Unknown",
    summary: "A supplier pathway is being verified; there is no confirmed open bid.",
    next: "Contact the buyer procurement team to verify future supplier access.",
    publish: "Yes",
    contact: "SECRET_INTERNAL_CONTACT",
    internalResearchNote: "SECRET_INTERNAL_RESEARCH_NOTE",
  };
  saved = await getWorkspace(baseUrl, token);
  response = await putWorkspace(baseUrl, {
    ...saved,
    opportunities: [...saved.opportunities, pathway],
  }, token, spoofHeaders);
  assert.equal(response.status, 200, await response.text());

  saved = await getWorkspace(baseUrl, token);
  const invalidOpen = {
    ...pathway,
    id: "invalid-open",
    classification: "OPEN",
    classificationReason: "Attempted incomplete OPEN record",
    publish: "No",
    evidence: "Inferred",
    responseInstructions: "",
    status: "Research lead",
  };
  response = await putWorkspace(baseUrl, {
    ...saved,
    opportunities: [...saved.opportunities, invalidOpen],
  }, token);
  const invalidOpenResponse = await response.json();
  assert.equal(response.status, 400, invalidOpenResponse.error);
  assert.match(invalidOpenResponse.error, /OPEN requires/);

  const openOpportunity = {
    ...pathway,
    id: "valid-open",
    project: "Open grid procurement",
    scope: "Electrical contractor work packages",
    eligibility: "Qualified electrical contractors",
    source: "source-1",
    activeAvailability: "Currently open",
    responseInstructions: "Submit through the buyer procurement portal.",
    verified: verificationDate,
    reviewer: "Open opportunity reviewer",
    limitationsReviewed: "Yes",
    limitations: "Only the listed work packages and eligibility terms are verified.",
    classification: "OPEN",
    classificationReason: "Official notice confirms an active bid.",
    status: "Open for bids",
    evidence: "Confirmed",
    summary: "An active procurement opportunity is available to qualified contractors.",
    next: "Review the official notice and submit through the buyer portal.",
    publish: "Yes",
  };
  saved = await getWorkspace(baseUrl, token);
  response = await putWorkspace(baseUrl, {
    ...saved,
    opportunities: [...saved.opportunities, openOpportunity],
  }, token);
  assert.equal(response.status, 200, await response.text());

  const viewerResponse = await fetch(`${baseUrl}/api/viewer-opportunities`, {
    headers: accessHeaders(token),
    cache: "no-store",
  });
  assert.equal(viewerResponse.status, 200);
  const viewerData = await viewerResponse.json();
  assert.equal(viewerData.opportunities.length, 2);
  assert.ok(viewerData.opportunities.every((opportunity) => !("id" in opportunity)));
  const viewerJson = JSON.stringify(viewerData);
  for (const secret of [
    "SECRET_SOURCE_NOTES",
    "SECRET_INTERNAL_CONTACT",
    "SECRET_INTERNAL_RESEARCH_NOTE",
    "source-1",
    "https://public.example.test/notice",
  ]) assert.equal(viewerJson.includes(secret), false, secret);
  assert.deepEqual(
    viewerData.opportunities.map((opportunity) => opportunity.classification).sort(),
    ["OPEN", "PATHWAY"],
  );

  saved = await getWorkspace(baseUrl, token);
  const beforeTamper = saved.auditHistory.map((event) => event.eventId);
  response = await putWorkspace(baseUrl, {
    ...saved,
    auditHistory: [{ eventId: "forged-event", reviewerIdentity: "attacker" }],
    auditEvents: [{ eventId: "forged-event" }],
  }, token);
  assert.equal(response.status, 200, await response.text());
  saved = await getWorkspace(baseUrl, token);
  assert.deepEqual(saved.auditHistory.map((event) => event.eventId), beforeTamper);

  const changedDraft = {
    ...saved.opportunities.find((opportunity) => opportunity.id === "draft-1"),
    classification: "PIPELINE",
    reviewer: "Classification reviewer entered name",
    classificationReason: "Project remains a future potential pathway.",
  };
  response = await putWorkspace(baseUrl, {
    ...saved,
    opportunities: saved.opportunities.map((opportunity) =>
      opportunity.id === "draft-1" ? changedDraft : opportunity),
  }, token);
  assert.equal(response.status, 200, await response.text());

  saved = await getWorkspace(baseUrl, token);
  response = await putWorkspace(baseUrl, {
    ...saved,
    opportunities: saved.opportunities.filter((opportunity) => opportunity.id !== "draft-1"),
    deletionReasons: { "draft-1": "Research lead was closed after review." },
  }, token);
  assert.equal(response.status, 200, await response.text());

  saved = await getWorkspace(baseUrl, token);
  const draftEvents = saved.auditHistory.filter((event) => event.opportunityId === "draft-1");
  assert.deepEqual(draftEvents.map((event) => event.eventType), [
    "created",
    "classification_changed",
    "deleted",
  ]);
  assert.equal(draftEvents[2].reason, "Research lead was closed after review.");

  const recreatedDraft = {
    ...draft,
    classificationReason: "Reopened after new supplier research.",
  };
  response = await putWorkspace(baseUrl, {
    ...saved,
    opportunities: [...saved.opportunities, recreatedDraft],
  }, token);
  assert.equal(response.status, 200, await response.text());
  saved = await getWorkspace(baseUrl, token);
  const recreatedEvents = saved.auditHistory.filter((event) => event.opportunityId === "draft-1");
  assert.equal(recreatedEvents.length, 4);
  assert.equal(recreatedEvents[3].eventType, "created");
  assert.equal(recreatedEvents[3].sequenceNumber, 4);

  console.log(`Phase 4A HTTP integration passed using isolated D1 at ${persistPath}`);
} catch (error) {
  console.error(`Local Vite diagnostics:\n${serverLogs}\nIsolated D1 path: ${persistPath}`);
  throw error;
} finally {
  if (child.exitCode === null) {
    child.kill("SIGTERM");
    await new Promise((resolve) => child.once("exit", resolve));
  }
  rmSync(isolatedRoot, { recursive: true, force: true });
}