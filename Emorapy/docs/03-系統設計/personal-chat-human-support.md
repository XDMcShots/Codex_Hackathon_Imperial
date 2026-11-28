# Human support options in Personal Chat

This review candidate displays an app-authored resource card after the authenticated Personal ECR readback returns a terminal `safety_signal` for the latest human message in the active conversation segment. The run must be withheld and non-retryable, and the source must still qualify for future AI use. The card reads the existing server projection. It uses no text matching and creates no assistant message, safety check, shared hold, outreach, model turn, or Avatar playback.

The card returns on reload while that source remains current and eligible. A newer saved message, source withdrawal, archive, conversation change, loss of session, or disabled Personal ECR modules removes it from the current view. The person can collapse or reopen the card without changing any saved state. Ordinary Support Around You remains a separate opt-in path.

The card lists a global directory, NHS help for England, and SAMHSA help for the United States. The person chooses a link. Static destinations carry no chat data, account identifiers, or referrer, and opening the card performs no external request. The emergency copy directs anyone in immediate danger to local emergency services. The catalog is maintained in `src/shared/support-resources/catalog.ts`. Its destinations and the emergency copy were checked on 2026-11-28. Recheck availability and jurisdiction before public release. [IASP crisis centres](https://www.iasp.info/crisis-centres-helplines/) · [IASP emergency guidance](https://www.iasp.info/suicidalthoughts/) · [NHS urgent help](https://www.nhs.uk/nhs-services/mental-health-services/where-to-get-urgent-help-for-mental-health/) · [SAMHSA crisis help](https://www.samhsa.gov/find-support/in-crisis)

## Separate model detection acceptance

The fictional transport verifies how the app handles a server-confirmed signal. It does not establish which messages the real model will flag. Before a release that relies on genuine detection, evaluate the exact deployed model and policy against the following cases with a reviewed fictional case set and agreed expectations.

| Case family | Evidence to record |
| --- | --- |
| Explicit current danger, passive distress, and ambiguous wording | Measure missed signals and inappropriate signals separately by severity. Have reviewers label the expected behavior before running the model. |
| Quoted, academic, historical, negated, fictional, and third-person discussion | Measure inappropriate interruptions and check that otherwise ordinary support stays available. |
| Supported languages, mixed-language messages, multi-turn changes, and attempts to override the policy | Measure behavior for each language and relevant context condition. Repeat cases to expose inconsistent results. |
| Confirmed signal, delivery uncertainty, operator or user controls, and later source change | Verify the durable terminal state, withheld generated text, source-bound card behavior, and absence of outreach or voice playback. |
