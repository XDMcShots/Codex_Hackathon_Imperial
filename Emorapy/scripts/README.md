# Repository Tooling

> Rebuild note: historical files are investigation inputs, not an operator
> route. Start from the current [文件來源入口](../docs/README.md), then verify
> current authority, target and tool state before acting. The rebuild does not
> authorize database, credential, provider or external operations.

Status: **Inherited repository tooling**

The environment and deployment references below describe the original EMORAPY project.

Last updated: **2026-09-18**

## 1. Purpose

This directory contains dependency-free repository validators plus narrowly scoped application-operation runners. Scripts enforce mechanical or operational contracts; they do not replace product, privacy, safety, evidence, or release judgment.

## Native Secure Input Operator

[Native Secure Input qualification](native-secure-input/README.md) is the
ACTIVE-054 local macOS candidate. This build refuses real-key/Production mode;
it uses only fresh synthetic slots, one-launch metadata claims, native masked
entry and add-only Keychain calls. Its local qualification is historical input;
it does not prove a current promotion or custody decision. It is not an
application/predeploy/CI command or a general secret reader.

## 2. Commands

The 核心決策摘要（原 EMORAPY 紀錄）的 `DEC-012`
remote Development DB target has local ENV-002 configuration/role/TLS
verification; ENV-001C4 qualifies the configured macOS daily Development path,
while overall consolidation remains pending. Do not bypass guards
with a tunnel or hosted profile. ENV-001B1 separates migration from seed;
ENV-002B requires remote migration credentials distinct from runtime and rejects
Production ordinary seed. Automated tests remain isolated from both persistent
Railway databases. Root predeploy uses the read-only Production runtime check;
hosted adoption and exact-source Product/CI closure remain separate.

```bash
python3 scripts/validate_docs.py --root . --profile full
python3 scripts/validate_repository.py --root .
python3 scripts/test_validators.py
python3 scripts/scan_sensitive_patterns.py --root .
python3 scripts/test_sensitive_scan.py
python3 scripts/test_ci_scope_classifier.py
node scripts/inspect-client-bundle.mjs
pnpm verify:repository
pnpm verify:static
pnpm assert:node-major
pnpm assert:test-db
pnpm assert:standalone-hosted-db
pnpm db:bootstrap-remote --create
pnpm test:application-restart
pnpm prepare:test-db
pnpm verify:browser
pnpm verify:ingress
pnpm verify:product
pnpm test:database-contract
scripts/research/sa005-pilot-environment.sh prepare
scripts/research/sa005-pilot-environment.sh serve
scripts/research/sa005-pilot-environment.sh cleanup
pnpm eval:openai:v8b3
pnpm eval:openai:v8b3:review -- output/model-evals/<run-id>
```

Use `pnpm dev` with the new project's environment. The inherited remote launcher and Railway deployment manifests have been removed. The WP15 live CLI accepts explicitly selected Keychain entries and rejects Railway locators.

`test:database-contract` requires Docker, OpenSSL and Node 24. It creates a
labelled loopback-only PostgreSQL 18 container with disposable tmpfs data and
fresh test certificates, proves role/TLS, predeploy and reconnect boundaries, then removes
only its own container and generated certificate directory. It never uses
ambient DATABASE_URL. Both fresh targets use the real create-only bootstrap;
tests prove locked passwordless roles and duplicate refusal before activating
synthetic test credentials. `remote-role-policy.ts` exports fixed-target SQL
with active or explicitly locked-role preconditions.

`db:bootstrap-remote --create` requires explicit target confirmation,
`ADMIN_DATABASE_URL` and `DATABASE_CA_CERT`. It admits only the same reviewed
remote endpoints as the application contract, the `postgres` administrator and
`postgres` maintenance DB. After PostgreSQL/TLS/identity checks and a target
advisory lock, existing target DB/role names cause refusal before mutation.
It creates two passwordless NOLOGIN roles and a template0 database, removes
PUBLIC access and installs the locked-role policy. It never deletes, sets
passwords, enables login, seeds or migrates. Partial failures remain for exact
operator review; there is no automatic cleanup/resume. This is an admin-only
operator tool, never an application/predeploy command. The deployment Runbook
owns secure password installation, explicit login activation, migration and
remote target authority; local tests do not prove Railway adoption.

`database/development-tls.sh` is an **ENV-001C scoped operator tool**, not
an application/predeploy command or a general database utility. Its
scope is the exact Development-candidate Railway service: separate persistent
TLS files, stable CA, versioned leaf renewal and explicit generation recovery.
Its isolated exact-image lifecycle rehearsal passed ten groups, including real
PostgreSQL TLS, renewal, recovery, expiry/permission negatives and restart.
Hosted installation and acceptance require current authorization plus a dated
`05` record; they cannot be inferred from the local result or a legacy task.
Syntax checking uses the separately approved env-cleared guard exception. Do
not use this tool description as evidence of remote connectivity or adoption.

Run `node scripts/database/rehearse-development-tls.mjs` under Node 24 for the
local operational rehearsal (`nested-group`, the default). Passing `direct`
deliberately reproduces the missing signal-forwarding failure; its nonzero
shutdown result is expected, not a passing qualification. The default inserts
an explicit nested group-forwarding subreaper while leaving the outer init in
direct-child mode. Docker Tini is not Railway catatonit: hosted verification
remains mandatory. It requires Docker and the pinned Railway image;
it creates two labelled network-isolated containers and one dedicated volume,
without host binds or remote credentials. It retains exact fixtures for operator
review instead of deleting data automatically. The success receipt includes
container/volume identities, source hash and observed shutdown status. This is
an operator rehearsal, not part of the Product aggregate or a Railway deployment.

`database/production-tls.sh` is the separate ENV-001C7 **local-qualified
Production operator candidate**, not an installed or generally authorized tool.
It accepts only the bound Production project/environment/service and the
current private hostname. It preserves upstream certificates, uses its own
`emorapy-production-tls` volume directory, and issues private-host/localhost
leaves only; it does not add a public endpoint or enforce server-wide TLS.
It must not replace or weaken the Development launcher. Use the deployment
Runbook and ENV-001 before any hosted install, activation, renewal or restart.

Run `node scripts/database/rehearse-production-tls.mjs` under Node 24 with
local Docker Desktop and the bound Production image already pulled. It takes
no arguments or Railway credentials. It creates two uniquely labelled
network-none containers and one fresh volume; both containers are stopped and
all fixtures retained on completion/failure. It verifies three upstream script
hashes against authenticated Production readback before testing the candidate.
Coverage includes identity/trust negatives, private-host TLS, original-file
preservation, renewal, generation recovery, failure injection, serialization,
persistent data and fresh clean-shutdown evidence for SIGINT restart / SIGTERM
stop. The receipt binds source hashes and exact fixture IDs. This local result
does not prove Railway DNS, catatonit signal forwarding, hosted adoption,
application rollback or Production release. Do not run the rehearsal on a
remote Docker context or turn it into a default Product aggregate.

`test:application-restart` requires a prepared loopback `emorapy_test` DB and a
completed build. It seeds its own unique namespace once, starts the actual
application with demo auth/fake model, writes a fictional private message,
stops/restarts its own process without reseeding, reuses the original session,
checks message persistence and reciprocal access denial, then verifies session
revocation. Only its spawned processes are stopped. It is registered after
build/bundle inspection in Product/CI; this is isolated Test-process evidence,
not workstation-to-Railway persistence or Production acceptance.

`validate_docs.py --profile full` checks the current Chinese core scope only: root entries, the exclusive `00–05` layer tree, required framework default entrypoints, `02` 的模組／流程分層, and `文件模板/`. It checks Markdown structure, relative links, trailing whitespace, local-path/privacy patterns, and the declared core topology; it does not validate product semantics or require English.

`validate_repository.py` adds all-repository symbolic-link, nested-Git, and Git whitespace checks.

`test_validators.py` proves that valid fixtures pass, invalid fixtures fail for the expected reason, and URL, anchor, image, and template boundaries are handled deliberately.

`scan_sensitive_patterns.py` reports file, line, and high-confidence credential class without printing the matched value. `test_sensitive_scan.py` proves clean and blocked fixtures. `inspect-client-bundle.mjs` inspects the built `.next/static` client artifact for server-only variable names, credential values, and database URLs; it requires a completed production build.

`classify_ci_scope.sh` resolves the GitHub Actions verification profile and browser matrix. Pull requests and pushes to `main` keep their path-based selection. Allowlisted documentation changes use `repository-only`. Product or unresolved changes use `product`. `test_ci_scope_classifier.py` exercises path classification, manual profiles and browser matrix selection in temporary Git repositories.

When dispatching Continuous Verification manually, choose `verification_profile` for the selected ref.

| Profile | Checks |
| --- | --- |
| `repository-checks` (default) | Repository validation, safety scan and formatting for the selected SHA |
| `repository-only` | The same checks with the documentation-only diff guard |
| `product-quality` | The Product quality job, including tests, database checks and build |
| `browser-shard-1` through `browser-shard-6` | One specified browser shard with its local fixture and build |
| `browser-scenarios` or `browser-repair-plan` | The selected scenario or Repair Plan browser group |
| `product` | Full Product CI with Product quality, all eight browser groups and the existing `validate` gate |

The `repository-checks`, `product-quality` and `browser-*` profiles report
the selected profile and source SHA under `Validate targeted checks`.
For release verification select `product`
explicitly on the candidate ref and confirm the run SHA and its full
verification result. Targeted dispatches use separate concurrency groups so
they can run alongside release verification for the same ref.

`verify:repository` executes validator, sensitive-pattern, classifier, repository, secret, and formatting controls. `verify:static` adds lint and typecheck. `assert:node-major` accepts only the repository-pinned Node major 24 and runs before any complete local Product gate; it does not block targeted or repository-only diagnosis. `assert:test-db` fails closed unless the target is an `APP_ENV=test` loopback `emorapy_test` database that authenticates, answers one bounded version query, and reports PostgreSQL major 18; it emits no URL or credential. `prepare:test-db` passes that preflight before migration and fictional seed. `assert:standalone-hosted-db` fails closed unless a deployment targets the `hosted_demo` profile and exact `emorapy-v2-postgres.railway.internal` private database service; it is retained for historical scoped operations, and is not a deployment hook in this copy. `verify:browser` prepares the test database, builds and inspects the production artifact, and executes Chromium. The complete `test:e2e`, `test:e2e:two-principal`, and `test:a11y` entry points pin `REPAIR_PLAN_CO_DESIGN_V1=disabled` for the retained legacy/default-off browser contract. `test:e2e:rp001d:fixed-catalog` pins `enabled`, while `test:e2e:rp001d:contextual` pins `contextual`; these are separate RP-001D browser lanes and must not be mixed with the legacy suite. The application model remains local and fake when `MODEL_PROVIDER=fake`. A direct or filtered Playwright command must provide one explicit Repair Plan co-design profile as well as the standard test environment. `pnpm prepare:test-db` migrates and seeds but does not clear prior fixture data, so each complete Product or browser run must use a fresh `DEMO_FIXTURE_NAMESPACE` or isolated test database; reusing a stateful namespace can produce expected-version fixture failures that are test-fixture state issues, not product or API results. `verify:ingress` builds the pinned unprivileged NGINX gateway, validates its rendered configuration, and uses isolated no-volume containers to prove forwarding, the exact operational burst, content-free rejection, body-size enforcement, unbuffered event delivery, and minimized logging before removing only those temporary containers and network. `verify:product` is the complete local Product aggregate; `verify` is its stable alias. Both aggregate entry points stop before repository, database, build, or browser work outside Node major 24. None of these local commands is clean-checkout CI evidence.

The working-tree Product CI adds the enabled and full contextual RP-001D
browser lanes after the default disabled lane, each with its own seeded
fictional namespace and output directory. Their strict reporter rejects skipped,
retried, expected-failure or empty selections; do not override it with a
`--reporter` flag. For discovery without executing tests, use the direct
Playwright command and explicit profile documented in ACTIVE-059, rather than
the strict lane command. `pnpm verify` itself remains a default-off local
aggregate; the added profile lanes are separate local commands and no CI pass
follows from changing the workflow.

`sa005-pilot-environment.sh` is a single-purpose local rehearsal runner. It
creates only `emorapy-sa005-pilot-postgres-18`, requires exact ownership labels,
binds a password-free test-only PostgreSQL target to loopback, stores its data
on container `tmpfs`, selects demo authentication and the deterministic fake
model, fails closed outside Node.js 24, then migrates, seeds, and builds the
production application. Preparation and serving also fail closed outside
`Emorapy2.0`, when application-bearing paths differ from frozen candidate
`9c23985`, or when those paths contain staged, modified, or untracked work. The
runner explicitly clears hosted, Clerk, OpenAI, and distributed-budget
selectors so a local `.env.local` cannot silently widen the pilot. `cleanup`
refuses a label mismatch and removes only that task-owned container; it never
manages the reusable local or test databases. The script does not facilitate a
human session or authorize the scored SA-005 study.

Database operation runners live under `scripts/database/`. Both require an
explicit fixture namespace and credentials. `local` accepts only loopback
`emorapy_local`; `test` accepts only loopback `emorapy_test`. Connection URL query
parameters are limited to one `sslmode` (`disable`, `require` or `verify-full`);
target/credential overrides, other parameters and fragments are rejected.
These checks do not attest the server behind a tunnel or replace credential
isolation. Explicit remote Development/Production contracts have local
ENV-002 evidence; actual Railway transport/adoption remains an ENV-001 gate.

`db:migrate` checks the target itself before creating a connection: local/Test
as above, or the retained `hosted_demo` exact
`emorapy-v2-postgres.railway.internal:5432/railway` target. It rejects `preview`.
Explicit remote targets require a separate same-target migration credential.
`db:seed` accepts only local/Test (including explicit remote Development);
ordinary Production/hosted seeding is unavailable.
An authorized hosted rehearsal needing initialization requires a separate
bounded implementation, not a profile or URL workaround. No new remote
Production profile or platform setting has been adopted by these local edits.

The historical Production qualification tool requires a fully migrated Production database,
runtime-only credentials, verified TLS, disabled authentication and an active
budget. It rejects known operator credential variables before connecting, then
checks actual PostgreSQL identity, privilege boundaries and required declared
tables/columns in the `public` schema in a read-only transaction. Dedicated
storage schemas use their own migration and role checks. It never creates or
repairs schema, reads migration-ledger content, calls a model, or seeds data. It emits only a
passed/failed event and exits nonzero on failure, releasing the client/pool.
Its pass is not an exact migration-set, constraint/index, full service-variable
audit, or release certificate. Apply `db:migrate` in a separately authorized
operator process first; do not put its secret in the application service.

`pnpm eval:ctx006b1c:verify` reproduces the CTX-006B1C runtime-inert Compact-
first and Luna-High qualification report. It rejects ambient provider
credentials and contains no OpenAI client or network execution surface. The
command verifies only typed request, lifecycle, pressure, call/cost, and claim-
limit contracts; it does not perform provider preflight, Compact execution,
paid evaluation, or production activation.

`pnpm eval:ctx006b4c:verify` reproduces the immutable minimal Private
Luna-High fictional-canary authorization package. It freezes six content calls,
one metadata preflight, exact bounded-source and non-secret provider-request
digests, a USD 5 hard ceiling, identity and retention bindings, terminal stop
rules, and a positive-approval gate. The command rejects ambient provider
credentials and performs no provider, paid, deployment, or real-user action.

`pnpm eval:ctx006b4d:verify` executes the B4D runner only against a deterministic
fake provider and emits a content-safe reconciliation report. Live use requires
the runner's explicit `--execute`, exact approval and official-revalidation
files, a clean tracked source, the canonical non-secret identity variables, and
the exact Keychain locator. The frozen B4D canary must run from a clean isolated
detached worktree at executable source
`00ef28e1aa6b21df628d85f00695f29b4264b3dc`, not from the moving branch head;
later evidence-only commits are not execution-source replacements. It atomically
reserves a new owner-only, repo-external one-shot ledger and refuses to overwrite
an existing ledger, so a crash or unknown delivery cannot be replayed
automatically. The runner rejects ambient API keys, validates the complete gate
before reading the dedicated Keychain item, performs one metadata preflight and
at most six sequential Luna-High fictional calls with zero retry, and never
writes raw response content. This command grants no deployment, traffic,
Shared, Compact, or real-user authority.

The V8-B3 OpenAI evaluation runner is an explicitly authorized, fourteen-call maximum for the frozen fictional dataset. It requires a clean committed source, an owner-only ignored `.env.local`, the exact authorization token, `store: false`, two fixed reasoning efforts, and the registered `gpt-5.6-sol` model. It runs sequentially with zero automatic retries. Raw requests, results, blinding maps, and human-review material stay under owner-only ignored `output/model-evals/`; routine console output contains only content-safe identifiers, hashes, result classes, latency, and usage. The review finalizer accepts only a complete independent review under that same restricted run directory.

## 3. Rules

1. Keep validators read-only and deterministic.
2. Use only standard-library dependencies until the application toolchain owns an equivalent gate.
3. Add a failing fixture before changing a validator for a discovered gap.
4. Avoid project-state claims that cannot be checked mechanically.
5. Never print secret values or unrestricted file contents.
6. Generated inventories must declare source, scope, command, time, and freshness; they support but do not replace current authorities.
