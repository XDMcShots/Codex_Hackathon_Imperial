# CTX-FND-001C4 Chatroom Foundation Closure Decision

Evidence ID: `EMO-EVID-CTX-FND-001C4-001`

Status: **DECISION CLOSED; EXACT SOURCE VERIFIED**

Date: **2026-08-04**

## 1. Objective

Decide whether `CTX-FND-001` still requires a new public failure, receipt,
compatibility, or product-integration schema after C1 through C3A, or whether
the Model Input foundation can close for the Chatroom Upgrade while candidate
activation remains gated elsewhere.

This Challenge changes no source, schema, runtime mode, selector, provider
mapping, dispatch, API/UI, migration, credential, deployment, or user behavior.

## 2. Verified Existing Surfaces

The current Model Input v5 foundation already owns:

- `model_input_vnext_selection_receipt.v3`, with a closed selected/shadow/
  rejected union, exact compatibility version, source and omission counts,
  fallback, continuity disposition, projection hashes, budget visibility, and
  profile-governed Private versus Shared detail;
- content-safe Shared rejection projection: server-private reasons collapse to
  `shared_input_unavailable`, so participant-labelled authority or omission
  detail cannot cross the Shared receipt boundary;
- a closed `model_input_shadow_comparison_event.v4` taxonomy and digest
  preimage that emits counts and registered reason classes but no raw content,
  source identity, owner/thread identity, authority hash, or provider bytes;
- the current `ModelTaskExecutionResult` validated/withheld union and
  `ApplicationErrorCode` catalog used by the sole legacy execution pipeline;
- exact profile/task/version compatibility, current-source, authority, budget,
  provider-projection, and unsupported-enforced admission contracts; and
- source-graph tests that keep dormant profiles, candidate-only profiles,
  replay, and unsupported enforced input non-dispatchable.

The production Private Conversation path still dispatches either the original
legacy request or the byte-logical legacy projection from one shadow
preparation. It never dispatches the vNext shadow or either candidate contract.
Unsupported `enforced` stops before lazy adapter construction. The Private C1/
C2A and Shared C3A candidate modules have no production source consumer.

## 3. Cross-Foundation Ownership

`CTX-FND-002D1B1B` already defines the disconnected provider-recovery
projection needed for count, exposure, cost, breaker, `delivery_unknown`, and
future recovery disposition. That module has test consumers only and its parent
explicitly retains public contract and product integration as open work.

Adding a second provider-recovery or public-error taxonomy under
`CTX-FND-001` would duplicate authority, create compatibility drift, and
prematurely expose a runtime-inert provider state. Conversely, activating the
existing recovery projection here would cross the provider-control, operation,
budget, publication, and cutover boundary.

## 4. Decision

The formal result is:

`verify_model_input_foundation_for_chatroom_scope_without_new_public_schema_or_activation`

After exact-source verification, `CTX-FND-001` may be labelled
`verified_for_chatroom_scope` because all six C0 closure conditions are
satisfied:

1. C1 owns the runtime-inert Private cap-24/cap-48/provider-replay candidate.
2. C2A owns exact candidate-to-Responses projection and replay-reference/raw-
   item reverse closure without runtime reachability.
3. Current modes and source graphs cannot select or dispatch either candidate.
4. C3A owns the runtime-inert actor-neutral Shared exact long-history candidate
   and bilateral authority surface, with opaque input prohibited.
5. Existing v5 receipts, failures, compatibility, admission, and comparison
   contracts are versioned and content-safe; no new schema has a current
   consumer.
6. Exact legacy dispatch remains the sole production authority.

This is a scoped foundation closure, not product integration or release. The
other registered Model Input profiles remain deferred by C0, and candidate
activation remains blocked by lifecycle, provider-control, paid evaluation,
winner integration, rollout, and release gates.

## 5. Rejected Alternatives

- A new generic public Model Input error schema is rejected because current
  execution already maps closed model failures to the application error catalog
  and no candidate runtime consumes another schema.
- Copying `delivery_unknown` or recovery disposition into this foundation is
  rejected because the provider operation graph and its recovery projection are
  owned by `CTX-FND-002`.
- Registering C1 or C3A in Model Input v5 is rejected because paid evaluation
  has not selected a winner and activation gates are open.
- Replacing the legacy Private request with the unresolved vNext shadow is
  rejected because the shadow is explicitly non-dispatchable.
- Migrating the ten non-chatroom or deferred profiles is rejected by C0 as
  unrelated whole-product scope.

## 6. Verification and Reopen Conditions

The decision is supported by the exact C1, C2A, and C3A source graphs; current
Model Input v5 admission, receipt, shadow-comparison, execution-failure, runtime,
and Private dispatch sources; and the disconnected D1B1B recovery source graph.
No new executable Case ID is created because this is a closure decision over
already covered contracts.

Exact decision source `0992951a74fb6f9e93854f54c6dd9e61dfb274ac` is pushed
at ahead/behind `0/0` and passes repository-only CI run `30881349711`,
repository job `91903249742`, and final validator `91903369441`. Product quality
is correctly skipped because this decision changes no executable source.

Reopen `CTX-FND-001` only if a named paid-evaluation winner cannot integrate
without a new Model Input-side public or compatibility contract, `CTX-004B`
falsifies C3A's actor-neutral input boundary, sole-legacy-dispatch proof fails,
or whole-product release explicitly opens a deferred profile. Provider recovery
or cutover work alone does not reopen this parent; it remains owned by
`CTX-FND-002`.
