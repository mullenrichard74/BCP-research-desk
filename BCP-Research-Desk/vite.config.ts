import vinext from "vinext";
import { defineConfig } from "vite";
import hostingConfig from "./.openai/hosting.json";
import { readExecutionProfile } from "./scripts/execution-profile.mjs";
import { configureToolEnvironment } from "./scripts/tool-environment.mjs";
import { sites } from "./scripts/vite/sites-vite-plugin";
import { connectorPreview } from "./scripts/vite/connector-preview-plugin.mjs";

const PRODUCTION_WORKER_NAME = "bcp-research-desk";
const PRODUCTION_D1_DATABASE_NAME = "bcp-research-desk-db";
const PRODUCTION_D1_DATABASE_ID =
  "53b9b409-19f6-419e-9733-16c1cb607dc2";

const { d1, r2 } = hostingConfig;
const integrationPersistPath = process.env.BCP_TEST_PERSIST_PATH;
const integrationAccessVars = process.env.BCP_TEST_ACCESS_JWKS_URL && process.env.BCP_TEST_ACCESS_AUD && process.env.BCP_TEST_ACCESS_JWKS
  ? {
      CF_ACCESS_TEAM_DOMAIN: process.env.BCP_TEST_ACCESS_JWKS_URL,
      CF_ACCESS_AUD: process.env.BCP_TEST_ACCESS_AUD,
      CF_ACCESS_TEST_JWKS: process.env.BCP_TEST_ACCESS_JWKS,
    }
  : undefined;

// macOS Seatbelt blocks FSEvents, so Codex previews need polling for HMR.
const isCodexSeatbeltSandbox = process.env.CODEX_SANDBOX === "seatbelt";
const managedLinux = readExecutionProfile() === "managed-linux";

const workerConfig = {
  name: PRODUCTION_WORKER_NAME,
  main: "./worker/index.ts",
  compatibility_flags: ["nodejs_compat"],
  d1_databases: d1
    ? [
        {
          binding: d1,
          database_name: PRODUCTION_D1_DATABASE_NAME,
          database_id: PRODUCTION_D1_DATABASE_ID,
        },
      ]
    : [],
  r2_buckets: r2
    ? [
        {
          binding: r2,
          bucket_name: "site-creator-r2",
        },
      ]
    : [],
};

export default defineConfig(async ({ command }) => {
  configureToolEnvironment(process.cwd());

  // Wrangler snapshots its log path while the Cloudflare plugin is imported.
  const { cloudflare } = await import("@cloudflare/vite-plugin");

  return {
    server: {
      ...(managedLinux
        ? { host: "0.0.0.0", allowedHosts: ["terminal.local"] }
        : {}),
      ...(isCodexSeatbeltSandbox
        ? { watch: { useFsEvents: false, usePolling: true } }
        : {}),
    },
    plugins: [
      vinext(),
      sites({ mockAuth: !managedLinux }),
      connectorPreview(),
      cloudflare({
        viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] },
        inspectorPort: false,
        ...(command === "serve" && integrationPersistPath
          ? { persistState: { path: integrationPersistPath } }
          : {}),
        config: {
          ...workerConfig,
          ...(command === "serve" && integrationAccessVars ? { vars: integrationAccessVars } : {}),
          ...(command === "serve"
            ? {
                services: [
                  {
                    binding: "CONNECTORS",
                    service: "sites-connector-preview",
                    entrypoint: "ConnectorPreview",
                  },
                ],
              }
            : {}),
        },
        ...(command === "serve"
          ? {
              auxiliaryWorkers: [
                {
                  config: {
                    name: "sites-connector-preview",
                    main: "./scripts/connector-preview/worker.mjs",
                    compatibility_date: "2026-05-15",
                  },
                },
              ],
            }
          : {}),
      }),
    ],
  };
});
