# BCP Research Desk source export

The application files in this archive are from published commit
`064a7130f64685b030f4da5a4adef9c204a7ad70`. This guide was added to the export.
The archive includes the dependency lockfile and the database schema migration.
Live workspace records and hosting credentials are separate from source code.

## Hosting with a Porkbun domain

The Research Desk uses a Cloudflare Worker with a D1 database for the
`/api/workspace` read and write routes. Its private sign-in is enforced by
ChatGPT Sites hosting. Uploading the ZIP to Porkbun Static Hosting will not run
that server code or provide persistent workspace storage.

The viewer preview is served by `/api/viewer-opportunities` on the same origin.
The Worker verifies `Cf-Access-Jwt-Assertion` signatures against the configured
team's Access signing keys and requires the configured issuer and application
audience. Set `CF_ACCESS_TEAM_DOMAIN` to the Access team issuer (for example,
`https://<team>.cloudflareaccess.com`) and `CF_ACCESS_AUD` to the protected
application's audience tag in the Worker environment. OAI identity headers and
manually entered reviewer names are not authentication credentials.

Verify that the existing Access application protects the desk page,
`/api/workspace`, and `/api/viewer-opportunities` before using the desk. Do not
create a public or bypass policy for any of these paths. The viewer response is
explicitly projected and marked `private, no-store`, but those controls do not
replace Access authentication. The local-only test JWK variable must never be
configured in a deployed Worker.

- To use your Porkbun-registered domain with the current architecture, deploy
  through the existing Cloudflare Builds integration connected to GitHub
  `main`. Its project root is `BCP-Research-Desk`, its build command is
  `npm run build`, and its deploy command must preserve the dashboard-managed
  Access variables as described below. Do not create a replacement database
  when deploying this desk.

## Verified Cloudflare production configuration

The production Worker is `bcp-research-desk`. Its `DB` binding must continue to
target the existing D1 database `bcp-research-desk-db`
(`53b9b409-19f6-419e-9733-16c1cb607dc2`). The Vite configuration generates
`dist/server/wrangler.json` with that Worker name and binding. Wrangler's
default deploy discovery uses this generated configuration after the build.

`CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` are dashboard-managed production
variables. The generated Wrangler config intentionally does not contain their
values. Wrangler removes dashboard-managed variables by default when deploying
unless `--keep-vars` is passed. Before a production deployment, set the
Cloudflare Builds deploy command to:

```sh
npx wrangler deploy --keep-vars
```

`--keep-vars` is appropriate here because the production Access variables are
managed in the Cloudflare dashboard and are absent from the generated config.
It preserves those variables; it does not select or preserve a D1 database.
The `DB` binding is selected by the generated configuration and should be
checked in the build output. Never configure `CF_ACCESS_TEST_JWKS` in a
deployed Worker.

The Cloudflare token's display name does not prove it has the permissions
needed to deploy. Before deployment, verify its scope and account access in
Cloudflare. Do not put the token in source control or print it in build logs.

## Phase 4A migration check

The Phase 4A SQL file is applied directly and does not rely on Wrangler's D1
migrations ledger. To check production read-only, use the Cloudflare D1 console
for the verified database or Wrangler with `--remote` and a `SELECT`-only
query. Check that the `classification_audit` table and its two expected indexes
exist, and that no legacy `classificationHistory` arrays remain in workspace
records. The migration creates the audit table, backfills legacy history, and
removes that history from workspace JSON. Do not use a migration or SQL file
execution command for this check, and do not apply the migration unless its
status and the deployment plan have been reviewed.

When deployment and any pending migration are approved, follow the host's
custom-domain instructions.
- To run the complete desk on Porkbun's PHP hosting, port the workspace
  API and storage to PHP and MySQL, configure private access, and build a
  compatible frontend. This ZIP contains the original application source.

For local development, see README.md, including Local D1 migrations.
The .openai/hosting.json file documents the original Sites binding and project
identity. For an independent deployment, use the new host's configuration.

If you already saved research records, sign in to the current desk and use
the download icon to export them as JSON. The new deployment will need a
separate data migration. The source archive alone will not carry those edits.

References:
- https://porkbun.com/products/webhosting/staticHosting
- https://porkbun.com/products/webhosting/managedPHP
- https://kb.porkbun.com/article/231-how-to-add-dns-records-on-porkbun
