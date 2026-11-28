# Therapist Handoff

This Mental Support feature prepares an editable brief for a signed-in user to download or print and share themselves. The [historical data fulfillment design](資料履行的技術邊界.md) distinguishes a scoped preview from account-wide data access and fulfillment. This brief covers the sources listed below and makes no account-wide completeness or delivery claim.

## Consent and session

Opening the page resolves the session and displays the consent text. The explicit prepare action sends a same-origin POST with an affirmative choice, a versioned purpose and scope, the expected principal, and a proof bound to the current session. The server checks these before reading the sources and rechecks the session before returning the brief. The endpoint's HEAD method checks the session alone. Browsers use it when returning to the page or downloading and printing. The preview and edits live in page memory and are cleared when the page is left or the session check fails. Responses use private, no-store caching. Preparation adds no product activity events, provider calls, or persisted handoff records. Download and print create copies on the user's device at their request.

## Captured sources

- The owner's Markdown Profile, including Personal Interview notes the user approved and saved there, plus the current long-term Memory note and the owner's personal Markdown Case Briefs. The workspace's existing storage and ownership checks apply. Case Brief capture is bounded to 512 KiB of text.
- Committed messages written by the authenticated user in Personal Chat, including active and archived threads in the current namespace. The compiler uses the native transcript and thread-list read service, follows its signed older-page cursors, and skips messages marked withdrawn, ineligible, or of unknown eligibility. It rechecks the eligibility epoch of each thread whose text contributed to the brief and drops the Chat section if the read or recheck fails. Preparation can read up to 10 thread-list pages, 60 transcript pages plus eligibility rechecks, and 1 MiB of Chat message text. The document reports capture counts and any preparation bound or unreadable source. Chat dates are part of the editable text.
- The brief excludes relationship and Shared content, AI replies, provider metadata, and runtime internals. It presents saved source text and dated self-reported Chat entries without ranking clinical relevance or generating medical conclusions. The sources are read during preparation and may change independently. The browser displays exactly what was captured, then lets the user edit or redact the plain text.

Only the reviewed text is downloaded. The standalone HTML escapes all source and edit text, has no active elements or external dependencies, and includes print styles.
