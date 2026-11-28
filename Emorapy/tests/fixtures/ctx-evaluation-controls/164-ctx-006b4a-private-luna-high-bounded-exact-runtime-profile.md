# CTX-006B4A Private Luna-High Bounded-Exact Runtime Profile

Evidence ID: `EMO-EVID-CTX-006B4A-001`

Status: **Exact-source verified**

Date: **2026-08-06**

## 1. Claim

Exact executable source `4925b7efbba0b497d6aeb35f4aa1bcf7a1db925f`
implements the first-beta Private model profile selected by `EMO-DEC-009`:

- Private OpenAI tasks select `gpt-5.6-luna` with configured
  `reasoning.effort: "high"`;
- `gpt-5.6-sol` remains an explicit Private rollback configuration;
- Shared tasks retain `gpt-5.6-sol`, `medium`, and the existing OpenAI handoff
  denial;
- request construction retains the repaired cap-24 bounded-exact transcript,
  memory, source-budget, authority, chronology, dependency, and lifecycle
  contract;
- content-safe execution receipts record the task-effective model and reasoning
  effort, including a schema migration that admits `high` without changing
  source or conversation storage; and
- the adapter rejects a provider response whose returned model does not exactly
  match the task-effective requested model.

Server-side Compact, opaque continuity state, provider calls, paid evaluation,
deployment, traffic, invitation, and real-user processing remain unreachable in
this increment.

Formal result:

`admit_private_luna_high_bounded_exact_profile_and_advance_to_hardened_responses_boundary`

## 2. Verification

The local qualification used Node `24.13.1`, fake-model and empty-provider
posture, and a fresh PostgreSQL 18 container. Focused verification passed:

- 65 unit tests covering environment parsing, task-effective mapping, exact
  returned-model enforcement, Shared isolation, and runtime receipts;
- 15 focused integration tests covering receipt persistence and runtime-budget
  settlement; and
- cases `EMO-CTX-EVAL-059` through `EMO-CTX-EVAL-064`, including the historical
  Compact-denial ratchet.

The complete local `pnpm verify:product` aggregate passed:

- repository validation, sensitive-pattern scan, formatting, lint, typecheck,
  Railway ingress verification, migration-drift verification, production build,
  and client-bundle inspection;
- 705 unit and contract tests across 98 files;
- 298 deterministic model-contract tests across 17 files;
- fresh PostgreSQL 18 migration and seed plus 422 integration tests across 47
  files; and
- 52 Chromium smoke, two-principal, and accessibility tests.

The dependency audit reported one allowed moderate finding and no gate-failing
high finding. No threshold, safety, authority, privacy, lifecycle, or failure
semantic was weakened to obtain the result.

Exact-source GitHub Actions evidence:

- workflow: `Documentation Quality`;
- run: `31094553137`, PASS;
- head SHA: `4925b7efbba0b497d6aeb35f4aa1bcf7a1db925f`;
- change-classification job: `92593292470`, PASS;
- Product quality job: `92593349220`, PASS;
- final validator job: `92596042178`, PASS; and
- repository-only job: correctly skipped for the executable change.

Remote readback showed local `HEAD`, `origin/Emorapy2.0`, and the remote branch
at the same exact source with ahead/behind `0/0`. The unrelated untracked
`EMO-TASK-ENG-001-CHATROOM-UPGRADE-EXTENDED-RUN-EFFICIENCY-REVIEW.md` remained
untouched. The test-owned PostgreSQL container was stopped after verification.

## 3. Claim Limit

This evidence establishes only the source-level Luna-High bounded-exact runtime
profile and its deterministic compatibility. It does not establish:

- that a ChatRoom lifetime is limited to 24 messages; cap 24 remains only one
  finite request-construction envelope over canonical retained history;
- OpenAI availability, response quality, latency, token use, cost, or provider
  failure behavior;
- hardened Responses client integration, safety-identity separation, provider
  retry/breaker ownership, monitoring, canary evidence, or a production winner;
- Compact eligibility, opaque-state persistence, invalidation, or product need;
  Compact remains evidence-led later work under `EMO-DEC-009`;
- Shared OpenAI output; or
- deployment, hosted runtime, traffic, invitation, real-user processing, public
  release, completion of `EMO-ACTIVE-018`, `EMO-ACTIVE-036`, the active Goal, or
  the Chatroom Upgrade.

## 4. Next Registered Increment

`CTX-006B4B — Private Hardened Responses Boundary Integration` is the sole
canonical next increment. It must route the existing Private bounded-exact
Luna-High profile through the existing hardened provider control boundary,
retain singular fallback and Shared denial, and produce accurate content-safe
failure and receipt semantics. It may not add Compact, expand source limits,
perform a provider call, deploy, or process real-user data.
