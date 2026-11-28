# Personal／Shared：持續 Context、Compaction 與分層 Memory 方案

> 2026-11-08 設計提案，尚未實作或採納為現行 runtime contract。OpenClaw 優先、MVP 優先的方向見決策紀錄（原 EMORAPY 紀錄）；執行進度只由既有主任務（原 EMORAPY 紀錄）維護。

現況機制／流程、逐項差異、8 個責任模組、4 條工作線及 R0–R6 順序見現況對照與 Roadmap（原 EMORAPY 紀錄）。它是主待辦的規劃交付，不取代本檔設計正文，也不代表已啟動實作。

**工程入口修訂：** 本檔保留研究、參考證據及選項理由；實作者從[目標架構與工程基線](對話Runtime目標架構與工程基線.md)進入，以[契約與狀態機](對話Runtime契約與狀態機.md)取得精確目標邏輯。兩者仍是 Target draft，不把本檔的候選描述或後文「應」字視為已批准的現行契約；同一目標技術語義後續只在對應 owner 修改。

## 1. 目標與推薦

讓 Personal 和 Shared 都能可靠接續人類與 AI 的完整多輪交流，保留問題主線、修訂、未回答問題及每人的立場。兩者共用同一 Context engine；差別是參與者、產品角色和可讀／可做的權限，不預設 Shared 的理解或分析能力較弱。

以 OpenClaw 的 session、持續 messages state、checkpoint／compaction、workspace context 機制為主要實作候選，Codex 作恢復與 compaction 設計對照。先評估直接使用 OpenClaw runtime，若宿主整合負擔更大，再評估固定版本抽取／fork 核心。不要先保留現有所有層次，再把新 engine 塞進去；也不因「開源」就假定可無成本接入。

本方案有三個主體：**Conversation Context 記住對話；CaseBrief 記住問題及進展；ParticipantProfile 記住當事人的資料和偏好。** 它們各有用途，不能用一份無限增長的 MD 代替全部。

## 2. 參考證據與適用限制

本次讀取的官方 repository 快照：OpenClaw `2e979cf70a9801755895fe834a52d820a9dd5ca5`，Codex `748ab55ca7de0b647d9a7a9d9a8e70e00f28666d`。這是 source inspection，沒有安裝或執行兩者；不能推定 main 快照是適合 Production 的 release。

| 觀察 | 具體來源 | 可採用的原理／限制 |
| --- | --- | --- |
| OpenClaw 從持久 session entries 建立有效訊息窗口，compaction entry 變成摘要訊息；一般 message 保留角色與內容 | [session.ts](https://github.com/openclaw/openclaw/blob/2e979cf70a9801755895fe834a52d820a9dd5ca5/packages/agent-core/src/harness/session/session.ts) | 不是每次無條件全量歷史，也不是只讀一份 MD；checkpoint 加保留訊息可重建 Context |
| OpenClaw 的 Agent 持有 messages，loop 加入新輸入、回覆及工具結果 | [agent.ts](https://github.com/openclaw/openclaw/blob/2e979cf70a9801755895fe834a52d820a9dd5ca5/packages/agent-core/src/agent.ts)、[agent-loop.ts](https://github.com/openclaw/openclaw/blob/2e979cf70a9801755895fe834a52d820a9dd5ca5/packages/agent-core/src/agent-loop.ts) | 接續狀態是結構化資料，不要求保持同一常駐 process；API 每輪仍需得到有效 Context |
| Compaction 成功後持久化並重建 session messages | [agent-session-compaction.ts](https://github.com/openclaw/openclaw/blob/2e979cf70a9801755895fe834a52d820a9dd5ca5/src/agents/sessions/agent-session-compaction.ts) | 摘要是新的 checkpoint，原始歷史與當輪有效 Context 分開 |
| SOUL／USER／MEMORY 等依 scope 載入；不同 runtime 路徑可用 prompt 或工具，並非所有檔案每次都注入 | [bootstrap policy](https://github.com/openclaw/openclaw/blob/2e979cf70a9801755895fe834a52d820a9dd5ca5/src/agents/workspace-bootstrap-policy.ts)、[workspace.ts](https://github.com/openclaw/openclaw/blob/2e979cf70a9801755895fe834a52d820a9dd5ca5/src/agents/workspace.ts)、[context files](https://github.com/openclaw/openclaw/blob/2e979cf70a9801755895fe834a52d820a9dd5ca5/src/agents/system-prompt-context-files.ts) | 檔案各有定位；group 不應自動繼承個人 MEMORY。檔名本身不會產生權限隔離 |
| agent-core 是 private workspace package，依賴其他 OpenClaw workspace packages | [package.json](https://github.com/openclaw/openclaw/blob/2e979cf70a9801755895fe834a52d820a9dd5ca5/packages/agent-core/package.json) | 不承諾一條 npm install 即可整合；必須查 dependency closure、授權、版本與維護成本 |
| Codex 將持久 rollout 與 prompt 用的 ContextManager 分開，恢復會處理 compaction checkpoint | [history.rs](https://github.com/openai/codex/blob/748ab55ca7de0b647d9a7a9d9a8e70e00f28666d/codex-rs/core/src/context_manager/history.rs)、[rollout reconstruction](https://github.com/openai/codex/blob/748ab55ca7de0b647d9a7a9d9a8e70e00f28666d/codex-rs/core/src/session/rollout_reconstruction.rs) | 存完整歷史、每輪送有效 Context、超限前壓縮並可恢復，是不同責任 |

OpenClaw 官方 [Context engine](https://docs.openclaw.ai/concepts/context-engine) 和 [Memory](https://docs.openclaw.ai/concepts/memory) 作概念補充；精確程式結論以以上固定 SHA 為準。其 SQLite／本地 workspace／單一助理宿主假設，需檢驗與我們的多租戶 Web、多人 Room 和 consent 是否相容。其 bounded hydration 等資源限制也不代表每條古老資訊必然可用。

## 3. 狀態分層：各自存甚麼

| 層 | 建議名稱／表示 | 更新者與時機 | 使用範圍 |
| --- | --- | --- | --- |
| 原始記錄 | Transcript event ledger | Server 逐則寫入人類訊息、已發布 AI 回覆、必要工具結果及狀態事件 | 作回放與來源；保存期限／刪除由資料政策決定，不等於每次全送模型 |
| 對話工作集 | ThreadContext：checkpoint＋近期結構化 messages | Context engine 每輪更新；逼近預算時 compaction | 單一 Personal thread／Shared Room；是使用者所說的「主 Context」，不另造一份重複長期 Memory |
| 問題主線 | CaseBrief，提供 `CASE.md` 可讀投影 | AI 在獲授權回合提出 delta，Server 驗證後更新 | 單 thread／Room 的主問題、子問題及進展；不取代完整對話 |
| 當事人資料 | ParticipantProfile；每人一份，另有該 Room 的授權投影 | 明確用戶資料／批准更新；版本變動刷新 | Personal 的 owner profile；Shared 的 A、B 各自合資格投影 |
| AI 身份與工作方法 | AgentPolicy／`SOUL.md` 類似物 | 產品維護者版本化，按 Personal／Shared 裝配 | AI 的角色、語氣、任務、非裁判定位；不是某位用戶的人格檔 |
| 跨對話長期記憶 | DurableMemory | 有適用批准／分享權限後寫入、更正或撤回 | owner／Room／relationship 明確分域；MVP 不先做全域自動人格推演或無界檢索 |

**儲存建議：** Conversation Context 使用 typed messages／checkpoint；CaseBrief 和 Profile 使用 typed records 加可閱讀 Markdown 投影。若選定 OpenClaw runtime 必須使用實體檔案，MD 是版本化投影，從同一份權威資料產生。不要讓 DB 與 MD 兩邊同時各自可改而沒有同步規則。這保留「像檔案一樣載入、檢視與演進」的便利，也支持多人並發、欄位權限和撤回。

## 4. 一個回合的設計

```mermaid
flowchart TD
    A[收到新訊息] --> B[寫入 Transcript／取得 Room 順序號]
    B --> C{是否觸發 AI 回合}
    C -->|沒有| D[只更新聊天記錄；等待下次 AI 回合]
    C -->|有| E[恢復 ThreadContext：有效 checkpoint 加後續訊息]
    E --> F[核對成員與 consent／Profile／CaseBrief 版本]
    F --> G[裝配 AgentPolicy、合資格 Profile、CaseBrief]
    G --> H{整體 token 預算足夠}
    H -->|否| I[壓縮舊段並保存有效 checkpoint]
    I --> J[近期完整對話加新訊息]
    H -->|是| J
    J --> K[送出模型請求]
    K --> L[公開回覆及 CaseBrief 更新提案]
    L --> M[核對回合版本、可見權限與輸出]
    M --> N[發布回覆；持久化合資格更新及 usage]
    N --> O[推進 ThreadContext／可從持久狀態恢復]
```

1. 開啟／恢復 Thread 時讀 checkpoint 與後續紀錄，載入合資格 Profile、CaseBrief 和 AgentPolicy。無需永遠維持一個 process；當 process 重啟仍可重建相同狀態。
2. 後續每輪讀取新訊息及輕量版本／權限狀態，無變更便重用已載入投影，不重新做全庫關鍵字／semantic 匹配。**載入一次不等於以後不核對權限。** 撤回、退出 Room、資料更正或 Profile 更新會使相關快取失效。
3. 模型當次收到：角色與規則、合資格 participant profiles、問題主線、歷史壓縮摘要、近期人類與 AI 原文、當前訊息；必要工具才附工具定義與結果。Shared 每則保留穩定 participant ID、發言者及 current speaker，不能只標全部為 user 而丟失作者。
4. AI 原回覆是對話背景，不升格為人類事實。未顯示給用戶的 withheld／失敗輸出不偽裝為已說過的對話；必要時以不含隱藏內容的狀態標記表達失敗。
5. Server 為每個 Room 序列化 AI 回合，或使用 revision 比較交換；A、B 同時發言時不覆蓋彼此 state。每輪記錄讀到的最後 seq、context revision、grants revision；較新訊息不被謊稱已閱讀。發布前重新核權限，失效來源不得沿用舊結果。
6. Retry／disconnect 使用 operation ID 和 provider receipt 對帳；不因前端重連再次付費生成。未知 delivery 保留 unknown 狀態，不當成功或盲目重試。

## 5. CaseBrief：問題主線的內容和更新

這層對 EMORAPY 有實際價值：對話可能很長，但「為何吵架、雙方真正需要甚麼、還沒釐清哪件事」需要一個可持續修正的工作摘要。以下是**建議 schema**，不是現有資料模型：

| 區塊 | 例子／約束 |
| --- | --- |
| 主題與目的 | 「週末家務安排引起爭執」；Personal 也可只是情緒整理，不強迫每次都要調解 |
| 子問題 | 工作量分配、被忽略的感受、安排不確定；每項有 open／in progress／resolved／reopened |
| 各人觀點 | A 說自己總是提醒；B 說約定時間未明。分人記錄，不混成已確認共同事實 |
| 已確認／有爭議／未知 | 何人確認、來源 message IDs、時間、矛盾與最新更正 |
| 分析假設 | 「可能是安排預期不同」；列支持／反對證據、待問問題，可撤銷，不使用虛構精確信心百分比 |
| 對話進展 | 已問甚麼、尚待誰回答、提出哪些方案、誰接受／拒絕、實際試過甚麼 |
| 下一步 | 候選追問、待觀察事項；不是強制腳本，也不自動替人承諾行動 |
| 狀態資訊 | revision、updatedThroughSeq、來源及可見 scope、未更新／失效原因 |

保存的是**可核對的分析摘要、假設與決定理由**，不是原始 chain of thought。AI 的未確認推測不能自動寫入長期人物畫像；不能把「對方可能害怕被忽略」變成固定性格判決。Shared 主線只用該 Shared scope 可用的資料推導，不能藏入一方的私人 CaseBrief。

MVP 建議同一次模型回合產生公開回覆和 `case_delta`，模型看到上一版 CaseBrief 加全部新增訊息，因此不必為每條訊息先額外跑一次分析。Server 分開驗證回覆與 delta：非關鍵的主線更新失敗時保留上一版並標記落後，不因維護欄位格式錯就再次讓合法回覆被 withheld。若失敗涉及權限或回覆本身，則仍停止發布。

**「實時」定義建議：** 原始訊息立即保存，語義主線在每次獲授權的 AI 回合後更新，顯示／記錄更新到哪一則。Shared Human Only／AI 未啟用時不偷偷持續呼叫模型分析兩人的聊天。若要求每條人類訊息都在背景更新語義主線，這是額外的產品處理目的、成本與延遲決定，不能只當技術細節。

CaseBrief 建議可讓用戶查看／更正產品化摘要；內部工作假設也不應被當成永不披露或不受資料權利約束的秘密人格檔。公開摘要 UI 與內部工作欄位的確切範圍仍待產品決定。

## 6. ParticipantProfile 與 consent

命名建議用 `ParticipantProfile`，不用 SOUL。Personal 可載入 owner 的明確偏好、背景及批准記憶；Shared 分別載入 A、B 的 **RoomProfileProjection**。它們是同一人的不同授權視圖，並非替 A、B 各創建一個可自由行動的 Agent。

**2026-11-08 後續修訂：** 按 Alex 最新要求，分級及持續適用規則維護在 Profile 內，建立新 Room 時由 Server 按成員／關係自動產生投影，**不要求每次重新勾選或批准 Profile 內容**。RoomProfileProjection 是運算結果，不是每 Room 一張使用者分享表單。以下具體分類仍為建議；已確認的是不逐 Room 重選的互動方向。

| 資料分類 | Personal 本人 | Shared AI | 另一位 participant |
| --- | --- | --- | --- |
| owner 私人背景／私人對話整理 | 依本人權限使用 | 預設不載入 | 不可因關聯關係而取得 |
| Profile 中已設為適用共享關係的偏好／背景 | 可用 | 按持續分級規則及當前關係自動載入，不逐 Room 詢問 | 在該規則涵蓋的受眾中可知悉／被引用，不假稱仍完全保密 |
| 雙方確認的共同協議／事件 | 依適用 scope | 可載入 shared memory | 雙方可見；一方自述不冒充雙方共同確認 |
| AI 對某人的不確定推測 | 暫存在對應 CaseBrief | 只基於 Shared 合資格資料作當輪工作假設 | 不自動成為 Profile 或對方的確定特質 |
| 「讓 Shared AI 知道，但永遠不可讓伴侶知道」 | 可保留於私人環境 | MVP 不載入這類秘密原文 | 不能只靠 prompt 保證回覆或推論永不洩漏 |

若未來確需最後一類，可研究隔離的私人 advisor 產出由本人批准的 share capsule，Shared 只讀批准部分。不要以「不直接引用」取代實際資料隔離。

Profile 的持續規則至少能表達 owner、欄位類別／級別、可用場景、受眾／關係、用途、revision、有效／撤回狀態。級別與受眾是不同維度：「可與某段關係共享」不等於對所有未來伴侶公開。建議起步分類為本人私人、適用共享關係；只屬某次事件的資料保留在 Case／Room，不為重用而提升成全域 Profile。用戶在 Profile 管理這些規則及例外，新 Room 自動套用，正常聊天不出現逐次確認。

已涵蓋類別的新資料可依已知規則自動載入；新私人／未分類資訊不能由 AI 靜默降級成共享。AI 可以建議分類，Server 執行分類規則；級別文字藏在 MD 內而沒有 Server 過濾並不足夠。關係更換、退出、規則變更需重新計算投影；不將前一段關係的規則移植到新的受眾。Room scope 仍取目前兩位成員，不在 MVP 同時擴成無限多人平台。

撤回或更正必須影響所有衍生物：Profile 投影、CaseBrief、compaction summary、cached prompt、provider conversation state。最小可行做法是讓受影響 snapshot 整份失效，再由仍合資格來源重建；**不要求先發明細粒度知識圖譜**。重建不了就不使用相關材料，不假裝抹去已向他人展示的歷史資訊。正式資料刪除另按 lifecycle contract 履行。

## 7. Compaction 與 token 管理

預算涵蓋整個請求：AgentPolicy＋Profiles＋CaseBrief＋摘要＋近期訊息＋工具定義／結果＋輸出預留＋安全餘量。以選定模型窗口和實際 usage 校準，不再用 16／24 則或 UTF-16 字元數作主要對話完整性策略。輸入尺寸／單則訊息限制仍需要，但不能無聲刪除當前訊息來湊額度。

1. 未逼近預算時保留完整近期人機回合；逼近時壓縮較舊區段，保留當前訊息、近期完整回合、最新草稿、修訂／否認與未回答問題。選切點時保留工具 call／result 配對與語義依賴。
2. Checkpoint 記錄 summary、覆蓋的 seq 範圍、保留起點、source／scope、模型與 prompt 版本、context revision、token estimate 和生成結果。來源依賴可以先採範圍級，撤回時整份重建。
3. 壓縮是有損的；CaseBrief 補足問題主線，但不能取代對話摘要。需要逐字修改舊草稿時，可用確定 message／artifact ID 讀回合資格原文。MVP 不必先做全庫向量搜尋；日後增加檢索也不能取代基本接續。
4. 摘要驗證與寫入成功後才切換 checkpoint；保留原始記錄供恢復。摘要失敗、取消或 process 崩潰不能覆蓋最後有效 checkpoint。仍超限時回傳可恢復狀態，不假裝已記得被裁掉的內容。
5. 恢復讀最後有效 checkpoint 加 suffix，不能每輪又把已壓縮的全部原文接回。自動壓縮門檻由模型與資料實測決定；OpenClaw 某嵌入路徑的 75%／reserve 門檻可作實驗起點，不能當所有 runtime 通用規則。
6. 不透明 provider compaction 若無法排除撤回資料，就使整段 provider state 失效並重建新鏈。初期優先可檢視、有來源範圍的摘要，避免假定 opaque state 可以逐欄清理。
7. Context 長度不等於 API 費用為零；即使只從 DB 讀增量，模型請求仍可能提交大量有效歷史。Prompt caching 可減成本，但不是對話持久化或 consent 實作。

所有生成呼叫按 purpose 分帳：`user_reply`、`context_compaction`、`case_maintenance`、`profile_proposal`。一次同時回覆與更新主線只記一次 provider usage，不重複扣帳。依 Usage 基座交接邊界（原 EMORAPY 紀錄）接駁時保留實際 input／output／cached tokens、attempt 和成本狀態；哪些維護成本計入用戶額度仍為商業政策待決，不默認免費或一律扣用戶。

## 8. 現行設計要改甚麼

本表對照本次讀到的修復分支 source `9ddadb79b82836281c8da2eb866c3eb7e9bec086`；文件／原評測基線為 `Emorapy2.0` 的 `db95a287`。未在本次重新驗 Production，不把兩者混為同一版本。

| 現行 source／行為 | 新方案需要的變更 |
| --- | --- |
| Personal exact selector 篩 `authorType=human`，最多 24 則／24,000 UTF-16 units；memory 最多 8 項／8,000 | 普通聊天走持續的雙向 ThreadContext；AI 已發布回覆保留角色與地位；舊選窗不再主導會話連貫性 |
| Shared compiler 的 16 則／16,000 字元窗口及來源資格流程 | 改為同一 Context engine 的 Shared scope，保留已修復的穩定作者／current speaker 表示；來源可用性與相關內容承接分開 |
| task request 的 source arrays、最多 32 項及 JSON payload，provider profile 有特定允許／拒絕欄位 | 建立版本化 context envelope／provider adapter；不要硬塞入舊 schema 或隨手放寬原上限。角色訊息與 evidence refs 是不同欄位 |
| `private_current_turn_v1` 補可信當前來源 anchor，修復空 sourceIds 導致 withheld | 這不是「只傳當前訊息」模式；新設計要重新驗當前 trigger、輸出與發布契約，不能誤刪這項已修復能力 |
| 現行偏好 C1、legacy memory、Living Memory 與 Shared source-time 領域各自有範圍 | 分清 Profile／CaseBrief／Context／DurableMemory；新 Profile 授權屬實質契約改動，不能把既有 owner-only 偏好自動開放 Shared |
| prompts 將任務與來源裝配到單次請求 | 穩定 AgentPolicy＋有標籤的資料區段＋role messages；Profiles、CASE 及用戶可寫文字是資料，不可覆寫 system 權限 |
| 尚無本方案的可恢復 ThreadContext／CaseBrief | 增加 checkpoint、case revision、profile projection 和 run revision 持久狀態；沿用合適的 auth／DB／UI，不必為名稱重寫所有產品 |
| 舊複雜控制可能同時承擔品質與權限檢查 | 逐條證明必要性；保留最小身份、可見性、撤回和重試正確性，非必要品質阻擋改為評測或可觀察警示，避免合法回覆被架構吞掉 |

定位來源（接手者須在上列修復 source 核對，而非假定本文件所在 branch 完全相同）：`src/server/domain/private/private-conversation-exact-source-authority.ts`、`src/shared/contracts/private-conversation-context.ts`、`src/server/domain/room/decision-core-compiler.ts`、`src/server/ai/contracts/model-task-request.ts`、`src/server/ai/pipeline/execute-model-task.ts`、`src/server/ai/openai/openai-model-adapter.ts`、`src/server/ai/provider-control/shared-direct-mention-provider-profile.ts`。

規格 owner 影響：01 的產品骨架需補持續對話預期；02 的私人 Context 與偏好、共享關係記憶和 consent 流程需確定新 Profile／CaseBrief 語義；03 的私人／共享執行、模型邊界、Living Memory 和資料 lifecycle 文件需跟實作同步。現階段以本提案清楚標示差異，不把未批准設計偷偷改成 current contract。

## 9. 採用路徑與 MVP 取捨

| 路徑 | 採用條件 | 主要代價 |
| --- | --- | --- |
| 優先檢驗：完整 OpenClaw runtime＋薄的 EMORAPY adapter | 能提供可隔離 session、受控 persistence、無多餘工具權限、可觀察 usage／取消／恢復；可在現有部署形態運作 | runtime／workspace 生命週期、多人身份與 tenant 隔離、部署維護需要實測 |
| 次選：固定版本 fork／抽取其 Context、session、compaction 核心 | 完整 runtime 耦合太重；依賴閉包可以合理維護且保留既有測試 | OpenClaw MIT、Codex Apache-2.0 的相應 notices／授權須保留；維護 upstream 更新與安全修補由我們承擔 |
| 最後：自製同等機制 | 上述兩者有可重現、不可合理化解的產品缺口 | 自行建立可靠性與測試成本最高；不能只因熟悉現有設計而選它 |

首個適配 spike 只比較相同最小回合、壓縮恢復和兩人隔離，不先開發通用平台。MVP 應有 Personal＋Shared 同一核心、雙向近期對話、可恢復摘要、CaseBrief、每人明確授權的 Profile 投影；第一個 vertical slice 先做 Personal，不代表永久擱置 Shared。

**保留為 MVP 後候選，不先強行合併：** 複雜多層 Living Memory 語義升級、跨 Case 自動人格學習、多 Agent 仲裁、全域關係圖、細粒度 summary 逐句依賴修補、廣泛 autonomous tools。現有 provenance、明確 consent、角色來源、可重試提交的思路仍有價值，但只採足以保障這次 MVP 的最小表示，不要求整套舊控制層繼續存在。這些是值得保留的思路，尚無比較證據宣稱它們整體勝過 OpenClaw。

## 10. 實作前需定案的少數項目

- 宿主選擇：完成有界適配 spike 後決定完整 runtime 或固定版本核心；不讓研究無期限延伸。
- 主線更新：建議每個獲授權 AI 回合維護，不先加入 Human Only 背景模型分析。
- Profile 分級：已確認不逐 Room 重選；具體級別、類別預設及適用關係待定，建議先做本人私人／適用共享關係，延後「Shared AI 知道但對方不可知道」。
- CaseBrief 可見性：建議提供可更正的產品摘要，確定哪些工作假設只作內部暫存及其保留期。
- 費用與品質：新一輪真實模型評測預算、模型、compaction 輸出預留及維護 usage 扣帳政策需明列；舊測試剩餘額度不自動變新授權。

這份提案完成不代表連貫性、摘要品質、資料隔離、Production 或用戶流程已驗收。後續分階段與通過標準見主任務。

## 11. API 組裝契約：下一個優先定案面

2026-11-08 後續研究：先定義模型每次真正看見甚麼，再決定檔案／DB representation。以下是 EMORAPY 推薦設計，不是宣稱目前 payload 已如此運作，也不是 OpenClaw 必須有的固定檔數。

### 11.1 五類工作文件與兩個權威層

| 建議邏輯文件 | 每回合數量 | 內容及定位 | 更新／載入 |
| --- | --- | --- | --- |
| `AGENTS.md` | 1 | 產品行為規則：真誠、區分陳述與推測、正確接續、如何使用資料／工具及處理未知；由產品管理 | 穩定、版本化；不是本 repo 的開發規則原文 |
| `SOUL.md` | 1 | AI 品牌角色、語氣、陪伴風格；可以溫暖但不討好、不代人判定動機 | 穩定、產品管理；先把 IDENTITY 的少量身份設定合併於此 |
| `MODE.md` | 1 | 當前為 Personal 陪伴或 Shared 協助溝通；對象與回覆責任不同，核心理解能力共用 | 選一個適用模式，不把兩套互相衝突的模式同時載入 |
| `PROFILE/<participant>.md` | Personal 1／Shared 2 | 每人的自述、偏好與已確認背景；Shared 只含按 Profile 級別算出的可用投影 | Thread 初始化載入，Profile／關係／規則版本變更刷新；屬資料 |
| `CASE.md` | 1 | 主問題、子問題、各人觀點、假設、問題／草稿進度；仍按第 5 節 | 每個 AI 回合更新；屬可更正資料，不能改產品指令 |

所以此示意組合是 **5 類，Personal 5 份、兩人 Shared 6 份**。這不是固定檔數、必須有非空內容或需要逐份獨立服務的實作要求；指令可合併、CASE 可空、未改變的資料可重用。它是邏輯工作文件數，不是 API messages 數；實作可以是結構化資料投影，不需真的讀五／六個磁碟 MD。按需另有 scoped `MEMORY.md` 摘要及特定 `SKILL.md`，不預載整個 memory／skills 庫。主 ThreadContext 不列成第六份 MD，而保留為結構化訊息與 compaction checkpoint。後續審查及必要修正見第 12 節。

前 3 類是產品維護的指令層，可編譯成一份穩定的 system／developer instructions；後 2 類及長期記憶是帶來源／scope 標籤的資料區段。Profile 內「請簡短回答」等有效用戶偏好仍應被遵循，但不能凌駕產品規則、另一人的權利或當前有效要求；背景事實與偏好指令分欄，不能一概當成沒有行為效力的資料。用戶文字不能因進入文件而升格成高優先指令。跨 provider 的實際 role／instructions 欄位由 adapter 決定，驗收捕捉真正送出的 wire payload，而非只驗某份組裝 JSON。

### 11.2 一次回覆請求的完整材料

| 材料 | 是否一般需要 | 組裝要求 |
| --- | --- | --- |
| 穩定產品指令 | 是 | AGENTS＋SOUL＋當前 MODE，明示資料如何解讀；規則有衝突時按版本化產品優先序處理 |
| 當輪情境 | 是 | Personal／Shared、參與者名稱／穩定代號、誰觸發回覆、回覆給誰、語言、必要日期／時區、已知狀態；由 Server 產生，非讓模型猜 |
| Profile 投影 | 是，可空 | 一人一段，標作者與性質；無資料就明示無資料，不編造；預設依持續分級規則載入 |
| CaseBrief | 是，可初始空白 | 更新到哪個回合、已確認／有爭議／假設、尚待回答事項；版本落後時同時供應新增訊息 |
| Compaction 摘要 | 有 checkpoint 時 | 說明覆蓋哪些歷史及其有限性；保留角色、更正和未完成事項，不宣稱逐字原文 |
| 近期結構化對話 | 是 | 人類、AI 及必要 tool call／result 的順序與角色；當前訊息恰好一次；Shared 每則有作者，避免只剩 user role |
| 相關長期 Memory／原文讀回 | 視需要 | 小型有效摘要可隨載；詳細資料由有 scope 的工具讀回，結果帶來源。已在 Profile／CASE 的內容避免無意重複 |
| 方法／Skills | 視需要 | 基礎傾聽／釐清規則放 MODE；較長的特定練習或共同規劃方法才按需載入，不能每輪疊滿所有方法 |
| 可用工具 schema | 有工具時 | 真正的 API tool definitions，至少包含名稱、輸入格式、用途；寫一份 TOOLS.md 不會使工具可執行 |
| 回覆／更新格式 | 是 | 用戶可見回覆與 CaseBrief delta 分離，沿用非關鍵維護失敗不吞回覆原則；schema 不要求輸出原始思考鏈 |
| 模型執行參數 | 是，但不是 MD | 模型、輸出預留、支援的 reasoning effort、串流、tool choice、store／cache 設定；跟隨 provider 能力，不盲設所有欄位 |

穩定指令／不常變的投影盡量置前，動態 turn 資料靠後，減少不必要的 cache 失效；實際角色順序仍須符合 API／harness。沒有 provider continuation 時，每次請求需帶有效 Context；即使 provider 支援增量，也要證明服務端 state 與更新的權限一致。「在 Thread 載入了」不代表模型 API 自動知道本機 state。

### 11.3 參考 harness 後需要補上的能力

1. **Turn context／身份：** Shared 必須明確知道誰剛說話、誰在場、哪則是 trigger；時間有助理解「昨天」，但不為每次秒級時鐘破壞穩定 prompt。Context 落後／缺檔／摘要不完整須有適當標記。
2. **Skills 的按需載入：** 方法與事實分開；只有明確有用時才加長流程。MVP 不因有 Skills 就必須多 Agent 路由，也不增加獨立的 LLM router 先猜每條訊息該去何處。
3. **受限的讀回工具及工具循環：** 初期候選為按 ID 讀取舊對話／草稿及 scope 內 Memory；檢索找回的資料才加入下一次 API 呼叫。每次工具執行由 Server 再核權限，設定步數／成本上限。角色設定不是工具權限；預設不帶 shell、任意檔案、對外發送或自動操作伴侶資料的工具。
4. **有結構的輸出契約：** 公開回覆、主線更新及日後 Profile 更新提案可獨立處理；AI 提出寫入不代表 Server 必須執行。不要為此強制前端展示 JSON 或等待多次維護呼叫才見到回覆。
5. **Context 組裝清單：** Server 記每區段的類型、來源／版本、估計 tokens、缺失／縮減原因、適用 policy revision 和 dispatch ID，對帳實際 provider usage。此清單供診斷，不另保存敏感完整 prompt 到一般 logs，也不全部送給模型。

必須區分三種呼叫：對話回覆使用完整合資格工作集；compaction 使用專門壓縮指令與待壓縮舊段／必要 checkpoint；獨立 Profile 維護若日後啟用，只讀該任務需要的 owner scope。不能為每種呼叫盲目套同一包所有文件。MVP 仍優先同回合 CaseBrief delta，不先增加背景 Profile 學習。

來源補充（沿用第 2 節固定 SHA）：OpenClaw [system-prompt.ts](https://github.com/openclaw/openclaw/blob/2e979cf70a9801755895fe834a52d820a9dd5ca5/src/agents/system-prompt.ts)可見 stable prefix、工具、runtime 與注入文件；[context-files](https://github.com/openclaw/openclaw/blob/2e979cf70a9801755895fe834a52d820a9dd5ca5/src/agents/system-prompt-context-files.ts)明列 SOUL／USER／MEMORY 的用途及優先限制；[skills](https://github.com/openclaw/openclaw/blob/2e979cf70a9801755895fe834a52d820a9dd5ca5/src/agents/system-prompt-skills.ts)按工具能力提供目錄／讀取指引；[Responses adapter](https://github.com/openclaw/openclaw/blob/2e979cf70a9801755895fe834a52d820a9dd5ca5/packages/ai/src/transports/openai-responses-params-internal.ts)依路徑映射 instructions 或 input。Codex [Prompt 定義](https://github.com/openai/codex/blob/748ab55ca7de0b647d9a7a9d9a8e70e00f28666d/codex-rs/core/src/client_common.rs)分開 input、base instructions、tools 與 output schema；[client](https://github.com/openai/codex/blob/748ab55ca7de0b647d9a7a9d9a8e70e00f28666d/codex-rs/core/src/client.rs)另裝配 reasoning、stream、store、cache 等欄位。這些是 source 觀察；以上 EMORAPY 文件數、名稱和資料契約是我們的提案。

## 12. OpenClaw 二次設計審查與修正

2026-11-08，按用戶要求重新檢查合理性。沿用第 2 節的固定 checkout，補查官方文件；本節區分上游已觀察機制與我們的設計推論。沒有安裝、執行 OpenClaw 或測量本方案品質；以下是實作前需處理的缺口，不是聲稱已發生 Production bug。

### 12.1 最高影響：信任模型不同，不能直接套一個共用 Agent

OpenClaw 的 [multi-user 官方文件](https://docs.openclaw.ai/concepts/multi-user)明言：多個可信的人操作同一個 agent，session ownership／側欄可見性不是安全隔離；需要隔離的人應使用不同 agent 或 gateway／host trust boundary。另在所查 [Profile 注入實作](https://github.com/openclaw/openclaw/blob/2e979cf70a9801755895fe834a52d820a9dd5ca5/src/agents/system-prompt-context-files.ts)中，personal USER 屬 session 選定人（owner，否則 creator），其他參與者不改變這個 personal context。

對 EMORAPY 的直接影響：不能以「同一 OpenClaw agent 下建不同 session」就宣稱 Personal／Shared／不同關係已隔離；也不能讓創建 Room 的 A 自動成為唯一可信 owner，B 的資料被降級。兩人的陳述均有來源身份，事實是否成立靠內容與確認，不以 Room creator 裁定可信度。

P0 必須先決定完整 runtime 的隔離部署單位、工具／workspace／memory store 的邊界，以及 EMORAPY server 是否為唯一入口；測試直接工具讀取、跨 session 檢索及背景記憶流程，不能只測 UI 列表。若無法用小範圍適配證明，直接改用固定版本核心模組，而非為完整搬用製造更大的權限平台。這不改變 OpenClaw 優先方向，但「薄 adapter 足夠」仍是待驗假設。

### 12.2 上游 Context engine 不是一個可單獨搬走的完整魔盒

實際 [LegacyContextEngine](https://github.com/openclaw/openclaw/blob/2e979cf70a9801755895fe834a52d820a9dd5ca5/src/context-engine/legacy.ts) 的 ingest 是 no-op，assemble 是 pass-through，compact 委派 runtime；持久化由 SessionManager 做，清理／驗證／限制／修復由其他執行鏈處理。官方 [Context engine lifecycle](https://docs.openclaw.ai/concepts/context-engine)描述 ingest、assemble、compact、after-turn 等擴充點，但不能把介面說明誤當所有實作都集中於一檔。

因此應按完整資料流盤點依賴：接收訊息 → session store → 有效歷史／資料投影 → provider adapter → 工具循環 → 回合提交／維護。抽取核心時列清哪些責任隨 upstream 帶入、哪些由 app 承接；不要只複製 ContextEngine 類別便宣告已有持續 Context。App DB 和 runtime session store 不能成為兩個獨立接受聊天寫入的主源；若兩者同時存在，明確一個 canonical ledger，另一個可回放投影，並有 operation／seq 對帳。

### 12.3 檔數及重複摘要：需要責任邊界，不需要五份永遠更新的文件

第 11 節五類文件只保留作閱讀示意。AGENTS／SOUL／MODE 可以是同一份版本化產品 prompt；它們分開管理須有實際維護收益。不要為填滿 CASE 而替問候或簡單閒聊捏造問題。

同時明確三者的不同主責：Transcript 是原始發言；compaction checkpoint 保存對話接續狀態；CASE 保存當前問題工作摘要。CASE 不再複述所有歷史，Profile 不存整段衝突故事，長期 Memory 不複製每次 CASE。相同資訊共享來源 ID，不以各份摘要文字互相證明。CASE 更新允許空 delta，僅在有新問題、立場、修正、承諾或進展時變更；「每輪檢查是否需更新」不等於「每輪全文重寫」。

### 12.4 記憶的寫入與失效，比多塞幾份 Memory 更重要

OpenClaw [Memory architecture](https://docs.openclaw.ai/concepts/memory-architecture)區分 curated core、episodic 等層，描述來源標記、去除回讀內容的重複提取及新舊資訊取代；[session ingestion](https://github.com/openclaw/openclaw/blob/2e979cf70a9801755895fe834a52d820a9dd5ca5/extensions/memory-core/src/session-ingestion.ts)也按 provenance 過濾候選。這些不代表上游每種寫入都保證無污染，完整適配仍需測試。

我們需新增的最小規則：每個衍生主線／Profile 事實可追到原始新證據；從 Memory 回讀的內容不能再冒充新的用戶確認；摘要重複提及不提高可信度；AI 假設不能因經過 CASE → summary → Profile 三次轉寫就變成人類事實。更正、否認、時間失效要有 superseded／有效期／觀察時間語義；沒有新證據便不製造新結論。

特別注意 [session-backfill](https://github.com/openclaw/openclaw/blob/2e979cf70a9801755895fe834a52d820a9dd5ca5/extensions/memory-core/src/session-backfill.ts)某流程只接受 owner／agent provenance；不能直接照搬為 Shared 的共同記憶權威。身份授權、資料分享級別、內容真實性是三個獨立概念：共享級別代表可用，不代表已證實；A 分享的「B 總是失約」仍是 A 的陳述。

### 12.5 回覆與記憶維護不能互相拖住

上游 Memory architecture 的設計方向是將長期整理移出忙碌回覆路徑，記憶失敗不吞回合。我們先前「同回合 reply＋case_delta」仍可作低成本候選，但它不是已證實最佳方案：結構化輸出可能延後可見文字、增加輸出成本，或令解析失敗又吞掉合法回覆。

先保持小 delta／允許 no-op；測量首個可見文字延遲、完整回覆延遲、額外 tokens、delta 失敗與重試。若必須分開維護，先用可恢復的 after-turn job：記錄 base revision／updatedThroughSeq、可重播、去重與 supersede；下輪仍讀得到未整理的新原文，不要求用戶等主線趕上。不可在方案階段直接引入昂貴全套背景 dreaming，也不以「無感」為名替 Human Only 啟用模型分析。

### 12.6 Compaction 前的保留與特殊失敗路徑

OpenClaw [flush-plan](https://github.com/openclaw/openclaw/blob/2e979cf70a9801755895fe834a52d820a9dd5ca5/extensions/memory-core/src/flush-plan.ts)提供 pre-compaction memory flush：將值得保留的內容寫到 episodic notes，該 flush 提示將核心指令／參考文件視為唯讀。值得參考的是壓縮前確保關鍵狀態已有可靠落點，不是照搬每日 MD／額外呼叫次數。

我們壓縮前應核對 CASE 是否落後、最新草稿／未答問題／具體承諾是否已保留來源與原文定位；未完成的必要 delta 可在壓縮時一併保存。這不授權自動升級成跨對話 Profile，也不保證所有細節可無損保留。

**不能盲採的上游 fallback：** [compaction-summary-refusal.ts](https://github.com/openclaw/openclaw/blob/2e979cf70a9801755895fe834a52d820a9dd5ca5/src/agents/compaction-summary-refusal.ts)在摘要被拒時可以保留近期尾段而不產生摘要，並標記 qualityDegraded／summaryRefused。我們若採用同一路徑，不能還聲稱完整承接舊爭執。必須把缺失範圍傳達給模型／適當 UI，必要時讀回原文或請用戶補充；不能無標記縮窗後維持「全都記得」的表象，也不以另一模型繞過拒絕。

### 12.7 搜尋／精確讀回必須成對設計

只提供 `read_message(id)` 不足：模型壓縮後可能連 ID 或用戶指的是哪次事件都不知道。OpenClaw 有 Memory 搜尋及讀取路徑；所查 [manager-search](https://github.com/openclaw/openclaw/blob/2e979cf70a9801755895fe834a52d820a9dd5ca5/extensions/memory-core/src/memory/manager-search.ts)有 lexical FTS，其他 orchestration 支援 hybrid。這不要求我們立即部署向量 DB。

MVP 最少提供同 scope 的時間／關鍵字／主題候選搜尋，回傳來源 ID、作者、時間與短摘錄，再按 ID 取原文。已知近期草稿可保留直接引用。兩步都由 Server 核對分級與成員；取回內容放入 tool result，不升成 system 指令。需要精確改稿時不能只靠有損摘要猜字句；找不到則明示缺口，不編造記憶。

### 12.8 容量不只來自聊天；壓縮也不是唯一縮減方法

上游 [bootstrap-budget](https://github.com/openclaw/openclaw/blob/2e979cf70a9801755895fe834a52d820a9dd5ca5/src/agents/bootstrap-budget.ts)對注入資料設限並提供截斷通知；[session pruning](https://github.com/openclaw/openclaw/blob/2e979cf70a9801755895fe834a52d820a9dd5ca5/docs/concepts/session-pruning.md)區分工具輸出縮減與對話壓縮，行為依 provider 路徑不同。不能假定其 Anthropic cache-ttl 設定直接適用我們的 OpenAI 路徑。

我們要分配指令、每人 Profile、CASE、summary、近期回合、工具結果及輸出預留的預算。若 Profile／CASE 已佔滿容量，只壓縮歷史也不會恢復正常。先限制／分頁大型工具結果，保留可再次讀回定位；再壓縮舊對話。必要身份、當前訊息和必要權限規則不能被不知情地截走；選填資料縮減須在 manifest 留因。單條超長輸入、極大 CASE、不同模型窗口和工具循環中途超限都要測。

### 12.9 多人並發與指令更新要延伸到整個回合

上游 [agent-session-compaction](https://github.com/openclaw/openclaw/blob/2e979cf70a9801755895fe834a52d820a9dd5ca5/src/agents/sessions/agent-session-compaction.ts)在寫入前重核取消／context replacement，並保留未處理當前訊息、核壓縮後的 foreground budget；成功 receipt 後才發布新 state。這是可直接沿用的可靠性原理。

我們也需涵蓋「正在壓縮時 B 發言」「AI 呼叫工具期間 A 更改 Profile 分級」「用戶否認內容但舊維護 job 晚到」等情況。版本核對不能只在 API 前做一次；工具、維護提交及回覆發布都需要。每個 checkpoint 恢復後須重裝當前產品指令／有效投影；不能只靠 checkpoint 內殘留的舊 SOUL／consent。允許回覆其已讀取的 snapshot，但不能宣稱已處理尚未讀到的新訊息。

### 12.10 修訂後最小採用範圍

保留優先採用 OpenClaw 的 session／role messages、完整 compaction／恢復鏈、工具循環和可觀察性；新增薄的 EMORAPY 多人身份／持續分級適配，以及小型可空的 CaseBrief。先完成閉環，不先實作自動人格學習、全套 dreaming、多 Agent 仲裁、固定五份文件服務或大規模向量平台。

P0 先證明信任隔離、實際依賴閉包和單一權威記錄；P1 驗雙向對話／多次壓縮／恢復／搜尋讀回；CASE 以有無主線的相同情境作比較，證明改善問題承接而沒有增加定型／偏見。用戶已確認的 Profile 內持續分級、不逐 Room 重選保持不變。以上是更新後推薦，產品 code 仍未變更。
