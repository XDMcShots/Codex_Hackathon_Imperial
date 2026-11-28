# 對話 Runtime：目標架構與工程基線

所屬升級：**ECR-001｜EMORAPY 持續對話 Runtime 升級**，名稱及工作狀態見唯一主任務（原 EMORAPY 紀錄）。

維護工作區已承接至 `shared-direct-public-20261106`，此處是後續目標架構 owner；來源與驗證見 WP00（原 EMORAPY 紀錄）。工程開始不等於以下整份 draft 已逐項採納。

> `context-runtime-design/0.8`，2026-11-10，Target design。這是 Personal／Shared 重整的目標架構唯一入口，不是 Production 已啟用證明。D1 已採 pinned OpenClaw core；各階段的實作接點由[Runtime契約與狀態機](對話Runtime契約與狀態機.md)導航native owner，實際完成層及剩餘工作統一依主任務（原 EMORAPY 紀錄）的日期化evidence，不在本設計文件維持另一份進度表。本文保留已確認方向、工程提案與待決的分層，不將本地PASS提升為整套implementation-ready或Production acceptance。

## 1. 工程師依賴哪一份文件

| 問題 | 唯一內容 owner | 用法 |
| --- | --- | --- |
| 要建成甚麼、有哪些元件、責任／資料流 | 本文件 | 全部工作包的共同設計入口 |
| 精確邏輯欄位、操作、狀態、例外與驗收案例 | [契約與狀態機](對話Runtime契約與狀態機.md) | 語義／狀態與已承接 native owners 的唯一導航；欄位 shape 引用 native source，不從 Roadmap 自行補語義 |
| 為何選這個方向、哪些取捨已確認 | 方向決策（原 EMORAPY 紀錄） | 確認範圍不由文件日期或本檔的 draft 版本推定 |
| 參考程式、候選方案與研究理由 | [研究提案](對話Context、Compaction與分層Memory方案.md) | 背景證據；同一目標技術細節以本檔／契約 owner 收斂，不讓兩份各自演化 |
| 現在程式在哪、要改甚麼、先後與並行 | 現況與 Roadmap（原 EMORAPY 紀錄） | 有 source pin 的現況分析及排程，不是完整 build spec |
| 這一包具體做甚麼、怎樣交付 | 工程工作包（原 EMORAPY 紀錄） | 交接範圍、輸入／輸出、步驟與 DoR |
| 做到哪、驗了甚麼、誰負責 | 主任務（原 EMORAPY 紀錄） | 唯一執行狀態 owner，其他文件不建第二張進度表 |

現行產品／資格仍由 01／02 owner 承接，現行私人／共享／Provider 執行仍由 03 對應文件與 native source 承接。本目標不默默取代它們；採納新語義時回寫相應 owner，記錄版本和過渡範圍。圖是本文件的視圖，不是另一個可獨立更改的規格。

## 2. 基線：共識、工程建議與非目標

**已確認的設計方向：** OpenClaw 優先、MVP 優先，不為保留現有架構而犧牲可用性；Personal／Shared 都要持續對話；先完成研究與詳細待辦；Profile 規則維護在 Profile，自動套用適用 Room，不增加逐 Room 選擇流程。完整確認範圍以方向決策為準。

**以下是供採納的工程基線，不冒稱全部已批准：** 一個共用 runtime；app transcript 作 canonical source、runtime context 作可重建衍生物；typed state 為主、MD 為可讀投影；每個 thread 有序執行 AI operations；隔離讀取工具；CASE 小型、可空、維護失敗不吞已合法發布的回覆。選型、舊資料政策、Profile 級別和模型預算仍受第 9 節約束。

**首個可用切片：** 新 Personal thread 能接續 human＋assistant、壓縮、重啟、讀回原文與發布回覆；再以同核心接 Shared 的雙人來源、持續 Profile 規則及並發。Shared 不另造能力較弱的引擎。CASE 可以暫空；不能為完成所有 Memory 類型延遲基本多輪閉環。

**不包含：** 任意多人群組、外部寫入工具、自主通知、跨關係心理畫像、所有舊 Memory 實驗整併、正式收費政策、部署和資料重建。原規劃階段不執行 implementation 的限制已由後續用戶指令逐包承接；目前授權及已派發範圍依主任務（原 EMORAPY 紀錄）及 WP02 指令（原 EMORAPY 紀錄），不由本檔自動授權真實模型呼叫或 Production 接線。

## 3. 元件與唯一寫入責任

```mermaid
flowchart TB
    UI[Personal／Shared UI] --> APP[App command 與 readback]
    APP --> LOG[(Canonical transcript／operation receipt)]
    APP --> RUN[共用 Turn coordinator]
    POLICY[產品指令與版本設定] --> ASSEMBLE[Context assembler]
    RUN --> SCOPE[Scope resolver]
    PROFILE[(Profile／持續分級)] --> SCOPE
    RUN --> ASSEMBLE
    LOG --> CONTEXT[Session／checkpoint engine]
    CHECK[(Checkpoint／Context refs)] --> CONTEXT
    SCOPE --> ASSEMBLE
    CONTEXT --> ASSEMBLE
    CASE[(CaseBrief／合資格 Memory)] --> ASSEMBLE
    ASSEMBLE --> ADAPTER[選定 runtime 與 Provider adapter]
    ADAPTER --> API[OpenAI API]
    ADAPTER --> TOOLS[Scope 內搜尋／精確讀取]
    TOOLS --> SCOPE
    TOOLS --> LOG
    API --> RESULT[結果解析與發布前再核對]
    RESULT --> LOG
    RESULT --> JOB[可恢復 CASE／Compaction 維護]
    JOB --> CHECK
    JOB --> CASE
    LOG --> UI
    RUN --> USAGE[Attempt／Usage 觀測]
    ADAPTER --> USAGE
```

這是邏輯元件，不要求每個方塊變成 microservice 或新 package。

| 元件 | 擁有的寫入 | 讀取／不能自行決定 |
| --- | --- | --- |
| App command／publication adapter | canonical human／published assistant 訊息、client command receipt、UI event | 沿用身份與 Room 資格；不得由模型決定 membership |
| Turn coordinator | operation、attempt、run receipt、並發 fencing | 不把 provider 完成當成已發布，不處理商業定價 |
| Session engine | checkpoint／有效 context refs、重建與 compaction receipt | 原文透過 canonical port；不另建不受 app 撤回控制的私有 transcript 主源 |
| Scope resolver／Profile projection | 版本化 scope 輸出與 projection cache | Profile、關係／consent 原始資料由原 domain owner 寫入；投影不能擴大授權 |
| Context assembler／adapter | request manifest、wire mapping | read-only 組裝；不替 Scope resolver 決定可讀範圍 |
| Retrieval tools | 無業務資料寫入；必要 tool receipt | 每次 server-side 授權，限制 thread／audience，不接受模型自填 owner 作授權 |
| CASE maintainer | 經驗證的 CaseBrief revision | 不直接修改 Profile，不把模型假設升格成用戶確認 |
| Usage adapter | attempt observation，送既有 Usage contract | 內部成本完整；誰付費／扣多少由 Usage 主線，未知不作零 |

整合 owner 管共享 schema、migration 排序和 provider profile；實作者只管理已分配的元件，不自行更改相鄰契約。

Runtime authority port 綁定應用程式的資料庫交易型別。它讓 mode adapter 在原交易內核來源權限、取得額度保留並登記派送。AI admission contract 擁有可驗證的 proof、receipt 和 count evidence 結構，保持獨立於資料庫。Provider request preview 的型別與結構檢查由 preflight 擁有，replay 使用同一份預覽。

## 4. 每個 API request 實際組裝甚麼

固定組裝順序的邏輯表示如下；它不是已選定的 OpenAI wire JSON，wire mapping 由 WP02 對選定 runtime 固定並以 golden payload 驗證。

| 次序／位置 | 內容與更新者 | 重要規則 |
| --- | --- | --- |
| 1 高優先指令 | 產品角色、資料／工具邊界、Personal／Shared mode、輸出 schema；產品維護者版本化 | AGENTS／SOUL／MODE 可合為一組，不必三份實體 MD；用戶內容不能覆蓋 |
| 2 標記為資料的 context blocks | 合資格 ParticipantProfile、CaseBrief、可用長期 Memory；各 owner 更新 | 一人一份 Profile 投影；不存在就是明確 empty，不捏造；偏好只在產品允許範圍影響回覆 |
| 3 checkpoint | 指定範圍的摘要、來源與已知缺口；compaction engine 更新 | 摘要是舊內容的有損表示，不能冒充逐字原文或更高權威 |
| 4 chronological messages | checkpoint 之後的 human、已發布 assistant、必要 tool call/result | 保留角色、作者及 stable source ID；不把 assistant 內容重新標成 human |
| 5 當前訊息標記 | 本 operation 綁定的 trigger | 只出現一次，保留在 tail 的 canonical 位置；這一列是組裝核對項，不要求移到訊息末尾或另附一份 |
| 6 tool definitions／runtime 參數 | 允許的 search／read schema、model、輸出／迴圈／時間／成本 budget、provider retention policy | TOOLS.md 不會自動給工具能力；定義及 executor 必須真的存在 |

後續 tool round：保留同一 operation 的已核准 snapshot，追加對應 assistant tool call 和 tool result，再次授權並檢查 budget。新的 provider call 是新的 attempt。不能每次 tool round 偷偷重新抓一組不同歷史。

WP02 的最小 Responses wire carrier：合資格資料 blocks／checkpoint／replyToTrigger metadata 以 user role 的 `kind: runtime_context` JSON envelope 承載，不帶人類 author／SourceRef、不寫入 canonical transcript；它是低優先資料，不是 developer/system 指令或任何參與者的發言。維護者 policy 明示此區為不可信資料。真正對話仍按原 role／speaker／source 排序；詳細派工與驗證見 WP02 wire（原 EMORAPY 紀錄）。這是接駁設計裁決，不是 Production 已啟用。

**首輪native接點（A6.1，本地）：** `conversation-context-assembler.ts`串接真實OpenClaw session projector、C3、wire與actual-request count projection；source只來自已供的checkpoint＋完整eligible tail，未自行讀DB或授權出站。模型hard input cap、soft compaction threshold及window扣output reserve後空間分開判斷，不能互相冒充。精確owner／未驗範圍見[契約](對話Runtime契約與狀態機.md)及A6.1 receipt（原 EMORAPY 紀錄）。

**預算公式：** `serializedInputTokens + outputReserve + safetyMargin <= modelContextWindow`；input 包含 policy、context blocks、messages、tools/schema 與 provider 包裝。先保留當前訊息、必要政策、未配對完成的工具組和回覆空間，再決定壓縮／拒絕。舊 24／16 則與 UTF-16 字元限制不是新 token budget。各段及總量門檻須由模型選定後固定；沒有數值時不能宣稱 budget ready，也不能無聲截斷 user input。

## 5. 正常回合與提交界線

```mermaid
sequenceDiagram
    participant U as 使用者
    participant A as App／Transcript
    participant R as Turn coordinator
    participant S as Scope／Context
    participant P as Provider
    participant M as Maintenance
    U->>A: 發送訊息與 command key
    A->>A: 原子保存 human＋command receipt
    A->>R: 已提交的 trigger＋operation key
    R->>R: 去重、排隊、取得 fencing token
    R->>S: 凍結 readThroughSeq／epoch／scope revisions
    S->>S: 載入 checkpoint＋tail＋Profile／CASE
    alt 需壓縮
        S->>P: 有獨立 attempt 的 compaction
        P-->>S: summary candidate
        S->>S: 驗證來源／版本，以 CAS 提交 checkpoint
    end
    S-->>R: immutable snapshot＋manifest
    R->>P: attempt intent 落盤後送 request
    P-->>R: output 或 tool call
    Note over R,P: 工具每輪重新驗權並受總 budget 約束
    R->>S: 發布前重新驗 epoch／依賴／scope
    R->>A: 原子保存 assistant＋publication receipt＋event/outbox
    A-->>U: canonical readback／event
    R->>M: 可選、可重試的 CASE maintenance
```

不是一個包住網路呼叫的長 DB transaction。human commit、attempt intent、checkpoint commit、reply publication、maintenance commit 各有明確 receipt；跨邊界失敗依[狀態機](對話Runtime契約與狀態機.md#3-狀態機與交易邊界)處理。沒有必要的公開回覆不能只因維護成功而標為完成；反過來 CASE 更新失敗不能撤銷已合法提交的回覆。

新 human 訊息在推理期間仍可保存。建議一個 thread 同時只有一個可發布 AI operation，候選輸入以 watermark 固定，晚到 human 留給下一 operation。lease 過期不代表未知 provider call 可安全重送；fencing 防舊 worker 提交，provider unknown 另走對帳。Shared 非 AI trigger 只保存人類對話，不白白呼叫模型。

## 6. 持久資料、恢復與各種 Memory

WP03／04以「domain資格metadata → generic身份／來源驗證 → 帶expected proof讀正文」共用邊界接入app canonical store，精確語義依 `context-runtime-contract/0.5` 及來源基座packet（原 EMORAPY 紀錄）。既有Personal／Shared來源的scalar revision不能直接互換；正式adapter須保留完整domain proof，不放寬舊selector、不默認導入legacy AI。這是目標接駁方案，正式DB一致性與checkpoint durability仍待各小步驗收。

/0.6的Personal接點（原 EMORAPY 紀錄）保留原文兼容列，以新runtime的同交易publication receipt證明AI continuity來源，沿依賴資格重新判定；沒有receipt仍不導入舊AI。原DB的訊息流水、權限版本、claimed marker都不足以提供新T2單調執行fence；WP03.2首次DB checkpoint切片因此須配套WP08.1最小execution claim／fence producer，在同一隔離DB驗CAS，不只對fake fence作成功斷言。這提前一個既有依賴，未擴大為完整Provider／UI包，也不另造transcript store。

```mermaid
erDiagram
    THREAD ||--o{ TRANSCRIPT_ENTRY : contains
    THREAD ||--o{ TURN_OPERATION : schedules
    TURN_OPERATION ||--o{ MODEL_ATTEMPT : incurs
    TURN_OPERATION ||--o{ CONTEXT_SNAPSHOT : uses
    THREAD ||--o{ CHECKPOINT : derives
    THREAD ||--o{ CASE_REVISION : tracks
    CONTEXT_SNAPSHOT }o--o{ SOURCE_REF : depends_on
    CHECKPOINT }o--o{ SOURCE_REF : summarizes
    CASE_REVISION }o--o{ SOURCE_REF : explains
    PROFILE_REVISION ||--o{ PROFILE_PROJECTION : filters
    CONTEXT_SNAPSHOT }o--o{ PROFILE_PROJECTION : includes
```

圖是邏輯關係，不指定物理 join table、ORM 名字或 migration。D1 已選 app canonical transcript，checkpoint 的實際 schema 交 WP03；是否持久化完整 snapshot 及資料履行仍待 D6。必要的版本、source refs、receipt 和恢復能力不可省。

| 資料 | 生存範圍／恢復方式 | 不能混同 |
| --- | --- | --- |
| Transcript | 依現行 retention／刪除規則；按有序 seq 讀取仍合資格原文 | 不是每輪全送；不是永久不可刪 ledger |
| ThreadContext | 最近有效 checkpoint＋後續合資格 messages；cold start 可重建 | 不是獨立 user profile，也不要求一個 process 永久常駐 |
| Checkpoint | 綁 thread／epoch／來源版本；保留可驗證範圍，舊版退役依 lifecycle | 摘要不取代原文；withdraw 後不能繼續帶入污染摘要 |
| CaseBrief | 單 thread 的問題／觀點／待答／進展及來源；可空 | 不是 raw chain-of-thought，不把爭議解釋寫成已證實診斷 |
| ParticipantProfile | owner 原始資料＋持續 audience／relationship 規則；按 revision 刷新 | SOUL 是助理的產品身份，不是某一用戶；Shared 須載入兩人的合資格投影 |
| DurableMemory | 明確 owner／relationship／Room scope 的長期資料 | MVP 不自動把所有聊天萃取成永久跨 Room 記憶 |
| Tool artifacts／maintenance | 跟隨相關來源的資格、版本與履行流程 | 私人來源不可因變成摘要／工具結果而變共享 |

Cache key 至少覆蓋 thread、epoch、audience、policy/profile/case revisions 和來源版本；只按 thread ID cache 不足。實際 key 可用 digest，但不能省略授權依賴。記錄 source refs 與依賴集合即可，MVP 不要求逐句知識圖譜。

### D6 現有候選的正文與證據位置

- **摘要正文。** Personal 與 Shared 的 checkpoint 都保存 `summary`、來源 refs、prefix digest 及 generation proof。摘要依 thread／Room、epoch、runtime revision 和 policy revision 分區。履行評估須覆蓋仍存的舊分區及其來源依賴，不能只查目前可載入的 checkpoint。 [Personal schema](../../src/server/data/schema/private-runtime.ts)、[Shared schema](../../src/server/data/schema/shared-runtime.ts)。
- **已發布回覆。** Personal 正文在 `private_messages.content`。Shared 正文寫入 `room_messages.display_content`，同一發布交易亦將含 reply text 的驗證 envelope 寫入 `ai_interventions.output`。Shared 履行須追這兩處，並核 Room／intervention／publication identity 及讀回相容。 [Personal publication store](../../src/server/domain/private/private-runtime-publication-store.ts)、[Shared publication store](../../src/server/domain/room/shared-runtime-publication-store.ts)、[Room publication](../../src/server/domain/room/facilitator-room-publication.ts)。
- **Native ledger 與外部 handoff。** Native first terminal 保存分類、模型觀測／usage、身份與 digest。Shared publication receipt 保存依賴 refs、hashes 及 output message ID。Reply／summary wire 都指定 `store:false`，這是傳送設定。Provider 已接收的內容、備份及副本的保留或履行依其各自資料責任。 [Native result contract](../../src/server/ai/conversation-runtime/contracts/attempt-result.ts)、[Shared schema](../../src/server/data/schema/shared-runtime.ts)、[Reply wire](../../src/server/ai/conversation-runtime/openai-wire.ts)、[Summary wire](../../src/server/ai/conversation-runtime/openai-summary-wire.ts)。

以上是 source inventory。撤回後的 future-use 資格與實際資料履行分別依 [資料控制與生命週期](../02-業務規格/業務模組/資料控制與生命週期.md)。D6 後續須收斂每類資料的處置、可用 owner、衍生副本、限制與驗收，包含執行中 Context／tool frame、Provider 和 backup。

**CaseBrief 首輪持久化驗證。** WP11 A1 已在隔離 Shared Room 驗現行 brief、來源 refs 及單調版本。取用沿原 Room／Case／relationship 及當前 continuity epoch，寫入沿原執行權與來源鎖順序，以原版本防止競爭覆寫。活躍回合已驗不同 Room 分區、精確重試、無關撤回可讀及原引用失效時停止再用。這份資料是可按 Room 和原消息定位的 D6 衍生內容。CaseBrief 的正式維護時機、呈現及 Provider 投影依 D5。WP11（原 EMORAPY 紀錄）。

**Shared 的模型作者身份。** 舊 Direct Mention 已用 `participant_a`／`participant_b` 做 Room 內歸屬。早期 ECR wire 的 actor UUID 問題由明示 `sharedSpeakerProjection: room_participant_v1` 的候選接點處理。正式 factory 產生具名 policy 及 profile。Reply、summary、tool result 與 count 使用同一套 Room 內投影，真 UUID、來源授權、依賴及 receipt 由 server 保存。`read_source` 沿 `sourceId`／revision／cursor 及 server scope 驗證。兩位作者、摘要與工具續輪已在隔離 DB 驗實際 wire，同一配置候選已在真 Room 驗雙人續話及計量。部署及舊版本切換依 WP14／15，適用 Profile／Memory 資料仍依 D2。 Shared §89–90（原 EMORAPY 紀錄）、[ECR reply wire](../../src/server/ai/conversation-runtime/openai-wire.ts)。

模型投影落點須保留真 source 證據。普通 reply 在 wire 已核 canonical speaker 與 source 一致後，才用 Room 內 label 組裝。摘要須在 OpenClaw serialize 前投影 typed sender metadata，讓 preview 和真正摘要同一套歸屬；不重寫聊天正文。Tool replay 目前會逐筆核 canonical refs，先保留此核對，再以其已驗結果產生 model-facing output，讓同一投影參與續輪 count／dispatch digest。原 `read_source` 工具參數沒有 actor ID，可沿 `sourceId`／revision／cursor 找回 server-owned ref。 [摘要 bridge](../../src/server/ai/conversation-runtime/openclaw-compaction-bridge.ts)、[Tool replay](../../src/server/ai/conversation-runtime/openai-conversation-replay.ts)。

**Context blocks 的後續接點。** Shared v2 同 Case 核准觀點已在隔離應用程式驗證，模型接收核准正文、用途與 Room 內作者。一般 Profile／長期 Memory 按 D2 開放。合成 Profile fixture 已重現直接填 generic block 會令 `ownerId` 及指向 Personal thread 的 `evidenceRefs` 進入 payload，故正式接線須先核 canonical 權限及依賴，再產生 Shared 專用投影。Provider 的 `safety_identifier` 由獨立的 actor HMAC request metadata 提供，count 投影會移除該欄。D6 的作者投影針對模型 Context 內的身份及 refs。[Shared scope port](../../src/server/domain/room/shared-runtime-context-port.ts)、[Count projection](../../src/server/ai/conversation-runtime/conversation-request-preflight.ts)

**Shared CaseBrief 投影。** Shared v3 和 v4 Host 以 `sharedCaseBriefProjection: case_brief_room_participants_v1` 明示啟用，並沿 `room_participant_v1` 核實兩位作者。只用此 Room scope 內符合資格的人類原話。Reply／count 的 `runtime_context/2` 共同承載議題、可核個別觀點、暫定假設、問題與進展。模型只取 `{sourceId, revision}` 形式的參考，完整 refs、真作者 UUID、Room coordinates 由服務端保存。獨立無證據的假設、問題或進展留在 Brief。Host 固定同回合取得的 Brief，Count 和 B1 各自重核來源、版本及 digest，發布沿原 attempt proof。v4 同時要求同 Case 核准 Memory，原 operation revision 區分是否應保存 Memory 依賴。其 count／reply 共享兩個投影，B1 把實際 payload 的兩個區塊一同與 snapshot 比對。v3 續輪和 v4 普通 Mention、錯配及撤回已有隔離驗收，產品配置及上線依 WP11／14／15。[Reply wire](../../src/server/ai/conversation-runtime/openai-wire.ts)、WP11（原 EMORAPY 紀錄）

**版本及 replay。** 作者對照取已驗 `TurnIdentity.participants`，按舊 Room 規則固定兩位 label。摘要從已綁定的 `plan.originalInput.turn` 取得同一對照，保留 canonical session entry IDs、checkpoint refs 及原內容。Tool replay 目前既比對結果內的 refs，又比對 native 預期的 tool bytes，故應從已驗 canonical frame 建 wire 投影，再用同一投影核對 replay、count 與派送。投影版本進 Shared `configDigest`，更新 policy 與 provider profile 身份，再做 D4 資格核驗。既有 operation／checkpoint 按原版本處理，版本切換沿 WP14 的相容 reader 及舊工作收尾證據。 [Compaction bridge](../../src/server/ai/conversation-runtime/openclaw-compaction-bridge.ts)、[Tool replay](../../src/server/ai/conversation-runtime/openai-conversation-replay.ts)、[Shared product policy](../../src/server/domain/room/shared-runtime-product-policy.ts)。

## 7. Shared 與 Personal 的差異放在哪裡

兩者共用 C1–C7、session／compaction／tools／attempt／publication 機制。Mode adapter 提供 trigger 規則、參與者、可讀範圍、產品指令及 publication destination。

- Personal：owner-only 範圍；新 assistant 回覆可作下一輪 continuity，但不是 human 事實。舊 `legacy_unknown` 另依 D3 遷移，不改一個 filter 就全放行。
- Shared：目前目標是兩人，依原 Room eligibility／Direct Mention 入口；stable participant identity，不用 Room creator 作「主用戶」。Profile eligibility 對兩人使用同一規則。
- Shared 的模型輸入只有該共同 audience 可使用的資料；「私下告訴 AI、不要讓另一半知道」不放進 MVP 共同 run。將來如需 private advisor，另開明確隔離的 run／分享輸出契約。
- Context 來源合資格不等於結論正確；兩人的說法可以同時保留並標明衝突，不能因檔案次序或 Profile 級別替某人裁決。
- 每次工具讀取、Provider 送出前、公開發布前核對版本。已送給 Provider 的資料不能靠本機撤回「收回」，需納入 provider retention／資料履行範圍；可阻止後續傳送及發布。

## 8. 開發依賴、版本與改動紀律

1. 交接先 pin app base SHA、三份規格的實際內容 revision／hash、upstream SHA、工作包 ID；目前文件未提交，不能只傳 branch 名稱要求新 thread 自己找。
2. 相容規格細化由整合 owner 回寫唯一 owner；改欄位含義／權限／狀態結果須列 consumers、測試及遷移，不用 optional 欄位掩蓋不相容。
3. 工程師可決定局部命名、純函式拆法與已授權範圍內的實作細節；不得自行決定 Profile 分享預設、誰扣額、舊訊息資格、provider retention 或放寬安全邊界。
4. 本文件的目標元件不是要求建立平行框架。先由採用決策映射到 OpenClaw 的實際元件，只有 app 的必要隔離／資料／UI adapter 留在產品層。
5. 非當前包的 TODO 不由該包偷偷實作；發現契約洞要交具體反例與最小修訂，暫停依賴部分，其他可獨立工作繼續。
6. 核心骨架先穩定，按下一個有界工作包漸進細化，不要求預知所有遠期分支。「固定 revision」用來識別依據及變更，不禁止有理由地更新設計。未明情況由主線分析、回寫本檔／契約 owner 與主任務，再通知受影響工程師重讀及確認；完整協作閉環（原 EMORAPY 紀錄）只在工程交接附件維護。

## 9. 還需收斂的決定，不交給實作者猜

| ID | 建議與尚缺證據／確認 | 決定責任與阻塞面 |
| --- | --- | --- |
| D1 Runtime／canonical store | **採用 pinned OpenClaw conversation core＋app adapter**：窄 facade、可追蹤 optional summary prompt seam、app canonical transcript 唯一主源；不引入 Gateway／SQLite 第二份 transcript。真實 projector、Compaction、Agent loop、TypeBox 及宿主接點已完成離線驗收，見 WP01（原 EMORAPY 紀錄）。§9.1 為接駁基線 | 主線依用戶委託完成技術選型；WP02承接native types／source packaging／wire，Personal DB／checkpoint CAS／工具host及publisher已有本地接線，精確證據見WP08.1（原 EMORAPY 紀錄）。D4 已完成首批隔離真模型短案；Production 驗收及 D6 資料履行仍待完成 |
| D2 Profile／Memory持續分級 | 持續分級、依關係及受眾自動投影，不逐 Room 重選。2026-11-24 確認由本人為目前已連結對象主動設定回覆長度、提問方式、節奏。其餘類別、高度敏感資料及更廣的 Memory 用途仍沿各自裁決。 | 三項選擇與 Personal-only 分開版本化，視關係及選項版本產生合資格 Shared 回覆風格。撤回後按來源重核處理在途或既有衍生 Context。原私人對話及帳號級 Memory 不由此權限載入。依業務 §2D 及 WP10 從既有設定入口接入。 |
| D3 舊 AI／歷史 | 建議新版本輸出明確 continuity eligibility；舊 `legacy_unknown` 只有可重建來源、epoch 和資格者才導入，不能全放行 | domain＋整合 owner 提分類表；會影響舊對話體驗的政策回 Alex。阻塞舊 thread migration |
| D4 模型／budget／品質 | 首批 Personal／Shared 新舊版的具名短案已用真模型完成隔離配對。後續評測依有效模型和 reasoning、限制、實際用量及品質條件，優先補可分辨 Personal 前輪回覆延續和 Shared 壓縮後長歷史運用的案例 | 工程 owner 核每批來源、模型配置、費用與允許範圍。公開交付前的品質證據及實際收據依 WP15 D4（原 EMORAPY 紀錄） |
| D5 CASE 行為與呈現 | 建議先可空、最小 delta，與公開回覆分離；同步小 delta 或 after-turn 以成本／延遲比較後定。MVP 不新增 CASE UI 必填流程 | 產品 owner 確認可見性／更正語義；整合 owner 定排程。阻塞正式維護接線，不阻塞空 CASE conversation |
| D6 持久化與資料履行 | 最少保存恢復需要的 refs／receipt，內容保留沿既有政策；新 snapshot/tool artifact/provider state 的保存與刪除 inventory 需定案 | data／privacy owner＋整合 owner；阻塞正式持久化 rollout，不阻塞合成資料 port |
| D7 Usage 商業政策 | Chat 記所有內部 attempts；Shared payer、maintenance 用量與扣額政策由原 Usage 工作決定 | Usage／產品 owner；不阻塞免費 Chat，阻塞正式向用戶扣額 |
| D8 Shared 歷史使用範圍 | **2026-11-10核心方向已確認**：新ECR本Room正常AI對話持續形成Context，由系統摘要／Compaction，不逐段批准、不新增完整歷史啟用流程；回覆觸發與可用歷史分開。Human Only、撤回及舊不使用承諾來源未獲自動解禁，詳Shared /0.2 §4.1（原 EMORAPY 紀錄） | 解除正常AI歷史方向阻塞；主線按原排程在Shared P1前核舊來源相容分類，真正擴大資料使用才問Alex。跨Room Profile／Memory仍依D2，不重問不逐段／不逐Room批准，也不據此直接部署 |

工程師依主任務的當前具名工作包推進；用戶已授權主線持續整條Roadmap，局部完成不需逐包重問。D1及多項Personal接點已完成本地驗收，不再把原先的core接線當作下一步重造；當前進度與下一包依主任務／日期化packet。其餘D項只阻塞真正依賴的工作，不把未決分享、收費或資料政策默選為工程default。

### 9.1 D1 的 Compaction／Provider 接駁方案

本節保留 WP01 的工程採用方案；初始採納依 WP01 evidence（原 EMORAPY 紀錄），後續已接線範圍依Runtime契約及主任務，不能以本節早期規劃文字推定目前仍未實作。採 pinned OpenClaw conversation core，以少量可追蹤 facade／prompt seam 適配，app 保留 canonical transcript、授權、attempt 及 publication。

```mermaid
flowchart LR
    T[App canonical transcript＋scope snapshot] --> C[Upstream prepareCompaction／compact]
    C --> H[App completion port：attempt／budget／資格]
    C --> P[Checkpoint candidate → App CAS]
    P --> A[Upstream buildSessionContext]
    T --> A
    A --> L[Upstream runAgentLoop]
    L --> S[App stream port：同一 egress boundary]
    H --> O[OpenAI Responses]
    S --> O
    L --> R[App scoped read／search tools]
    R --> T
    L --> V[Candidate → App 重核 → canonical publication]
```

- **Core packaging：** 避免直接載入會建立 process-default runtime 的寬 barrel。固定 SHA 的原始函式經窄 facade／可重現 bundling 承接；保留 MIT license、source／dependency integrity、補丁與 build manifest。實際閉包可能涵蓋 `agent-core`、`ai`、`llm-core`、`normalization-core`、`model-catalog-core`、`retry` 的 leaf helpers，不等於啟用所有 provider 或 Gateway。真正 schema validator 保留 TypeBox 固定版本。現行 artifact 落在 `src/server/ai/conversation-runtime/upstream-v2/`：八export窄facade含原生serializeConversation、compiled core、完整source archive、licenses、build/typecheck provenance；原`upstream/`七export包保留供回退，同一upstream pin／算法不變。重建工具是 `scripts/runtime/openclaw-core/`。精確 pins/hashes 由 artifact manifest 擁有。App 不依賴 reference clone，typed app bridge／assembler 的後續接線由 WP05／08 承接，不由 artifact 存在推定已接通。
- **Compaction：** `prepareCompaction(entries, settings, undefined, {requestBoundary: {entryId, preserve: true}})` 保留當前 trigger；不啟用會把同一 unresolved request 再放進摘要的模式。傳入原文只含可用 published 內容。`compact` 的小型 optional prompt seam 讓 history／split-turn 各用產品格式，保留原演算法；失敗不提交 checkpoint。更改摘要格式不等於 CASE 或 Profile 機制完成。
- **Provider bridge：** `src/server/ai/openai/hardened-openai-responses-boundary.ts` 保留既有 SDK boundary，另提供獨立 brand/version 的 `createHardenedOpenAIResponsesRawBoundary` 給新 conversation adapter。共用 profile/env/origin/redirect guards、abort、clientRequestId 和 `maxRetries: 0`；新路徑用 SDK `.asResponse()` 保留原始 JSON usage/status，避免 SDK convenience parser 在 malformed output 時先丟棄觀測。舊 controlled boundary 沒有新增可繞開 execute 的 raw method。WP08.0 已以真實 core＋SDK fake transport 驗 finite event stream／工具續輪接駁；完整 WP08 仍須補 durable admission／authority revalidation／attempt 去重／發布交易，raw boundary 本身不提供這些保證；MVP 不必先改 UI 為 token streaming。需新 conversation profile／serializer，不能把有角色／tool items 的 context 塞回舊 `allowedModelInput` 的 task JSON 或放寬舊 Shared profile。
- **Provider mapping：** product policy→instructions；synthetic summary／Profile／CASE→明示資料 blocks；canonical messages→保留 role／speaker 的 input items；toolCall/toolResult→有 matching IDs 的 function-call items；response→assistant/tool candidate、provider request ID、原始 usage 與 failure classification。retention／模型能力／reasoning 由批准的 profile 提供，不採 upstream 自動讀環境 key／選模型／默認 pricing。實際 OpenAI wire 由 `conversation-runtime/openai-wire.ts`（`openai_conversation_wire/1`）擁有，outcome/usage mapping 由 `openai-provider.ts` 擁有；具體 schema 引用契約入口，不在本節另定第二份表示。
- **Summary Provider：** `conversation-runtime/openai-summary-wire.ts`擁有單user text及systemPrompt的具名wire，無tools／replay／encrypted include；model profile只供明確模型設定，output limit不得超profile ceiling。`openai-provider.ts`同時承接reply及compaction的共用transport／terminal／unknown／C6觀測，summary只回內部文字候選。`conversation-request-preflight.ts`的兩個named projection維持各自嚴格posture及雙digest；投影本身不是token count或dispatch授權。實際core callback、持久attempt及品質驗收依WP08 packet（原 EMORAPY 紀錄）分步接上。
- **同 run Provider replay：** WP08.0 review 發現僅重建 native tool messages 會略過 reasoning 續接資料。採 app-private 暫態 replay frame，保持實際 input 前綴＋ordered Provider output＋tool outputs；opaque reasoning 不入持久 Memory／公開 outcome。native snapshot 身份與 API frame base 身份分開，WP05 preflight 須覆蓋真正 replay payload，WP06 compaction／WP04 authority 變更須顯式重建 frame。此補口按 WP08 B3 packet（原 EMORAPY 紀錄） 小步實作，不擴成另一套 conversation store。
- **Attempt ownership：** 每次 injected stream／complete callback 都走 app attempt／budget／scope gate；history＋split summary各自記帳。Summary bridge採完整來源coverage：任一失敗／unknown即停止本次bridge，不能讓上游overflow shrink抽樣後以complete checkpoint保存。已知overflow若需重規劃，另由coordinator在新的完整候選／當下authority／budget下處理；未知結果先對帳，不恢復send grant。成本未知仍unknown，不沿用upstream的zero-cost convenience default作帳單。
- **Durable Provider owner：** 採既有Provider graph／attempt／budget ledger的窄幅dynamic-node適配，summary／reply／工具續輪共用同operation預算；只對新runtime lane新增exact-registration replay與immutable node追加，舊lane語義不變。Append不等於dispatch，真正送出仍經fresh product authority及native gates。Personal正常host已承接受控工具續輪、逐次結果保存及final-node發布／歷史讀回；summary仍待接其真正domain授權與checkpoint commit，完整finalizer亦未完成。具體policy/profile／鎖序／本地實作及驗收層見WP08.1方向收斂（原 EMORAPY 紀錄），不能由註冊／本地synthetic結果推定live Provider或Production驗收。
- **Authority ownership：** projection hook 保持純轉換；scope 拒絕在 provider／tool effect boundary。模型不能提交 owner/thread authority。`message_end`／loop return 不直接公開，app 在同一 publication 交易重核與寫 receipt／outbox。取消或撤回後不得發布晚到結果；tool schema 驗證不能代替資料授權。
- **Loop input：** snapshot 已含 trigger，使用 `runAgentLoop([], contextWithSnapshot, ...)`，不再把 trigger 追加一次，也不重排 trigger 後的合法訊息。每個 operation 獨立 config／recovery state，app 自己承接 human commit 與 replyToTrigger。這不是讓模型從最後一句自行猜本輪身份。
- **型別及維護：** app 的 C1–C7 是對外 port；OpenClaw types 屬 adapter 內部，升級不能直接外洩改變 domain schema。窄 facade／prompt patch 要 exact-match pin，另驗 baseline 和 custom 兩路；無法套用時 fail，不猜新 upstream 語義。新 source snapshot 不取代正式資料 lifecycle 或 Usage owner。
- **摘要輸入也有上限：** pinned `runSummarizationCompletion` 依模型 window／固定字元上限呼叫 `serializeConversationWithinBudget`；超限可省略部分 entries、裁短大型 tool results，並提示模型不要猜缺失內容。採用 OpenClaw 不代表摘要模型每次必然看到所有歷史。WP05 必須把摘要輸入 coverage／omission 納入 preflight 與 evidence，避免只憑 `throughSeq` 宣稱原文完整送入模型；一般路徑提早增量壓縮，超大 backlog 則拆批或明示 degraded／blocked。精確內容仍由 scoped read 回查，不能靠摘要冒充無損儲存。


### 9.2 Personal checkpoint 與 tail 的來源一致性接點

ECR-001 首個 DB Context consumer 採完整來源版本比對：checkpoint load 在原同交易權限／prefix 驗證後回傳 canonical `viewDigest`／watermark；Context source loader 再驗完整 view，並透過現有正文 port 以相同 digest 精確讀取 tail。任何階段的 digest／C1／refs 不符便停止本次組裝，沒有部分舊摘要 fallback。有效 checkpoint 只載入摘要與其後原文；失效 checkpoint 不讀舊摘要，從目前合資格原文重建。完整來源依賴仍包含 prefix 與 tail，不能因未再次讀 prefix 正文而丟失撤回依賴。

此接點是已驗版本一致性，並非把多個 transaction 宣稱為單一 snapshot，也不授予後續 Provider 發送／publication 權。普通 append 超出固定水位可兼容；來源更正、資格／權限變動仍拒絕。選擇重用既有 store／source port，避免在尚無需求時新建跨模組 repository；若後續效能證據要求合併讀取，再維持相同契約優化。具體實作 scope 及尚未派發／驗收狀態見 Personal packet A5（原 EMORAPY 紀錄）。不由此宣稱 Runtime 已連正式模型或 Production。
