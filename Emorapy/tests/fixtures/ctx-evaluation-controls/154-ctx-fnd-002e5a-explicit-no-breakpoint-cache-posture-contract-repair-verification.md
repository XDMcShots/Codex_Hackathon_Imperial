# CTX-FND-002E5A Explicit No-Breakpoint Cache Posture Contract Repair Verification

Evidence ID: `EMO-EVID-CTX-FND-002E5A-001`

Status: **EXACT-SOURCE PRODUCT CI PASS; runtime-inert; zero provider calls**

Date: **2026-08-05**

## 1. Objective and Trigger

This record covers `CTX-FND-002E5A — Explicit No-Breakpoint Cache Posture
Contract Repair`. The CTX-006B authorization audit found that the E5 executable
fictional request omitted `prompt_cache_options`, while the owning architecture
required explicit mode with no breakpoint. On current GPT-5.6 behavior,
omission permits an implicit breakpoint and cache-write pricing, so the old
request could not prove the stated retention or conservative spend boundary.

The formal result is
`repair_e5_candidate_cache_posture_with_explicit_no_breakpoint_mode`.

## 2. Official Contract

OpenAI documents that GPT-5.6 uses an implicit prompt-cache breakpoint unless
`prompt_cache_options.mode` is set to `explicit`. Explicit mode with no content
breakpoint disables that implicit breakpoint. Current pricing also distinguishes
cache writes from ordinary uncached input, so omission is cost-significant as
well as lifecycle-significant.

Primary references:

- [Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)
- [GPT-5.6 Sol model](https://developers.openai.com/api/docs/models/gpt-5.6-sol)
- [API pricing](https://developers.openai.com/api/docs/pricing)

The pinned `openai@6.48.0` Responses type supports
`prompt_cache_options: { mode: "explicit" }`.

## 3. Bounded Repair

The existing provider execution profile remains the sole request-posture
authority. Its exact request matcher now validates the canonical options object
against the frozen profile digest instead of treating every options object as
forbidden. Profiles that freeze absence continue to require absence.

The E5 fictional candidate profile now freezes and sends exactly:

```json
{
  "prompt_cache_options": { "mode": "explicit" }
}
```

It still sends no cache key, TTL, retention override, or content breakpoint.
Returned options are digest-checked when exposed. Missing returned options do
not become positive evidence, and every accepted response must still report
zero cached-input tokens and zero cache-write tokens. Missing request options,
implicit mode, returned mode drift, and nonzero cache use all fail closed.

Updated identities:

| Identity | Digest |
| --- | --- |
| E5A request-executable provider profile | `c58c614ffdf2dbf753d1398f5fa5ae9364b1cd53013229afece271d9d4f1f60e` |
| E5A fictional wave profile | `61f4c7c3c93e51668e5e1169f068e99672c9d6cb2abf3d64b3879821a2a5741f` |
| explicit cache-options value | `4885265cd791875d0f07440cd897cd8a4b95bb5229177e29b29391d0293374e2` |

Historical E5 and E6 receipts remain immutable evidence for their exact source.
This delta does not relabel those old digests.

## 4. Cases and Verification

| Case | Verified behavior |
| --- | --- |
| `EMO-CTX-PROVIDER-121` | exact explicit request option; missing and implicit request modes reject |
| `EMO-CTX-PROVIDER-122` | returned option drift and any nonzero cache-write usage reject |

Focused verification under Node.js 24 passed:

- provider fictional assembly, base semantic boundary, and continuity profile:
  **56/56**;
- PostgreSQL 18.4 Batch reconciliation: **6/6**;
- TypeScript, ESLint, and Prettier: **PASS**.

One complete Product aggregate passed with fake model, empty provider
credentials, and PostgreSQL 18:

- repository validators, sensitive-data scan, secret scan, dependency gate,
  formatting, ESLint, TypeScript, and ingress: **PASS**;
- unit/contract: **699/699 across 97 files**;
- deterministic model evaluation: **252/252 across 12 files**;
- PostgreSQL integration: **422/422 across 47 files**;
- schema generation: **142 tables with no migration change**;
- optimized build and **43-file** client-bundle inspection: **PASS**;
- Chromium: **52/52**.

No OpenAI SDK transport, provider File, Batch, Responses request, input-token
count, credential retrieval, paid call, deployment, traffic, publication, or
real-user processing occurred.

Exact source `8975ed0936aca32bc6b42bae4006b95c35eb111e` passes
Documentation Quality run `30971647977`, Product job `92197105073`, and final
profile validator `92199081691`. The run classified the mixed source change into
the Product profile and passed every gate listed above against the exact commit.

## 5. Source Manifest

| SHA-256 | Path |
| --- | --- |
| `05b3f551e7f7c4f6d696bc65619ec0f223deaa087a6020c6c907a664407488a6` | `src/server/ai/provider-control/provider-execution-profile.ts` |
| `3f87e1844abb0c9ae1d2dc450f0c4e269e7f0eefb4b9733317c18f66c1018f6d` | `src/server/ai/provider-control/provider-fictional-candidate-execution-assembly.ts` |
| `ec63de90e6d161fd7f2daa2c9cbd74b9d81fdb557838f9148447e0b5c63496d9` | `tests/unit/server/provider-fictional-candidate-execution-assembly.test.ts` |
| `969eb89d8d66674ddfd872ce278fe1c3d880796452065d6c0aee0c0a13c73e59` | `tests/integration/provider-batch-reconciliation-service.test.ts` |

## 6. Claim Limit and Next Gate

E5A repairs only the runtime-inert fictional candidate request/profile contract.
It does not prove live provider acceptance, cache behavior, model stability,
pricing, latency, retention, quality, availability, or cost. It does not change
the production legacy adapter, select a winner, or authorize any provider or
production action.

The next increment is the immutable CTX-006B paid-fictional authorization
package. Execution remains blocked until the Product Owner separately approves
the exact positive spend, credential/project boundary, calls,
retention/deletion plan, operators, reviewers, expiry, and stop conditions.
