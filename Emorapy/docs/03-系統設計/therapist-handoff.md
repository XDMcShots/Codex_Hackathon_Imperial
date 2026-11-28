# Therapist Handoff

This Mental Support feature prepares an editable brief for a signed-in user to download or print and share themselves. The [historical data fulfillment design](資料履行的技術邊界.md) distinguishes a scoped preview from account-wide data access and fulfillment. This brief covers the sources listed below and makes no account-wide completeness or delivery claim.

## Consent and session

Opening the page resolves the session and displays the consent text. The explicit prepare action sends a same-origin POST with an affirmative choice, a versioned purpose and scope, the expected principal, and a proof bound to the current session. The server checks these before reading the sources and rechecks the session before returning the brief. The endpoint's HEAD method checks the session alone. Browsers use it when returning to the page or downloading and printing. The preview and edits live in page memory and are cleared when the page is left or the session check fails. Responses use private, no-store caching. Preparation adds no product activity events, provider calls, or persisted handoff records. Download and print create copies on the user's device at their request.

## Captured sources

- The owner's Markdown Profile, including Personal Interview notes the user approved and saved there, plus the current long-term Memory note and the owner's personal Markdown Case Briefs. The workspace's existing storage and ownership checks apply. Case Brief capture is bounded to 512 KiB of text.
- Committed human-role messages from the account holder’s Personal Chat, including active and archived threads in the current namespace. Earlier Chat shortcuts used the same write path as typed messages, so those preset messages can appear in the brief alongside typed messages. The compiler uses the native transcript and thread-list read service, follows its signed older-page cursors, and skips messages marked withdrawn, ineligible, or of unknown eligibility. It rechecks the eligibility epoch of each thread whose text contributed to the brief and drops the Chat section if the read or recheck fails. Preparation can read up to 10 thread-list pages, 60 transcript pages plus eligibility rechecks, and 1 MiB of Chat message text. The document reports capture counts and any preparation bound or unreadable source. Chat dates are part of the editable text.
- The brief excludes relationship and Shared content, AI replies, provider metadata, and runtime internals. It presents saved source text and dated Chat excerpts without ranking clinical relevance or generating medical conclusions. The sources are read during preparation and may change independently. The browser presents the captured text for review, with optional editing and redaction before export.

The export uses the text currently shown in the preview. The standalone HTML escapes all source and edit text, has no active elements or external dependencies, and includes print styles.
