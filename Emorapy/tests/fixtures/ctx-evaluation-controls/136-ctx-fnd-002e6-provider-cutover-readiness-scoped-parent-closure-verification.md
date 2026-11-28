# CTX-FND-002E6 Provider Cutover Readiness and Scoped Parent Closure Verification

Evidence ID: `EMO-EVID-CTX-FND-002E6-001`

Status: **exact_source_verified; runtime_inert; zero_network**

Date: **2026-08-04**

## 1. Formal Result and Claim Boundary

Formal result:
`integrated_for_fictional_local_and_cutover_contract_scope`.

`CTX-FND-002` is closed only for its repository-owned fictional/local provider-
control foundation and immutable cutover-contract scope. The contract binds the
exact E1-E5 implementation and Product CI receipts, retains repaired legacy
exact dispatch as the sole production authority, leaves the winner unselected,
and blocks activation until every winner, lifecycle, privacy, provider,
authorization, release, and hosted gate has current evidence.

This result is not production readiness. It creates no credential, service
account, OpenAI project, provider File or Batch, request, spend, runtime
selector, environment variable, schema, migration, route, UI, deployment,
traffic switch, real-user processing, or hosted claim.

## 2. Challenge Result

The Assured Challenge selected
`freeze_one_runtime_inert_cutover_contract_and_close_only_the_fictional_local_provider_foundation_scope`.

A single immutable contract is the smallest complete vertical change. A new
provider framework, readiness database, runtime selector, configuration family,
or caller-supplied readiness boolean would duplicate authority or fabricate
state. The contract therefore separates exact-source foundation receipts from
future activation evidence and has no product-runtime consumer.

The E1-E5 receipts are frozen in order. Any receipt or activation-gate drift
requires a new contract version. The contract cannot be mutated in place and
its canonical digest is
`54557e71338891562f3944af0c9a4a0284f47388279c82991cb8f0f4b3933fe8`.

## 3. Production and Evaluation Boundary

- repaired legacy exact dispatch remains the sole current production authority;
- a later integration may activate only one selected winner;
- Responses is the only unconditional candidate endpoint class;
- Responses input-token count is conditional on the winner's frozen admission
  policy;
- Files and Batch remain repository-fictional evaluation dependencies and are
  prohibited from real-user Chatroom runtime;
- provider Conversations, prompt Files, retrieval/vector stores, standalone
  Compact, unselected Moderation, and every unselected endpoint remain outside
  the closure; and
- `store:false`, disabled automatic truncation, SDK retry zero, and terminal
  no-automatic-replay delivery uncertainty remain mandatory.

## 4. Frozen Future Gates

The contract keeps all 13 activation gates at `future_evidence_required`:

1. exact source, artifact, SDK, model, profile, and candidate identity;
2. validated configuration and default-off/single-path flags;
3. forward, overlap, drain, rollback, and non-destructive migration evidence;
4. current Private and Shared authority, revocation, and lifecycle closure;
5. effective retention, deletion, data residency, and processor review;
6. least-privilege project service-account credentials and safe rotation;
7. paid fictional candidate quality, latency, cost, and provider behavior;
8. content-safe request, latency, error, rate-limit, cost, breaker, and
   delivery-unknown observability;
9. named alert, support, incident, and escalation ownership;
10. synthetic canary and bounded rollback rehearsal;
11. explicit provider-evaluation spend/credential/retention authorization;
12. separate deployment, real-user processing, and traffic authorization; and
13. hosted exact-source runtime, configuration, migration, monitoring, and
    rollback readback.

## 5. Official OpenAI Contract Review

Official documentation was rechecked on 2026-08-04:

- API keys must remain server-side and secret-managed, with separate projects,
  usage monitoring, rate/spend controls, and production security review:
  <https://developers.openai.com/api/docs/guides/production-best-practices>.
- API data is not used for training by default unless opted in, but endpoint
  application-state and abuse-monitoring retention differ. Responses, Files,
  and Batch do not share one retention posture; Files and Batch are not ZDR
  eligible: <https://developers.openai.com/api/docs/guides/your-data>.
- unsuccessful requests consume rate-limit capacity; retry behavior must be
  bounded, and SDK retry must not duplicate the product-owned delivery-
  uncertainty contract: <https://developers.openai.com/api/docs/guides/rate-limits>.
- a project-owned nonhuman service account should receive only the narrowest
  endpoint permission, with keys created outside infrastructure state and kept
  in a secret manager: <https://developers.openai.com/api/docs/guides/terraform/service-accounts>.
- production correlation should retain the provider `x-request-id` and may use
  one unique content-safe `X-Client-Request-Id`:
  <https://developers.openai.com/api/reference/overview#debugging-requests>.

These references define future authorization gates. They do not prove an
effective Emorapy provider project, retention mode, credential, rate limit,
price, latency, or hosted configuration.

## 6. Executable Source Manifest

| SHA-256 | Path |
| --- | --- |
| `8743fe7c5e9559184304d56aca949fb81340a84b421d8bed0b76f568e3ce632b` | `src/server/ai/provider-control/provider-cutover-readiness-contract.ts` |
| `1c48a5b686bf56c0f512e6b5519f21a3a83cfc1fc4b2f18a6d9af76d4dfe02ca` | `tests/unit/server/provider-cutover-readiness-contract.test.ts` |
| `c01c91ce1fb7ec403259001de5a4a40e164f67dba3b56790864d37485a659856` | `tests/unit/server/model-runtime-wiring.test.ts` |

## 7. Exact Case Closure

| Case | Verified behavior |
| --- | --- |
| `EMO-CTX-PROVIDER-111` | exact E1-E5 receipts and scoped parent result |
| `EMO-CTX-PROVIDER-112` | production/evaluation endpoint separation |
| `EMO-CTX-PROVIDER-113` | sole legacy authority and no parallel active path |
| `EMO-CTX-PROVIDER-114` | source, configuration, migration, lifecycle, and hosted gates |
| `EMO-CTX-PROVIDER-115` | unresolved effective retention and processor posture |
| `EMO-CTX-PROVIDER-116` | least-privilege credential and rotation contract |
| `EMO-CTX-PROVIDER-117` | content-safe telemetry and named operations owners |
| `EMO-CTX-PROVIDER-118` | terminal delivery uncertainty and bounded rollback |
| `EMO-CTX-PROVIDER-119` | separate paid-evaluation and deployment/traffic authorization stops |
| `EMO-CTX-PROVIDER-120` | immutable digest, drift denial, zero fetch, and runtime non-reachability |

## 8. Local Verification

Verification used Node `24.14.0`, fake model mode, explicit empty provider
variables, a test-only session secret, and loopback PostgreSQL `18.4`. No OpenAI
credential, SDK transport, provider request, File, Batch, spend, or deployment
was used.

| Verification | Result |
| --- | --- |
| focused E6 and runtime non-reachability | PASS, `18/18` |
| complete unit/contract | PASS, `92` files and `664` tests |
| complete model evaluation | PASS, `11` files and `242` tests |
| complete PostgreSQL integration | PASS, `38` files and `368` tests |
| repository, sensitive-pattern, dependency, formatting, lint, typecheck, and ingress | PASS; one existing moderate dependency advisory remains below the high-severity gate |
| schema generation and migration drift | PASS, `138` tables and no schema change |
| production build and client bundle inspection | PASS, `43` client bundle files |
| Chromium end-to-end | PASS, `45/45` |

The first complete Product attempt passed through unit and evaluation, then
stopped at integration startup because the shell omitted the required generic
test-only `SESSION_SIGNING_SECRET`. Most suites loaded zero tests and reported
the same environment error. Adding a non-persistent test value produced the
complete passing aggregate above; no source change or provider action was made
for that environment correction.

## 9. Exact-Source Binding

Implementation commit
`13a397edbb0f363f8f0c1c152e0cc097a5c1f9c3` is pushed to
`origin/Emorapy2.0`. Exact-source CI run `30906164210` selected the Product
profile and passed Product job `91981658182` plus final required-profile
validator `91984312392`. The Repository-only job was correctly skipped.

The exact-source run passed repository validation, sensitive-pattern scanning,
the dependency gate, formatting, lint, typecheck, ingress verification, all
unit/contract and deterministic evaluation tests, PostgreSQL integration,
migration drift, production build, bundle inspection, and all `45/45` Chromium
cases. No provider credential, resource, request, paid call, deployment,
traffic, or real-user processing occurred.

## 10. Residual Risk and Next Gate

The immutable contract describes evidence required for a later cutover; it does
not produce that evidence. The current 24-message production limit, 32-item
schema, repaired exact dispatch, candidate thresholds, and runtime remain
unchanged.

The next dependency-ordered increment is the `CTX-006A` parent closure: freeze
the final immutable zero-network candidate manifest with admitted exact cap 24,
exact cap 48, and provider-native replay, retain Compact reject evidence, and
close only the pre-paid-evaluation harness scope. It cannot call a provider,
use credentials, change the corpus or thresholds, select a winner, or activate
runtime continuity.
