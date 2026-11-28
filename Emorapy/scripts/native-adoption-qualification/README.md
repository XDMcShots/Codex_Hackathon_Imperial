# Native Consumer Sequencing Qualification

This isolated Swift tool composes public authentication, actor/target preflight,
a delayed public value read and one local HTTPS mutation. It has no actual auth
store, Keychain entry, production endpoint, real key capture or deployment route.
It does not promote or rebuild the older native-secure-input qualification bundle.

The historical qualification records the baseline scope, cumulative budget and
execution result. Check the current ACTIVE-054 and REL-001 authority before any
operation; the baseline describes A0's actual read as closed.
Neither its token nor its unused capacity can be reused here.

## Contract

The signed headless app seals one owned private operation root, a synthetic slot
and32 exact operation IDs in EMORAPYAdoptionScope. An operation descriptor has
mode=qualification, operation=native-adoption, a maximum300-second lifetime,
the current native CDHash, public fixture/CA hashes and pinned Apple curl identity.
The actor/project/Production-environment/service/variable selectors are fixed.
Only HTTPS127.0.0.1 high ports and the explicit fixture CA are accepted.

Each exact operation directory contains operation.json, synthetic-auth.json,
fixture-ca.pem and synthetic-value.txt. Files must be regular, owned, single-link,
0400/0600 and stable; the final directory is0700 and its canonical ancestor chain
is validated through held descriptors. The operation path is checked against the
sealed root/run list before any descriptor content read. Retained adoption.attempt
and child-actor/target/upsert.attempt claims prevent process replay and phase retry.

The sequence is:

1. Read synthetic auth content once; only ACTIVE054_PUBLIC_AUTH is accepted.
2. POST the exact owner identity query and accept only its exact response shape.
3. POST the exact project/environment/canAccess/service-instance query.
4. Only after both pass, read the slot-bound public sentinel once.
5. POST one singleton OPENAI_API_KEY upsert with skipDeploys=true.

Every phase checks operation/token expiry, native signature and metadata pins.
Revalidation does not reread auth content. The dynamic instance ID must be a
canonical UUID; service and environment IDs must match the fixed target.
False, numeric-true, partial, duplicate, extra, error, echo or uncertain mutation
responses never qualify acceptance. Failure is terminal; cancel/reentrant calls
and replay admit no extra work.

Transport uses the unchanged strict HttpPolicy curl arguments: --disable first,
HTTPS/HTTP1.1, private stdin, a minimal explicit environment, no proxy/netrc/
redirect/retry/auth negotiation, curl timeout3 seconds and parent pump deadline4
seconds with bounded cleanup. Raw stdout/stderr are discarded. Memory erasure and
protection against a compromised owner/root account are not guaranteed.

## Verification

Tests.swift uses injected public callbacks and new retained public filesystem
fixtures only. Compile it with the unchanged native base sources CaptureModel,
BridgeModel, ConsumerBridge, StrictJSON and HttpModel, plus AdoptionModel.swift,
using a private Swift module cache and Security framework. It does not include
KeychainStore or AppKit capture code.

The bounded signed native HTTPS harness is:

    python3 scripts/native-adoption-qualification/qualify.py --https /absolute/new-output --budget /absolute/approved/reservations

Run only under a new approved synthetic scope. The shared reservation directory
is append-only and must not be replaced between attempts. It reserves maximum
possible children before a fresh operation; reserved capacity, actual launched
children and observed origin requests are separate counts. Preserve failed
outputs, claims and fixture data. No trust root or global setting is installed.

Successful output says fixtureMutationAccepted=true while
writeEligibilityVerified=false and ProductionAdopted=false. Local acceptance
does not qualify real custody, mutation permission, stored adoption or AI recovery.
