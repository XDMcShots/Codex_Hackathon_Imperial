# Personal Agent project foundation

We are building this project for the competition. It builds on the code from **EMORAPY**, another project from our team. We reuse its Personal Conversation Runtime and are redesigning the product and workflows for this competition. The existing documents serve as a reference for the original implementation and design.

## Where to start

1. [Core documentation index](docs/README.md)
2. [API routes and request and response contracts](docs/03-系統設計/API%20請求與回應邊界.md#personal-api-現有路由)
3. [Personal Agent technical overview](docs/03-系統設計/README.md#personal-agent-技術入口)

## Documentation and evidence

Each individual contract has one primary owner per scope and baseline. Sections `01`–`03` own the product, business, and technical contracts respectively. Links to indexes, templates, tests, generated views, or dated evidence leave specification ownership with the primary source.

The `draft`, `current`, and `superseded` labels describe a document's lifecycle. Approval, implementation, deployment, and user acceptance each require their own evidence. Code, tests, decisions, and observations can disagree. Assess each conclusion against its source, scope, revision, and observed behavior. Mark unresolved conclusions `unknown` or `pending`.

## Engineering and operations

[package.json](package.json) defines the local commands and version requirements. [.env.example](.env.example) lists the environment variables. Run the app with this project's own configuration. This copy removes the original EMORAPY Railway deployment entry points and remote development launchers. Assess results against this project's configuration, source code, and verification results.

### Local Personal Chat prototype

Run from this app directory with Node 24, pnpm 10.34.5, and a local Docker instance with the `postgres:18-alpine` image available. Use a checkout without `.env`, `.env.local`, `.env.development`, or `.env.development.local` in the app directory.

```sh
pnpm prototype:personal
```

The command runs one local smoke check using fictional accounts. It verifies dashboard access, saves and reads back a To-do item, and confirms that ECR completes the turn, publishes the reply, and lets the owner read it back. Signed-out requests and requests from the other account are rejected. After the check passes, open the `localhost` URL printed in the terminal, select **Try the demo**, then select **Open demo dashboard** to reach `/dashboard`. Choose **Chat Room** when you want to start a chat. The demo offers one sign-in. The second fictional account is used for the access and storage checks. Use fictional data only. Each launch starts To-do and Memory in a fresh private temporary directory. The OpenClaw harness executes the turn, and the local test provider returns a fixed reply. Each launch supports three generation requests, including the startup check. Press `Ctrl+C` to stop the app and its temporary database. Run `pnpm prototype:personal --check` to stop automatically after verification.

With the approved OpenAI project and Anam development credentials, run `pnpm prototype:personal --avatar-live --openai-live` for interactive fictional Chat. OpenAI token counting and reply generation have no local request-count quota in this mode. The runtime's spend ceiling and OpenAI project limits still apply. Each launch creates a separate workspace and database.

Run `pnpm prototype:personal --check-profile-chat` to verify the Interview Profile connection in isolation. It checks the captured token count and generation requests as well as the reply published by ECR. The reply text is synthetic.

### Saved To-do in Personal Chat

Ask Personal Chat about your saved To-do list in a conversation that allows outside context. The ECR Chat Agent can read up to 20 saved tasks in list order with their completion status. The tool marks partial results and leaves the saved list unchanged. Switching to **Current conversation only** disables this tool for that conversation.

Run `pnpm prototype:personal --check-todo-chat` to verify the read path with a local synthetic provider. The check covers the counted tool result, the subsequent generation request, and the published reply.

The To-do capability changes the Personal policy to `ecr_personal_policy_v6`. The reply and summary provider profile digests both change because they share the policy configuration digest. Qualify the new exact profiles before rollout, including the reply token-count and continuation path.

### Interview Profile in Personal Chat

Run `pnpm prototype:personal --adaptive-interview` for the fictional Chat Room and Interview demo. In Chat Room, send **“Could you interview me about my support preferences?”**. After the reply publishes, choose **Open Personal Interview** to open the Interview setup. Choose a focus and any saved Profile excerpt there, then select **Start interview**. The Chat message and any excerpts approved for Chat stay out of Interview. **No thanks** dismisses that invitation in the browser tab. Only the latest eligible reply can offer the action.

The adaptive Interview prototype runs at `/interview` in the local fictional-account check. It asks up to four questions. Submitted answers and skipped questions remain visible in the Interview conversation while you answer and review the draft. It can ask a new question on an answered topic, and closes a topic when the person skips it. It uses only the saved Profile text the person selects and previews, and can propose a short addition or an explicit correction based on their answers. Review, editing, and Save happen before any Profile write. If the Profile changes during the interview, the person can drop the excerpt. If it changes before Save, the person reviews the latest version before confirming again.

Run `pnpm prototype:personal --check-adaptive-interview` with the local PostgreSQL 18 image and Playwright Chromium installed. The check registers a dedicated synthetic Interview provider profile. Interview reuses the Personal Harness’s OpenClaw turn loop, input count, request binding, dispatch gates, and safety outcome. Its conversation state stays in process memory for up to 20 minutes. Migration 0183 accepts safety receipts for the dedicated Interview format and model revision. Provider receipts contain references and digests; Interview question and answer text stays outside Chat and Shared storage. The opt-in local fictional-account demo and check can use the synthetic provider. With the existing approved development OpenAI binding, run `pnpm prototype:personal --adaptive-interview --openai-live` for a fresh fictional workspace using OpenAI for Chat and Interview. This launch qualifies the exact dev-only Interview profile in its isolated fixture. The existing live Chat gate, loopback request checks, and fictional owner restriction also apply to Interview. A hosted release needs an independently approved Interview provider profile, hosted session and usage controls, and a real-model evaluation of question and draft quality.

After saving an Interview note, review the excerpt and allow Personal Chat to use it in future eligible replies. To revoke it, open **Memory → Profile** and select **Stop using this note**. Saving a Profile edit also ends that grant. The account-scoped `GET` and `POST /api/support-workspace?view=profile-chat` endpoint manages permission for one range of the saved Profile revision. Chat uses the excerpt only in the Personal ECR runtime (`ecr_v1`) when the conversation allows outside context.

This connection changes the Personal prompt and the exact reply and summary provider profile digests. The local prototype registers synthetic approvals for the active digests. A hosted rollout requires qualification for both new digests in the target environment and an enabled private support workspace volume.

### Long-term memory and topics in Personal Chat

Open **Memory**, choose **Long-term memory** or a personal topic, then select part of the saved Markdown to preview it. Choose **Allow Personal Chat to use this excerpt** to approve up to 800 characters. Personal Chat can use one Memory or topic excerpt at a time, alongside any separately approved Profile note. **Stop using this excerpt** revokes access. Editing the approved file also ends its grant. Earlier conversation records remain available.

The account-scoped `GET` and `POST /api/support-workspace?view=workspace-chat` manage the grant. `WORKSPACE-CHAT.md` stores the approved file identity, saved revision, and range in the account's private volume. An eligible Personal ECR turn includes the approved excerpt and its source type even when the current request concerns a different topic. **Current conversation only** excludes it.

The system instructions prioritize the current request and the latest explicit correction. Profile can tailor support. Long-term memory supplies background across conversations when relevant. A personal topic excerpt describes earlier work on that topic. The instructions tell Chat to leave that excerpt out of the reply when the topic does not fit the current request. Checkpoint summaries orient Chat, and scoped history tools provide exact earlier details when needed.

Run `pnpm prototype:personal --check-workspace-chat` for the isolated, fictional Next/Postgres check. This connection changes the Personal policy to `ecr_personal_policy_v7`. The configuration digest changes the exact **reply and summary** provider profile digests and their capacity revisions. Before hosted use, qualify and approve both exact provider profiles in the target environment, including reply token counting and generation. The prototype supplies synthetic approvals for its own profiles.

### Companion support and Fun Facts in Chat Room

Personal Chat starts by listening and responding gently. Relevant history and preferences the person has approved can guide wording and timing. The companion leaves decisions with the person and honors a request to just listen. The guidance draws on safety, trust, and choice in [SAMHSA’s trauma-informed principles](https://www.samhsa.gov/mental-health/trauma-violence/trauma-informed-approaches-programs).

Use **Draft a fun fact request** or **Draft a support request** in the Chat Room tools menu to prepare a message. If the composer already has text, **Add to draft** keeps it and adds the suggested request as a separate paragraph. Press **Send** when you are ready. You can also ask **“What are some fun facts about mental health?”** or **“Show me human support options in England”**. Fun Facts also recognizes common direct requests that mix Cantonese and English. The sourced fact or directory appears beneath the reply. The directory shows an example map of support types. When the companion offers options, choose **Show England options**, **I’m outside England**, or **No thanks**. These choices apply to the current view and stay in the browser. England is the only supported catalog area.

Personal companion modules were introduced with `ecr_personal_policy_v8` and the strict `emorapy_private_result_v2` reply schema. A model can offer human support with a boolean. The publication transaction validates the profile and recognizes a bounded set of direct requests in the current human message. It stores the optional module identifier on the committed assistant message. Migration `0181_personal_chat_modules.sql` adds the nullable column and admits the v2 reply format to the existing safety receipt check. Existing messages and v1 results remain readable. A confirmed safety signal withholds the generated reply. Chat Room can show [human support options](docs/03-系統設計/personal-chat-human-support.md) alongside the latest eligible source.

Run `pnpm prototype:personal --check-companion-chat` for fictional Next/Postgres verification of the published transcript, captured count and generation requests, declines, and withheld safety output. Apply the companion migration along with the migration and profile qualification for the active Personal policy. The prototype uses synthetic approvals and replies.

### Companion appearance

Open **Companion settings** from the dashboard to choose the Cat or Capybara for your Chat Room. The choice is optional. Chat Room uses the Cat until you save a preference. You can change it from the same settings page. The avatar moves briefly when it appears and stays still if reduced motion is enabled.

The preference uses the signed-in account's private support workspace via `GET` and `POST /api/support-workspace?view=companion`. Only the chosen pet is stored in `COMPANION.md`. It is separate from Memory, Interview Profile, and the therapist handoff export.

### Plan tasks in To-do

Open **To-do** to see the current month and all tasks. Select a date to filter the list or choose **Show all tasks** to include unscheduled items. Use **New task** to add a name and, if useful, a description, date, or time. A time can be saved without a date. **Edit** can update or clear these details. Dates use local calendar days and times keep the clock value you entered.

The signed-in account's existing To-do endpoint and `TODO.md` store task details. Rich tasks append a versioned comment to the existing checklist line. Title-only tasks keep the established line format. The reader accepts legacy files with or without a write marker. After a rich task has been saved, a rollback must retain a reader that supports that format. The Personal Chat `read_todo` tool continues to send only task names and completion states.

### Save an activity from Personal Chat

Ask Chat to add a specific task, for example **“Add buy milk to my to-do list”**, or ask it to suggest a small activity. If Chat offers an activity, choose **Suggest an activity** to send that request. **Save to To-do** adds the displayed title to your own list. **Dismiss** removes the suggestion from the chat controls. If you edit the list before saving, ask for a fresh suggestion. Suggestions are available in the latest eligible Personal Chat reply when the conversation allows outside context.

The Personal policy `ecr_personal_policy_v9` uses `emorapy_private_result_v3`, with a nullable typed activity invitation or suggestion. Publication checks the current human request and validates the title. For a direct add request, the provider’s title must match the task named in the message. A published suggestion binds the current workspace revision. The confirmation API checks the owner, current active thread authority, publication and message versions, and the original workspace revision. It uses the reply ID for the saved task. `TODO.md` gains a fresh revision marker on each write so an older confirmation stays stale after changes or deletion. The updated application reads legacy files without a marker. Deploy this reader before writing the revised Markdown format and retain it on rollback.

Run `pnpm prototype:personal --check-save-todo-chat` for the isolated fictional fixture. Before hosted use, apply migration `0182_personal_chat_todo.sql` and qualify and approve both exact v9 reply and summary provider profiles. The reply qualification includes token counting, tool continuation, the new typed output, and safety handling. The local prototype uses synthetic approvals and replies.

### Production Personal Chat request counts

With Production Clerk and Personal ECR configured, set `FEELING_GOOD_PERSONAL_MODEL_REQUEST_COUNT_POLICY=uncapped` to remove the hourly and daily model request quotas for Personal Chat. The active runtime budget profile still controls spend and authenticated API rate limits. Provider usage records and reply entitlements continue to apply. Clear the setting to restore the profile's request quotas.

### Production To-do, Memory, Interview Profile, and companion storage

Production Markdown storage is off by default. To enable it on the single-replica Linux service, attach a [Railway volume](https://docs.railway.com/volumes) at an absolute path outside the app checkout, such as `/data`. Railway supplies `RAILWAY_VOLUME_MOUNT_PATH` and mounts the volume at runtime. The application checks the actual Linux mount before accessing the workspace. [Railway's volume limits](https://docs.railway.com/volumes/reference#caveats) include a brief interruption during redeploys.

Determine the app process's non-root UID and GID. After Railway mounts the volume, use an authorized provisioning context to create a dedicated directory such as `/data/support-workspace`, owned by that UID and GID with mode `0700`. The volume mount and any directories between it and the workspace must be owned by root or the app user and writable only by their owner. If the runtime user cannot create the directory and no authorized provisioning context can set its ownership on the mounted volume, enabling storage is blocked. Keep the web process non-root.

Set `APP_ENV=production`, `SUPPORT_WORKSPACE_RAILWAY_VOLUME=enabled`, and `SUPPORT_WORKSPACE_ROOT=/data/support-workspace` for the example mount. With fictional data, verify that a signed-in account can save and reopen a To-do item, Profile, and companion preference after a service restart and that a second account has a separate workspace. The volume retains the existing per-account Markdown files.

## Writing and workflow

Use English for new or updated project README and Markdown files. Keep the established technical terms, product names, identifiers, and code names. AI authors and reviews the project's substantive documentation directly after reading the sources. Keep scripts out of bulk import and generation for that content.

[Evidence-Gated Agentic Workflow](https://github.com/Alex0158/evidence-gated-agentic-workflow) provides our documentation and engineering collaboration method. This project uses parts of its document structure and [templates](文件模板/README.md).
