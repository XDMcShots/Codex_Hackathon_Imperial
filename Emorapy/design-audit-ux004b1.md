# UX-004B1 Entry Architecture Pre-Implementation Audit

final result: revise before implementation

Date: **2026-08-09**

## Audit Scope

This combined UX and accessibility audit covers the current authenticated
entry journey from Home to Private Companion to `/memory`, at the current
desktop viewport and `390 x 844`. It challenges the registered entry proposal;
it does not verify an unimplemented account control or claim WCAG compliance.

## User Goal and Accessibility Target

A participant should be able to find and understand the account-level
`Context & memory` surface without mistaking it for one Private conversation,
adding a crowded sixth primary destination, hiding Sign out, or exposing
sensitive context state before navigation. The route must remain reachable by
keyboard and pointer, resilient on narrow screens and account switch, and
truthful about prospective versus actual model use.

## Numbered Flow Review

### 1. Home — partially healthy

![Current Home desktop](docs/90-evidence-and-inventory/assets/ux004/entry-audit-2026-08-09/01-home-current.jpg)

![Current Home mobile](docs/90-evidence-and-inventory/assets/ux004/entry-audit-2026-08-09/05-home-mobile-current.jpg)

Strengths:

- the five-item primary navigation remains stable at desktop and `390px`;
- account identity and Sign out are visible without a dropdown; and
- the private-boundary explanation is content-safe and already provides the
  correct discovery context.

Risks:

- the account identity cluster looks informational rather than interactive;
- at `390px`, the current avatar is approximately `37.6 x 37.6px`, below the
  B1 minimum `44px` target, while Sign out and the primary navigation are
  already `44px` high;
- Home has no visible path to the new control center; and
- adding another action inside the Private Reflection card would overload that
  card and compete with `Continue private reflection` and `How I want support`.

Decision:

- place one quiet Home discovery link beside the existing private-boundary
  explanation, not inside the primary Private Reflection action group.

### 2. Private Companion — unhealthy entry hierarchy

![Current Private desktop](docs/90-evidence-and-inventory/assets/ux004/entry-audit-2026-08-09/02-private-current.jpg)

![Current Private mobile](docs/90-evidence-and-inventory/assets/ux004/entry-audit-2026-08-09/06-private-mobile-current.jpg)

Strengths:

- the current participant boundary remains explicit; and
- both current links are content-safe and separate from the composer command.

Risks:

- `Context & memory`, `How I want support`, and `Private to Maya` appear as one
  undifferentiated header row even though they are respectively account-level,
  owner-private preference, and current-surface status;
- the three controls wrap into a visually crowded mobile header; and
- at `390px`, the two current header links are only approximately `38.4px`
  high even though the combined actions occupy `50.6px` vertically; and
- header placement incorrectly suggests that the cross-product center belongs
  to this conversation.

Decision:

- remove `Context & memory` from the Private header and place one prospective
  contextual link beside the existing AI-processing/composer explanation;
- use wording such as `Review what may shape replies`, not `Context used here`,
  because the route does not prove actual use in one request.

### 3. Context & Memory — visually healthy, navigation unhealthy

![Current Context and Memory desktop](docs/90-evidence-and-inventory/assets/ux004/entry-audit-2026-08-09/03-memory-current.jpg)

![Current Context and Memory mobile](docs/90-evidence-and-inventory/assets/ux004/entry-audit-2026-08-09/04-memory-mobile-current.jpg)

Strengths:

- the Private-to-explicit-choice-to-Shared hierarchy is clear;
- the bounded illustration and management rows remain legible at both sizes;
  and
- coverage copy avoids claiming a complete privacy or retained-data center.

Risks:

- `Private` is marked as the current primary destination even though the page
  contains account-level, Private, and Shared context controls;
- the false selection reinforces the ownership error that B1 is meant to fix;
  and
- the current account identity cluster cannot communicate that `/memory` is
  the account-level utility destination.

Decision:

- no primary-navigation destination is current on `/memory`;
- the account identity utility link carries the page-current state instead.

## Rejected Proposal

The first FigJam hypothesis placed canonical entry ownership in a new account
menu. Current code and screenshots disprove that choice:

- no account menu exists today;
- the shared authenticated header is present only on Home, Plans, and Memory,
  so it is not a universal shell;
- a one-item menu is unnecessary hidden interaction; and
- moving the currently visible Sign out action into a menu would reduce
  discoverability and add focus, dismissal, and responsive failure modes with
  no matching user value.

The smallest truthful alternative is a direct no-prefetch account identity
utility link wherever the shared header already exists. Sign out remains
separate and visible. Home is the primary visible discovery point, while
Private provides a task-contextual link near model processing.

The direct link still has one affordance risk: an avatar can be read as static
identity or expected to open a profile. Desktop must therefore make the full
avatar/name cluster visibly interactive. At narrow widths, the avatar cannot be
the only discovery mechanism; the visible Home shortcut carries that role.

## Current-Code and Test Contradictions

- `AuthenticatedHeader.current` accepts only the five primary destinations, so
  `/memory` currently passes `private` and produces the false selected state.
  B1 needs an explicit no-primary-current state; it must not add `memory` to the
  five-item primary array.
- `tests/e2e/context-memory.spec.ts` currently enters only from Private and
  explicitly asserts that `Private` is current. Those assertions are regression
  evidence for the transitional design, not acceptance criteria to preserve.
- The Private link currently lives in the server page header. Moving it beside
  model processing affects the existing client-side Private Companion
  composition, but it does not require a new route, data read, provider call, or
  navigation framework.
- The shared authenticated header is used by Home, Plans, and `/memory` only.
  B1 must describe the account identity link as a utility on those surfaces,
  not as a product-wide shell.

## Accessibility Risks and Verification Gaps

- The proposed direct account identity link is not implemented, so its
  accessible name, focus ring, `44px` target, and current-page semantics remain
  unverified.
- The proposed Home and Private link locations are not captured; visual rhythm,
  keyboard order, 200% zoom, and no-prefetch behavior require implementation
  evidence.
- Screenshots support hierarchy and responsive findings only. Account switch,
  browser cache, screen reader output, reduced motion, Sign out regression,
  console state, and Axe results require executable checks.

## Selected Revision

1. Keep `/memory` as the canonical account-level route.
2. Reuse the account identity cluster as a direct no-prefetch utility link on
   the current shared-header surfaces; do not create a dropdown or claim a
   universal shell.
3. Add one visible Home discovery link beside the private-boundary explanation.
4. Move the Private shortcut from the header to the AI-processing/composer
   boundary and use prospective wording.
5. Keep Sign out separate and visible.
6. On `/memory`, leave all five primary destinations unselected and mark only
   the account utility as current.

## Evidence Limit

This record supports `entry_architecture_revised_before_implementation` only.
It is not implementation, automated accessibility, Product aggregate,
exact-source, CI, deployment, hosted, or real-user evidence.
