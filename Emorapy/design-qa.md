# UX-003C4 Design QA

final result: passed

## Comparison Target

- Accepted source target:
  `docs/90-evidence-and-inventory/assets/ux003c4/accepted-target-mobile-390x844.png`
  with SHA-256
  `e66283db2240ea3aebfec4cc76027b803618ff366763b586d9bdc51a7ee114c4`.
- Final browser-rendered implementation:
  `docs/90-evidence-and-inventory/assets/ux003c4/implementation-mobile-390x844.png`
  with SHA-256
  `a161ac5404c4d01a299d8f8bfdcd9cbdd8bffdaff7103ec96bba5eba132310b0`.
- Final same-input comparison:
  `docs/90-evidence-and-inventory/assets/ux003c4/target-vs-implementation-mobile.png`
  with SHA-256
  `c537a859052389a845d387f1f568b487dfb6271d3839cc651e2676c0ca901611`.
- CSS viewport: `390 x 844`; implementation capture uses
  `deviceScaleFactor: 1`.
- Density normalization: the generated `853 x 1844` target was scaled without
  crop to `390 x 844` before the side-by-side comparison. The implementation
  was captured natively at `390 x 844`.
- State: fictional Maya and Daniel in an active Shared Room with eight human
  messages, one active Perspective Exchange, preserved composer draft, the
  Room-tools overview open, and Shared AI unavailable under current Room rules.

## Fidelity Review

- Information hierarchy: passed. Human conversation remains primary; the
  compact Room entry, active-work banner, composer, and modal support hierarchy
  match the accepted direction.
- Layout and density: passed. The Room is one viewport-bounded shell, the
  message timeline is the only flexible scroll region, and the composer remains
  at the conversation edge. The bottom sheet owns its own scroll region.
- Typography, palette, and surfaces: passed. The implementation reuses the
  established editorial fonts, paper, ink, coral, green, border, and focus
  tokens rather than introducing a parallel design system.
- Assets and icons: passed. Visible controls use Phosphor outline icons. No
  placeholder, emoji, handcrafted SVG, inline SVG, CSS art, or approximate
  asset was introduced.
- Interaction: passed. Room tools open and close by trigger, visible close
  control, Escape, or backdrop; focus is contained and restored; tabs support
  pointer and arrow-key navigation; active work reopens its real governed
  surface; the composer draft remains intact while support is open.
- Safety: passed. `Safety & private exit` is pinned outside the scrolling tab
  content and remains one action after opening Room tools.
- Accessibility: passed. The `390 x 844` Axe run found zero critical or serious
  violations. Focus containment, synchronous entry focus, focus return, tab
  semantics, and document-level Escape operation are covered by the focused
  browser contract.
- Responsive behavior: passed at `390 x 844`, `360 x 800`, an explicit
  `320 x 720` viewport with root text at `200%`, `720 x 512` as the
  200-percent zoom equivalent, and `1024 x 768` for the unchanged desktop
  support rail. No document-level horizontal overflow was observed, the modal
  retains a usable support scroll region under enlarged text, and the mobile
  body-scroll lock is released when Safety changes the Room access view.
- Browser console: passed with zero console errors or uncaught page errors in
  the focused responsive run.

## Same-Input Comparison Judgment

The selected target and final implementation were reviewed together at the
same effective mobile dimensions. The binding composition is preserved: warm
editorial Room identity, compact conversation chrome, a single Room trigger,
three support tabs, four collaborative tools with outline icons and active
state, and a pinned private-exit path.

The implementation intentionally retains larger production touch targets and
truthful governed content. Its sheet is therefore taller than the illustrative
target, and it covers more of the background conversation while open. The
generated message wording and timestamps are illustrative; the implementation
uses real read-model state and existing product copy. These differences improve
accessibility and truthfulness without changing the selected interaction or
visual hierarchy.

## Comparison Iterations

- Initial comparison found a transient focus/visibility race during the sheet
  close transition. The delayed `visibility` transition now completes before
  the trigger regains interaction authority.
- The Room trigger could wrap at narrow widths. Its compact minimum width and
  no-wrap label now preserve the intended header hierarchy.
- Transitional capture opacity and overly loose support-row spacing were
  corrected before the final implementation capture.
- The final responsive contract synchronizes sheet-close completion before
  viewport changes, preventing test timing from masquerading as a product
  failure.
- Pre-landing review found an Escape race during the first focus frame and a
  body-scroll-lock cleanup gap when the Room changed to a Safety-held view.
  Entry focus is now synchronous, Escape is owned for the full modal lifetime,
  and the lock cleanup is coupled to access-state transitions.
- Terminal `cancelled` and `no_plan` Repair Plan rounds are excluded from the
  narrow current-work banner so the compact projection cannot overstate active
  work.
- A `320 x 720` plus `200%` root-text regression exposed sheet chrome consuming
  the support viewport. The narrowest presentation now removes non-essential
  header and footer copy, reduces chrome height, and keeps the governed support
  content independently scrollable without removing any action or label.

No actionable P0, P1, or P2 finding remains.

## UX-003D Exact-Source Comparison Record

The UX-003D exact-source candidate's final same-input desktop and mobile
comparison is preserved in [EMO-EVID-UX003D-001](docs/90-evidence-and-inventory/180-ux003d-shared-room-bounded-release-verification.md),
with the named source, implementation, and composite assets under
`docs/90-evidence-and-inventory/assets/ux003d/`. That record owns the exact
scope, verification result, hosted boundary, and claim ceiling; this pointer
does not make the candidate current runtime, release, or real-user authority.

---

## Historical Design QA Records Preserved From the Prior Baseline

## BRAND-001A1, BRAND-001A2, and BRAND-001A1R1 Design QA

**Source visual truth**

- `docs/assets/emorapy-brand-homepage-deferred-target-v1.png`
- Source pixels: `867 x 1814`.
- Role: selected Brand Homepage visual direction, not an exact Product Entry
  wireframe and not production-asset authority.

**Rendered implementation**

- Route: `/start` from the local production build.
- Desktop screenshot:
  `output/brand-entry/product-entry-desktop-1440x900-v2.png`.
- Mobile viewport screenshot:
  `output/brand-entry/product-entry-mobile-viewport-390x844.png`.
- Desktop implementation pixels: `1440 x 1394`; CSS viewport:
  `1440 x 900`; device scale factor: `1`.
- Mobile implementation pixels: `390 x 844`; CSS viewport: `390 x 844`;
  device scale factor: `1`.
- State: anonymous deterministic fictional preview with Maya and Daniel entry
  actions.

**Comparison evidence**

- Full-view comparison:
  `output/brand-entry/product-entry-source-comparison-v2.png`.
- The comparison places the `867 x 1814` source at `600 px` wide and the
  `1440 x 1394` implementation at `800 px` wide on one neutral canvas. It is a
  visual-language comparison because the source depicts the longer Brand
  Homepage while A1 owns the shorter Product Entry.
- Focused-region comparison uses the desktop first fold and the separate
  `390 x 844` mobile viewport capture. No additional crop was needed because
  the heading, access panel, actions, spacing, and wrapping remain readable in
  those captures.

## Findings

- Fonts and typography: passed after one correction. The first implementation
  used a Newsreader hero that drifted from the source's strong sans-serif
  hierarchy. The corrected implementation uses Source Sans 3 at weight `750`
  for the primary heading and `720` for the path heading, while Newsreader is
  retained only for restrained editorial accents and access-panel hierarchy.
- Spacing and layout rhythm: passed. The desktop composition preserves the
  source's generous paper field, left-led narrative, clear action region, thin
  dividers, and restrained section density. The mobile first fold preserves the
  heading, warning copy, and first action without overlap or horizontal
  overflow.
- Colors and visual tokens: passed. Paper, ink, coral, blue, and warm-neutral
  surfaces map to the frozen palette with accessible darker action and text
  derivatives.
- Image quality and asset fidelity: passed for the A1 boundary. A1 deliberately
  includes no illustration or decorative image asset because production asset
  generation belongs to A2. The implementation does not replace source imagery
  with CSS art, inline SVG, emoji, placeholder art, or gradients.
- Copy and content: passed. The rendered Product Entry uses the frozen A1
  heading, warning, four boundaries, three suggested moments, and non-clinical
  footer. It does not repeat the longer market narrative or claim production
  availability.
- Responsive and accessibility behavior: passed in focused automation and
  browser inspection at `1440 x 900`, `390 x 844`, `320 x 800`, reduced motion,
  and 200% root text sizing. Automated serious/critical Axe findings were zero.
- States and interaction: passed. Maya entry reached `/home`, the current
  deterministic session read back at `/start`, and session termination returned
  to the preserved root compatibility surface. Caller-controlled `returnTo`
  did not influence the destination. Browser console errors were zero.

## Comparison History

1. Initial desktop capture:
   `output/brand-entry/product-entry-desktop-1440x900.png`.
   - P2: the large serif hero did not match the selected source's bold,
     approachable sans-serif hierarchy.
   - Fix: changed the Product Entry hero and path heading to the existing
     Source Sans 3 family with source-aligned optical weights and spacing.
2. Post-fix desktop capture:
   `output/brand-entry/product-entry-desktop-1440x900-v2.png`.
   - The typography mismatch is closed.
   - No actionable P0, P1, or P2 finding remains.

## Open Questions

- None for A1. Illustration production, Product Proof, metadata, and the public
  Brand Homepage remain separately gated A2/A3 work.

## Implementation Checklist

- [x] Preserve the selected brand typography, palette, and editorial spacing.
- [x] Keep the Product Entry shorter and more operational than the Brand
      Homepage.
- [x] Keep the real Maya/Daniel entry actions functional.
- [x] Verify desktop and narrow-mobile layout, text enlargement, accessibility,
      and console state.
- [x] Avoid production assets or fake asset substitutes in A1.

## Follow-up Polish

- No P3 follow-up is required before A1 local closure. A2 owns the intentional
  illustration and public-homepage expansion.

A1 result: passed

---

## BRAND-001A2 Public Brand Homepage Design QA

**Source visual truth**

- `docs/assets/emorapy-brand-homepage-deferred-target-v1.png`
- Source pixels: `867 x 1814`.
- State: selected desktop Homepage direction with editorial watercolor scenes,
  warm paper, black sans-serif hierarchy, restrained serif support copy, and a
  coral/blue/lavender/citron palette.

**Rendered implementation**

- Route: `/` from the local production build.
- Desktop section captures:
  `output/brand-homepage/qa-hero-867.png`,
  `output/brand-homepage/qa-barriers-867.png`,
  `output/brand-homepage/qa-journey-867.png`,
  `output/brand-homepage/qa-mission-867.png`,
  `output/brand-homepage/qa-products-867.png`, and
  `output/brand-homepage/qa-principles-867.png`.
- Narrow-mobile capture:
  `output/brand-homepage/qa-hero-mobile-390.png`.
- Browser qualification viewports: `1440 x 900`, `1024 x 768`, `768 x 900`,
  `390 x 844`, and `320 x 800`.

**Comparison evidence**

- The exact source and the implementation section captures were reviewed in
  the same visual comparison inputs.
- The in-app browser's continuous full-page capture was not used as evidence
  because it produced tiled or clipped output. Section-level viewport captures
  preserve the real rendered pixels and cover every narrative group.
- The local production browser lane independently verifies the complete route,
  all nine rendered images, section destinations, narrow layouts, and enlarged
  text behavior.

## A2 Findings

- Visual hierarchy: passed. The implementation preserves the source's strong
  left-led Hero, bold sans-serif headings, warm editorial whitespace, thin
  rules, rounded actions, and restrained serif narrative accents.
- Asset fidelity: passed. Seven bounded narrative groups were implemented with
  text-free production WebP illustrations; two fictional Product captures add
  current product proof without replacing the narrative asset groups.
- Hero composition: passed after correcting the image focal point and compacting
  the first-fold height. Desktop and mobile use separate generated compositions.
- Responsive behavior: passed. The journey, barrier, product, trust, proof, and
  footer regions reflow without body-level horizontal overflow at every required
  viewport and at 200% root text sizing.
- Accessibility: passed after darkening the coral semantic label color from the
  first `4.38:1` candidate. Serious and critical Axe findings are zero.
- Runtime asset admission: passed after moving public images from `/brand/home`
  to `/brand-assets`, which avoids a repository-validator false positive while
  preserving the rendered composition.
- Interaction: passed. Navigation reaches the exact in-page sections;
  `Explore EMORAPY` reaches `/start`; `Meet Ally` reaches the truthful in-page
  product status; the protected product journey continues to use `/start`.
- Claim safety: passed. Product proof is labeled fictional, Ally remains `In
  development`, and no clinical, guaranteed-repair, production-readiness, or
  hidden-sharing claim was introduced.

## A2 Verification

- Repository validation, sensitive scan, dependency gate, formatting, lint,
  typecheck, ingress, unit/contract (`719`), evaluation (`316`), integration
  (`423`), migration drift, production build, and client-bundle inspection
  passed under Node 24, PostgreSQL 18, fake model, and empty provider use.
- The fresh final Product browser lane passed `58/58`, including the Homepage,
  Product Entry, accessibility, Private, Shared, lifecycle, safety, and
  two-principal regressions.
- No OpenAI/provider call, deployment, domain change, commit, push, or real-user
  processing was performed.

## Open Questions

- None for A2 local implementation. A3 still owns integrated release-candidate
  proof receipts, final social-preview treatment, and hosted/release evidence.

final result: passed

---

## BRAND-001A1R4 Product Entry UX Closure Design QA

**Current source result**

- `/start` preserves the accepted universal Product Entry and contains no
  named synthetic-account selector.
- Local/test `Sign in` and `Create account` now hand off with distinct,
  allowlisted intents. The internal harness explicitly states that real account
  creation is unavailable in that profile and that no email, password, or real
  account is created.
- The Product Entry has content-safe loading and error-recovery surfaces,
  visible keyboard focus, reduced-motion handling, and stacked narrow-layout
  recovery actions.
- Clerk remains the only real sign-in and registration UI. Successful Clerk
  authentication and an existing local synthetic session still continue to
  `/home`; no caller-controlled return path was introduced.

**Executed evidence**

- Node `24.14.0` lint, typecheck, and production build passed.
- Focused proxy contract coverage passed `5/5`.
- The production server returned `200` for `/start`, local sign-in intent, and
  local create-account intent. Server-rendered source contained both distinct
  entry destinations and the correct content-safe intent copy.
- Focused changed-file formatting, `git diff --check`, and the English-only
  artifact scan passed.

**Browser and owner evidence**

- The Product Owner manually refreshed the local production page and accepted
  the current result on 2026-08-07.
- Read-only in-app browser inspection then confirmed the real `/start` DOM, the
  complete universal copy, both distinct account-intent links, visible action
  bounds, and no horizontal overflow at the inspected `2018 x 999` viewport.
- The same browser followed `Create account` to the content-safe local-only
  account-creation explanation, returned through the EMORAPY link, and followed
  `Sign in` to the distinct internal test-sign-in state. Neither handoff created
  a principal or exposed a named account on `/start`.
- No new mobile screenshot, direct keyboard traversal, hosted Clerk operation,
  or real-user authentication is claimed by R4. The responsive CSS, reduced-
  motion contract, Node 24 production build, and existing focused browser
  assertions remain the bounded local evidence for those surfaces pending A3.

final result: passed_with_bounded_hosted_and_mobile_claims

---

## BRAND-001A1R2 Universal Product Entry Correction Design QA

**Decision correction**

- `/start` is the common Product Entry for every user, not a reviewer console.
- Maya and Daniel remain illustration subjects, but neither is a selectable
  identity on the public entry surface.
- Demo access is delivered as two separate prepared accounts outside the
  product UI. The deterministic chooser remains only at the environment-gated
  `/local/session` test harness.

**Rendered evidence**

- Universal Product Entry full-page capture:
  `output/brand-entry/product-entry-universal-auth-a1r2.png`.
- First-fold capture:
  `output/brand-entry/product-entry-universal-auth-viewport-a1r2.png`.
- Owner reference and current first-fold comparison:
  `output/brand-entry/product-entry-reference-comparison-a1r2.png`.

### Findings

- Identity semantics: passed. The Product Entry exposes only `Sign in` and
  `Create account`; the DOM contains no Maya or Daniel account controls.
- Visual continuity: passed. The approved watercolor artwork, editorial
  heading, coral/blue balance, boundary strip, and product path remain intact.
- Crop correction: passed in the current desktop first fold. Both participant
  heads and the complete guide are visible; the action controls do not cover
  either face.
- Interaction: passed in the local verification profile. `Sign in` leaves the
  Product Entry for the explicit internal harness; selecting Maya entered
  `/home` as Maya, and ending the session returned to the public surface.
- Architecture boundary: passed locally. `/local/session` returns only for the
  deterministic adapter in local/test environments; hosted human access
  remains the Clerk branch.
- Static checks: passed. Five focused unit files passed 13 tests; lint,
  typecheck, focused formatting, and `git diff --check` passed.

### Claim limit

- This is local, uncommitted source evidence. It does not prove hosted Clerk
  rendering, public self-registration readiness, deployment, real-user data
  processing, or production release.

final result: passed

---

## BRAND-001A1R3 Product Entry Layout Correction Design QA

**Owner-reported defect**

- The Product Owner rejected the R2 first-fold composition because the heading,
  welcome card, two oversized actions, explanatory strip, and illustration
  occupied unrelated visual positions.
- Evidence of the rejected state: the owner-provided 2026-08-06 22:58 desktop
  screenshot.

**Correction**

- Replaced the public entry's absolute-positioned access overlay with a stable
  two-column desktop composition.
- The left column now owns the complete heading, explanation, account access,
  and authority note; the right column owns the complete watercolor artwork.
- Sign-in and account creation are compact, aligned actions rather than
  participant-like floating cards.
- The internal deterministic-session chooser retains its separate layout and
  remains outside `/start`.

**Evidence**

- Current browser capture:
  `output/brand-entry/product-entry-universal-layout-a1r3.png`.
- Selected reference, rejected R2 state, and current R3 state in one visual:
  `output/brand-entry/product-entry-layout-comparison-a1r3.png`.
- At the inspected `1707 x 998` viewport, the heading, illustration, and actions
  have separate non-overlapping bounds; both actions are within the first fold
  and the document has no horizontal overflow.
- Focused formatting, lint, typecheck, five unit files with 13 tests, diff
  checks, and the Node 24 production build passed.

### Claim limit

- The current desktop browser state passed visual comparison. The in-app
  browser's temporary mobile viewport override rendered at an invalid scale and
  was reset, so this record does not claim a fresh mobile-pixel comparison.
- No commit, push, deployment, hosted Clerk verification, or production release
  occurred.

final result: passed

---

## BRAND-001A1R1 Product Entry Visual Refinement Design QA

**Source visual truth**

- Owner-selected upper composition:
  `output/brand-entry/product-entry-selected-hero-reference-a1r1.png`.
- Upper source pixels: `1485 x 811`; density: `72 ppi`.
- Upper source SHA-256:
  `efd053d9c782d8bdc71fedc2118070fd946247736aed6fabfbc29c69dbbf27a8`.
- Owner-selected lower composition:
  `output/brand-entry/product-entry-selected-boundary-reference-a1r1.png`.
- Lower source pixels: `1474 x 231`; density: `72 ppi`.
- Lower source SHA-256:
  `47fac07d808cd2df2148c14dc4923b8bd173a63a39b551224851bfae16868e74`.
- State: anonymous deterministic fictional preview with Maya and Daniel as
  equal participants. The source's cost, scheduling, and care-access wording is
  visual placeholder material, not production-copy authority.

**Rendered implementation**

- Route: `/start` from the local browser render. The same final source then
  passed the Node 24 production build and focused production-server browser
  lane.
- Latest source-sized desktop screenshot:
  `output/brand-entry/product-entry-desktop-1485x811-layout-r4.png`.
- Boundary-region screenshot:
  `output/brand-entry/product-entry-boundaries-1487x900-a1r1.png`.
- Latest mobile screenshot:
  `output/brand-entry/product-entry-mobile-390x844-layout-r4.png`.
- Desktop implementation pixels and CSS viewport: `1485 x 811`; device scale
  factor: `1`.
- Mobile implementation pixels and CSS viewport: `390 x 844`; device scale
  factor: `1`.
- New boundary artwork: `1600 x 640`, `55,316 bytes`, text-free WebP.

**Combined comparison evidence**

- Latest upper source and rendered first-fold comparison:
  `output/brand-entry/product-entry-hero-comparison-layout-r4.png`.
- Lower source and rendered boundary-strip comparison:
  `output/brand-entry/product-entry-boundary-comparison-a1r1.png`.
- Each comparison places the exact owner-selected source and the final browser
  pixels in the same visual input. The latest upper comparison is normalized
  to the source's exact `1485 x 811` pixels. The lower comparison uses the full
  source strip and the rendered illustration-plus-semantic-copy region at the
  same width.

### Findings

- Layout and hierarchy: passed after owner-review correction. The heading and
  explanatory copy now finish before the visual stage begins. The source-sized
  `1485 x 811` state shows the complete Maya and Daniel action lanes, centered
  guide artwork, and the next section edge without collision. The heading is
  three lines on desktop and four lines on mobile.
- Spacing and responsiveness: passed after correction. The final desktop stage
  uses dedicated outer participant lanes and a narrower centered artwork plane
  rather than placing every element on one full-bleed plane. Compact desktop
  height states keep the primary actions inside `720` and `811` pixel folds.
  The mobile Maya action remains inside the supported `390 x 844` first fold;
  `scrollWidth == innerWidth` at every inspected state.
- Typography and color: passed. The bold Source Sans 3 heading, restrained
  Newsreader participant/boundary accents, warm paper, and source-aligned coral
  and blue names, avatars, and action labels preserve the selected hierarchy
  without rasterizing UI text.
- Image fidelity and quality: passed. The existing approved Maya/Daniel/guide
  artwork anchors the upper composition. The new lower artwork preserves the
  four selected visual groups without embedding incorrect source copy, CSS art,
  custom SVG substitutes, emoji, or placeholder boxes. The two runtime images
  total `117,222 bytes`.
- Copy and claim safety: passed. The final HTML retains the frozen fictional
  preview warning, separate-account rule, private-by-default rule, explicit
  sharing rule, visible AI authority, suggested path, and non-clinical footer.
- States and interaction: passed. Both participant actions remain semantic
  buttons. Maya entered `/home`; the server-resolved principal read back as
  Maya; ending the fictional session cleared the state and returned to the
  public surface. Caller-controlled return paths remain denied by focused
  coverage.
- Accessibility: passed. Keyboard skip-link behavior, serious/critical Axe,
  reduced motion, narrow-first-fold action reachability, 200% root text sizing,
  and horizontal-overflow checks passed in the focused browser lane.
- Browser runtime: passed within the recorded claim boundary. The owner-review
  layout was captured in the local browser, then the same source passed the
  production build and `5/5` focused production-server browser cases. The
  in-app browser blocked the final reload after the server swap, so this report
  does not claim a second production-mode visual capture for the latest polish.

### Comparison History

1. Initial A1R1 desktop and mobile pass:
   - P1: the large heading wrapped to five lines and displaced the first
     participant action beyond the narrow supported first fold.
   - Fix: reduced the responsive heading scale and compacted the mobile artwork
     and access-panel spacing.
2. Initial participant-lane pass:
   - P2: the Daniel action inherited an absolute `width: 100%` and overflowed
     the right lane.
   - Fix: constrained the desktop action grid with symmetric fixed lanes and
     restored fluid columns below `900 px`.
3. Initial overlay pass:
   - P2: the session-boundary line collided with the Maya panel.
   - Fix: moved the boundary label above the panel and verified both clean and
     current-session states.
4. First production-build comparison:
   - No automated or functional blocker remained, but the later Product Owner
     review correctly reopened visual hierarchy.
5. Owner-review layout correction:
   - P1: the heading, explanatory copy, full-width artwork, access explanation,
     and participant cards occupied one crowded visual plane. At tall/wide
     browser sizes this also created weak outer-space balance; at the source
     `811 px` height the actions fell too close to or below the first fold.
   - Fix: widened the bounded canvas, separated the heading from the stage,
     narrowed and centered the artwork, placed Maya and Daniel in symmetric
     outer lanes, added height-aware desktop compaction, and strengthened coral
     and blue participant hierarchy.
   - Post-fix evidence:
     `output/brand-entry/product-entry-hero-comparison-layout-r4.png` and
     `output/brand-entry/product-entry-mobile-390x844-layout-r4.png`.
   - No actionable P0, P1, or P2 finding remains.
6. Owner-review crop follow-up:
   - P1: the cover framing biased both runtime images too far downward and
     could cut upper subject detail at wide viewport ratios.
   - Fix: moved the hero and boundary focal positions upward without replacing
     the approved assets or changing the access-state layout.
   - Post-fix evidence:
     `output/brand-entry/product-entry-desktop-1485x811-cropfix-r5.png` and
     `output/brand-entry/product-entry-hero-comparison-cropfix-r5.png`.
   - The source-sized browser render keeps both participant heads visible and
     the production build serves the corrected focal-position CSS.

### Open Questions

- None for the bounded A1R1 visual refinement. Hosted Clerk state and release
  qualification remain later A3/release evidence, not design-QA defects.

final result: passed

---

## BRAND-001A3 Integrated Local Release Qualification

The accepted Brand Homepage and universal Product Entry now pass one integrated
local release-candidate lane:

- the public root is statically rendered and its source graph contains no
  Clerk, session-cookie, or principal authority;
- Clerk is scoped to the Product Entry and authenticated sign-out controls;
- the exact runtime image family is frozen by file name, byte count, SHA-256,
  and transfer budget;
- canonical, Open Graph, and Twitter metadata read back against the reviewed
  Hero family;
- the Product Entry contrast defect found at `3.91:1` is corrected, and the
  complete focused Brand/Entry accessibility lane passes `8/8`;
- the complete Node 24, fresh PostgreSQL 18, fake-model, empty-provider Product
  aggregate passes `722` unit/contract, `316` evaluation, `423` integration,
  production build, `47` bundle, and `58` Chromium cases.

No new visual direction, generated runtime asset, product claim, identity
authority, provider call, deployment, domain mutation, or publication entered
A3. Exact Git/CI and hosted Clerk/release verification remain separate.

A3 local result: passed
