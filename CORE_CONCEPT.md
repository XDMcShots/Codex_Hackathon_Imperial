# Core Concept: Thai Food-First Health Planning

**Status:** Draft 0.3 — diabetes-focused prototype direction added; open decisions are listed at the end.
**Language:** English for the project team. The product must support Thai users and Thai food names.
**Product name:** To be decided.

## 1. Product concept

Help people in Thailand make food choices and meal plans that fit the goals they choose, their health context, and practical constraints. The app uses Thai food and Thai traditional medicine knowledge as relevant context, while checking known food, herb, and medicine conflicts before presenting a plan.

**Prototype focus:** food-first support for people living with diabetes in Thailand. The exact first cohort (for example, type 1 or type 2 diabetes, age range, and medication context) remains to be selected with clinical reviewers before diabetes-specific safety rules are implemented.

**Differentiation hypothesis:** help people put a clinician-agreed food goal into practice in their real Thai food environment. At the moment of choosing a meal, offer feasible adjustments to the food they already eat, explain them plainly, and let the person record what got in the way (such as cost, work schedule, portion uncertainty, or family/social meals). With the person's control and consent, turn those barriers into a useful follow-up conversation with their care team. Treat this as a hypothesis to test with people with diabetes and health professionals, not a proven market gap.

The app has two distinct experiences:

- **Public experience:** simple, guided, non-technical and focused on the user's own food plan.
- **Health professional experience:** a separate workspace for qualified staff to review relevant information, inspect evidence, and support a person's plan. The professional roles and exact capabilities remain to be defined.

The product is food-first. It supports nutrition planning and safety screening; it is not intended to diagnose disease or replace a clinician's judgement.

## 2. Product goals

1. Turn a user's chosen goal and health context into understandable food and meal suggestions.
2. Let people choose their own goals rather than imposing one default definition of healthy eating.
3. Respect hard constraints before ranking meals, including health restrictions, religion, allergies, swallowing ability, and known food/medicine interactions.
4. Make Thai food, seasonal context, regional food culture, and Thai traditional medicine concepts available where the user wants them.
5. Give users and professionals a clear explanation of why a food is suggested, filtered out, or flagged for review.
6. Keep personal and health data private through data minimisation, strict role-based access, and secure handling across the full data lifecycle.

## 3. Intended users and experiences

### Public experience

For the first prototype, focus the public experience on people living with diabetes in Thailand. Keep the flow understandable and non-judgmental, with plain language, progressive disclosure, familiar Thai food names, and clear next steps. The diabetes type, age range, and medication context must be agreed with clinical reviewers before safety rules are implemented. A user should be able to complete the basic flow without understanding nutrition terminology or Thai traditional medicine theory.

### Professional experience

Designed as a separate interface for health professionals. It should support more detailed evidence and context review than the public interface. A professional must only access a person's data when authorised, and only within an assigned role and purpose.

The intended professional audience includes medical and health professionals across both conventional and Thai traditional medicine. The interface should adapt to a verified professional's role; it should not grant every professional the same access by default.

**Open decisions:** which professional roles launch first, how credentials are verified, and whether each role can view, edit, approve, or message about a plan.

## 4. Core user flow

1. **Choose an experience:** public user or authorised professional.
2. **Choose a goal:** for example, balanced meals, a stated nutrition goal, or a clinician-supported plan. The final goal list needs user and expert review.
3. **Add health context:** support health conditions, medicines, allergies, dietary restrictions, swallowing needs, and lab information as planning inputs when relevant. Make clear which fields are optional and why the app is asking for them; no user should have to provide every health detail just to explore food ideas.
4. **Set preferences:** cuisine, region, season, budget, cooking time, ingredients to include or avoid, and whether the user wants Thai traditional medicine concepts included.
5. **Apply safety constraints first:** remove or flag options that conflict with a hard constraint. If the data is unclear, ask a question or show “not enough information” instead of guessing.
6. **Create a draft food plan:** rank remaining options against the user's goal and preferences, then explain the reason for each suggestion in everyday language.
7. **Review and act:** show recipes, portions, alternatives, a shopping list, evidence details, and when to ask a pharmacist or other professional.
8. **Save, share, or delete:** the user controls whether the plan and health context are stored or shared.

## 5. Recommendation model

Separate **hard safety filters** from **soft preferences**.

### Hard filters and review flags

- Food allergies and confirmed intolerances.
- Religious or ethical restrictions selected by the user.
- Swallowing or texture restrictions supplied by the user or care team; do not infer a safe texture level.
- Clinically relevant food–medicine or herb–medicine interactions supported by reviewed evidence.
- Health restrictions or nutrient limits explicitly entered by the user or supplied by an authorised professional, including relevant lab results when the user chooses to provide them.
- Missing or ambiguous information that could change the safety decision.

### Soft preferences and ranking

- User-selected food or health goals.
- Taste, familiar dishes, regional food culture, season, budget, availability, and preparation effort.
- Optional Thai traditional medicine context, including constitution and seasonal ideas, clearly labelled as that tradition's framework.

The system must not let a preference override a hard safety constraint. When an interaction result is uncertain, present the evidence grade and a safe next step rather than silently declaring the combination safe or unsafe.

### Diabetes prototype guardrails

- Treat diabetes nutrition advice as individualised; do not prescribe a universal carbohydrate, calorie, or weight-loss target. Use only clinician-reviewed rules and clearly identified nutrition data.
- Ask for diabetes type and medication context only if the chosen flow needs them to assess safety. Do not infer medication timing, insulin doses, glucose targets, or a diagnosis from food logs.
- Do not recommend changing medicines or insulin. Flag situations where food timing or medication can affect safety for discussion with the user's care team.
- Keep the first prototype to meal choice, understandable nutrition context, and practical alternatives. Do not build glucose prediction, insulin dosing, or automated treatment adjustment.

### Differentiation to test

The initial product hypothesis is a **real-life follow-through companion**, not another meal-plan generator: connect a person's care-team-agreed food goal to the Thai meal in front of them, including familiar regional vegetables and culinary herbs where data supports them; offer realistic adjustments; and learn which everyday barriers made the plan hard to follow. With consent, show the person and their care team a non-judgmental summary they can use to adapt the plan together. The app should support the person, not score or shame their adherence. The optional Thai traditional medicine context may add cultural relevance later, but is not the core differentiator until the correct constitution and food guidance sources have been identified and reviewed.

## 6. Thai context and evidence

- The product should work in Thai: Thai-language UI, Thai food names, common spellings and aliases, local units, and Thai-relevant ingredients.
- Include regional edible plants—local vegetables and culinary herbs—as food options where there is reliable identification and source data. Record the local and scientific names, edible part, customary preparation, regional provenance, and nutrition evidence when available. Do not assume a plant is available in every region or season.
- Distinguish ordinary culinary use from medicinal use, supplements, and concentrated extracts. Do not turn traditional use, laboratory findings, or animal studies into claims that a plant treats diabetes; any food–medicine safety flag needs its own evidence and professional review.
- Users may opt into food suggestions informed by constitution, season, and region. These relationships must show their source and be labelled as traditional knowledge or research evidence, not blended together as if they were the same kind of evidence.
- The [Siriraj Center of Applied Thai Traditional Medicine guide on birth-origin elements](https://si.mahidol.ac.th/th/department/thaimed/admin/journal_files/10_29_lg3rf5.pdf) cites the *Prathom Chinda* scripture and provides a month-conversion table. It supports a **ธาตุกำเนิด (birth-origin element)** example only. It does not, by itself, establish how to assess **ธาตุเจ้าเรือน (constitution)** or how to map a constitution to food recommendations. Keep these concepts separate; use the birth-origin rule only as an explicitly labelled, optional demo pending professional review.
- Ask only for the birth month needed by that demo rule; do not collect a full birth date, conception date, or year. Do not automate constitutional characteristics or constitution-based food recommendations until the relevant Department of Applied Thai Traditional Medicine source and method are identified and reviewed by a qualified professional.
- Regional dishes and ingredients should retain their province/region provenance where available. Do not invent seasonal availability or constitution links when a source does not provide them.
- Ingredient and recipe suggestions should also respect evidence-based nutrition and safety constraints. Traditional context does not override allergy, medicine-interaction, or clinician-provided restrictions.
- The initial research and sample data are documented in [PROTOTYPE_RESEARCH.md](PROTOTYPE_RESEARCH.md) and [sample_dataset.json](sample_dataset.json). They are research/demo material, not a production-ready clinical knowledge base.

## 7. Privacy and security by design

### Data sensitivity

Potentially sensitive information includes health conditions, medicines, allergies, lab results, swallowing needs, and religious or philosophical beliefs. Thailand's Personal Data Protection Act lists health data and religious or philosophical beliefs among sensitive personal data. The production design must receive Thai privacy/legal review and establish an appropriate lawful basis and consent flow before collecting or sharing such data. See the [Thai PDPA, Section 26 (English translation hosted by MDES)](https://mdes.go.th/law/detail/3577-Personal-Data-Protection-Act-B-E--2562--2019).

To respect dietary practice with less personal data, ask users for the food rule they want applied (for example, halal, vegetarian, or fasting-friendly) instead of asking for or storing their religion when the religious identity itself is not needed. Keep the selected dietary rule private and user-controlled.

### Required product principles

1. **Collect the minimum:** ask only for data needed for the user's selected goal; make optional inputs visibly optional.
2. **Explain each use:** tell people what is collected, why, who can see it, how long it is kept, and how to withdraw sharing or request deletion.
3. **Default to private:** a professional cannot see a person's account unless the person grants access or a separately defined, lawful care relationship authorises it.
4. **Separate roles and records:** enforce access checks on the server for every read and write; use least privilege and record professional access.
5. **Protect data in transit and at rest:** use current, platform-supported encryption and secure key storage; do not invent custom cryptography.
6. **Prevent accidental copies:** do not put health data in analytics, crash reports, push-notification text, debug logs, URLs, or unapproved third-party AI/service requests.
7. **Control local exposure:** avoid storing sensitive data on the device unless needed; protect any local data, cached screens, backups, and session tokens.
8. **Provide user control:** support access review, export, deletion, and revocation of professional sharing, subject to a reviewed retention policy.
9. **Use synthetic data in prototypes:** never use real patient, medication, or lab data in a hackathon demo or unapproved test environment.
10. **Plan for incidents:** define ownership, monitoring, response steps, and any legally required notification process before a real-user pilot.
11. **Avoid unnecessary sensitive inferences:** do not infer or retain a user's religion, diagnosis, or health status from a selected food rule or meal choice.

These are design requirements, not a guarantee that data can never leak. Security must be validated against a threat model and an appropriate verification standard. For a mobile app, use the current [OWASP MASVS](https://mas.owasp.org/MASVS/) controls for storage, cryptography, authentication, network communication, and privacy; OWASP also advises minimising personal data and protecting sensitive data from logs, caches, and notifications ([Mobile Application Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Mobile_Application_Security_Cheat_Sheet.html), [ASVS logging guidance](https://github.com/OWASP/ASVS/blob/master/5.0/en/0x25-V16-Security-Logging-and-Error-Handling.md)).

### Prototype security boundary

- The first prototype should use the repository's `sample_dataset.json` and synthetic user profiles only. Do not enter or connect real personal or health data.
- Do not connect real health records, lab systems, pharmacy systems, or third-party AI services until data flows, permissions, contracts, and security controls have been reviewed.
- Decide explicitly whether the prototype stores anything. A no-account, session-only demo is preferred until there is a clear need for persistent profiles.
- Before any pilot with real users, complete a threat model, access-control design, data-retention plan, security review, and privacy/legal review.

## 8. Out of scope until explicitly agreed

- Diagnosing disease or explaining a lab value as a diagnosis.
- Telling users to start, stop, or change a prescribed medicine.
- Treating Thai traditional medicine theory as a clinically validated diagnosis or universal diet rule.
- Personalised gut-microbiome treatment claims based only on population studies or computational models.
- Automatically prescribing supplements or medicinal herb doses.
- Sharing user health information with a professional, family member, AI model, or external service without an explicit, documented basis and user-facing disclosure.

## 9. Success measures to define

- Users can state why a meal was suggested and which constraints were applied.
- Users can finish the planning flow without interpreting medical terminology.
- High-risk or uncertain combinations are consistently surfaced for review rather than missed or overclaimed.
- Professionals can review evidence and only see records they are authorised to access.
- The prototype contains no real personal or health data; security checks find no sensitive-data leakage through logs, analytics, notifications, or unauthorised access paths.
- Nutrition quality, clinical safety, cultural fit, and user comprehension are evaluated separately.

Numerical targets and evaluation methods remain to be agreed with the team.

## 10. Decisions needed before prototype scope is final

1. **Professional roles and permissions:** Which professions use the staff interface, and can they view, edit, approve, or share a plan?
2. **Health inputs for v1:** The current concept supports conditions, medicines, allergies, dietary restrictions, swallowing needs, and lab information when relevant. Which are mandatory versus optional for each planning goal?
3. **Account and storage model:** Should a public user be able to plan without an account? If a profile is saved, where and for how long should it be kept? Should professional sharing be invite-only?
4. **Diabetes cohort and scope:** The prototype focus is now diabetes. Which first cohort should be used (type 1 or type 2, age range, medication context), and which medical situations should receive clinician-only guidance or be excluded from automated suggestions (for example, pregnancy, kidney disease, or eating disorders)?
5. **Thai traditional medicine controls:** The Siriraj guide supports only a candidate birth-origin element demo. Identify the Department of Applied Thai Traditional Medicine source and method for assessing ธาตุเจ้าเรือน and relating it to food; have a qualified professional review both methods before implementation.
6. **Regional and seasonal scope:** Which regions/provinces should be represented first, and should the app use official season labels, local harvest calendars, or both?
7. **Platform and language:** Is the first prototype mobile web, native mobile, or another format? Should Thai be the default UI language, with English available for the team and users?
8. **Professional validation and privacy owner:** Who can review food/medicine safety content, and who on the project team will own privacy and security decisions?
9. **Differentiation validation:** Test whether people with diabetes and clinicians value meal-time decisions and practical Thai-food adjustments more than a food log or generic meal plan. Confirm the priority eating situations (home, street food, workplace canteen, or convenience store).

## 11. Research and security references

- [Thailand Personal Data Protection Act B.E. 2562 (2019), English translation, MDES](https://mdes.go.th/law/detail/3577-Personal-Data-Protection-Act-B-E--2562--2019)
- [OWASP Mobile Application Security Verification Standard](https://mas.owasp.org/MASVS/)
- [OWASP Mobile Application Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Mobile_Application_Security_Cheat_Sheet.html)
- [OWASP ASVS: Security Logging and Error Handling](https://github.com/OWASP/ASVS/blob/master/5.0/en/0x25-V16-Security-Logging-and-Error-Handling.md)
