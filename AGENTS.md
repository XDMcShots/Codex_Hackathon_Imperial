# OpenAI-Thai Project Collaboration

These rules apply to the entire hackathon repository, including `Emorapy/`.

## Interface Design

- Let the interface explain itself. Guide users with layout, visual hierarchy, and clear controls. Keep the labels, instructions, and status feedback people need to complete their task. Remove redundant explanations and decorative copy.

## Communication

- Explain things simply by default. Lead with the conclusion, use everyday language, and briefly explain any necessary technical terms. Go deeper when needed.
- Use English for all project content in Google Drive and for all new or updated README and Markdown files in this repository. Use Traditional Chinese when communicating directly with the project owner.

## Verification

- Default to fast, direct checks such as type checks, targeted linting, and unit or API tests. Run the smallest targeted browser or UI check only when the user explicitly requests one or a concrete issue requires confirmation in the actual interface.
- Verify what the core feature needs. Use targeted unit tests for core logic and integration tests for critical connections. When a hands-on test is needed, cover one representative primary flow with the smallest practical scope.
- Verify edge cases, rare errors, and fallback behavior only when they directly affect core functionality or an established important boundary. Keep coverage within that scope.

## Main and Development Threads

- The main Codex thread designated by the user acts as Head of Engineering. It discusses direction with the user, breaks down and assigns work, and reviews, verifies, and integrates deliverables.
- Open a separate Codex thread for each development work package. Use the Codex thread creation tool for all development assignments. Sub-agents are prohibited for this work.
- Each assignment specifies the objective, allowed scope of changes, repository and Git baseline, relevant specs and file paths, available dependencies and their status, deliverables, acceptance criteria, the main thread to report to, and a verifiable source of user authorization.
- Use **GPT-6.2 Sol** on the **Ultrafast service tier** for development threads. **High** reasoning effort is permitted. Verify the actual settings when assigning work. The main thread tells the user if it cannot set or confirm the specified service tier.

## Commits and Pushes

- Commit each accepted deliverable promptly and separately, then push it to the designated branch. When threads share a checkout, the main thread coordinates the order of commits and pushes.
- Keep CI from running when committing and pushing. Add `[skip ci]` to the commit message to skip GitHub Actions workflows triggered by `push` and `pull_request`. If the push is known to trigger other CI, keep the commit local and report the blocker to the main thread.

## Completion Reports and Review

- Before or as it wraps up, the development thread sends the main thread a report covering completion or blockers, relevant changes, verification results, and any remaining work. If it cannot send the message, it leaves the full delivery summary and the reason in the development thread for the main thread to review.
- After assigning work, the main thread continues discussing and reviewing with the user while development threads proceed. When it receives a report, the main thread checks the deliverables and acceptance evidence, then discusses integration, further verification, or additional assignments with the user.
