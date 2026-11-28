# 對話 Runtime：契約與狀態機

> `context-runtime-contract/0.48`，承接正常Compaction、Provider／工具續輪、持久attempt／恢復及Personal正式constructor。Personal空Profile切片已有native、compiled HTTP及Browser多輪／reload／re-login的本地合成證據；S1/S2有效偏好與中途變更收尾已有本地native證據，精確狀態及scope依主任務與私人來源packet。既有批准私人Memory的正式constructor亦已本地驗收；Shared、新Profile／CASE、完整長context／Usage、遷移、真模型品質及Production出口仍未完成。歷史來源reader驗收綁 /0.5，WP08.0綁 /0.4，WP02綁 /0.2。配合[目標架構](對話Runtime目標架構與工程基線.md)，本文件擁有產品語義與狀態機；已承接欄位的 exact shape 由下列 native owner 擁有，不維持第二份可獨立修改的 TypeScript 定義。離線交付及主線驗收見 WP02 receipt（原 EMORAPY 紀錄）、WP08 receipt（原 EMORAPY 紀錄）、WP08.1 DB／host紀錄（原 EMORAPY 紀錄）及WP06正常host驗收（原 EMORAPY 紀錄）。各owner已有的本地DB證據不等於live模型、完整產品整合或Production驗收；未承接能力及政策依主任務保持pending。

| 契約／接點 | Native owner | 當前邊界 |
| --- | --- | --- |
| C1 身份／SourceRef | [turn.ts](../../src/server/ai/conversation-runtime/contracts/turn.ts) | schema本身不授權；Personal真principal／DB claim及來源mapping已有本地consumer，Shared接線仍待完成 |
| C2/C3 投影／Context | [context.ts](../../src/server/ai/conversation-runtime/contracts/context.ts) | 已投影文字 Profile、CASE、checkpoint＋tail；owner-private Memory已經本地full host／衍生失效驗收，正式constructor亦已本地驗收（M2C），Shared不得採用此私人投影 |
| C4 讀取工具 | [read-tools.ts](../../src/server/ai/conversation-runtime/contracts/read-tools.ts)、[scoped executor](../../src/server/ai/conversation-runtime/scoped-read-tools.ts)；ToolCall 重用 context.ts | 真Personal DB來源讀回／分頁／lexical search已接正常host；普通參數錯誤可有界修正，來源／權限失效停止舊frame；Shared真port仍待接線 |
| C5 CASE／Reply | [case.ts](../../src/server/ai/conversation-runtime/contracts/case.ts)、[outcome.ts](../../src/server/ai/conversation-runtime/contracts/outcome.ts) | 公開回覆的 delta 固定為 null；Shared 發布後維護資格、單次派送及首次模型終態與 Brief 更新同交易已隔離驗收；正式工作執行由 WP11 接續 |
| C6 attempt observation | [outcome.ts](../../src/server/ai/conversation-runtime/contracts/outcome.ts) | producer attempt/2，reader兼容v1；實際tier及cache-write／TTL nullable；rateRevision=null，非 Usage ledger |
| C7 失效／revalidation | [invalidation.ts](../../src/server/ai/conversation-runtime/contracts/invalidation.ts) | typed observation port；Personal checkpoint CAS及publisher由各domain owner重核，完整失效／恢復協調仍待接線 |
| Request／Provider adapter | [openai-wire.ts](../../src/server/ai/conversation-runtime/openai-wire.ts)、[openai-provider.ts](../../src/server/ai/conversation-runtime/openai-provider.ts) | `openai_conversation_wire/2`；checkpoint模型投影只含id／revision／throughSeq／summary，完整來源驗證仍在app；raw boundary保留SDK parsing前觀測，本地synthetic驗證 |
| Core loop／private replay | [openclaw-loop-bridge.ts](../../src/server/ai/conversation-runtime/openclaw-loop-bridge.ts)、[openai-conversation-replay.ts](../../src/server/ai/conversation-runtime/openai-conversation-replay.ts) | 真實 pinned core＋SDK fake fetch驗通；暫態request preview、完整C6、read-only tool續輪；每次outcome await對應native handle持久確認後才交core／tools。Personal多node工具host／final-node publisher本地接通，live evidence仍待完成 |
| Actual request／count projection | [openai-conversation-replay.ts](../../src/server/ai/conversation-runtime/openai-conversation-replay.ts)、[conversation-request-preflight.ts](../../src/server/ai/conversation-runtime/conversation-request-preflight.ts) | 首輪preview與transport共用producer；實際payload及input-count投影分別hash；本地injected count已連B1，正式live計量未接，投影本身不授發送權 |
| Conversation Context assembler | [conversation-context-assembler.ts](../../src/server/ai/conversation-runtime/conversation-context-assembler.ts)、[openclaw-session-projection.ts](../../src/server/ai/conversation-runtime/openclaw-session-projection.ts) | 真core checkpoint＋canonical tail；首輪及工具續輪actual request／counter綁定，共用budget不變量；續輪只刷新snapshotId／budget／manifest，保留原frame受保護內容。ready／pressure／blocked；已接有效私人偏好及typed Memory carrier，CASE仍empty；真模型計量與完整Memory產品驗收尚未完成 |
| Compaction候選接線 | [openclaw-compaction-bridge.ts](../../src/server/ai/conversation-runtime/openclaw-compaction-bridge.ts) | 真compact、完整來源比對、history／prefix、觀測保留；正常host已驗兩phase、跨回合增量及同run多pass→B1/B2→generated checkpoint→fresh reply；長prefix、工具後容量恢復、同run多episode／pass及tool上限、三個失敗出口、兩條未issued-tail的lease恢復及live claim下未採用checkpoint的直接B1拒絕已本地驗收（精確來源限制依WP06 §35.1）；其餘容量邊界及完整產品出口仍待完成 |
| Compaction共用資料契約 | [compaction.ts](../../src/server/ai/conversation-runtime/contracts/compaction.ts) | phase／source／proposal／candidate等中性shape及summary／input-manifest digest；Private原exports作相容入口，私人generation schema／binding／authority留原domain。沒有改變C1–C7語義或wire版本，亦不代表Shared checkpoint已接通；抽取證據依Shared P2.0紀錄 |
| Execution共用接點 | [execution port](../../src/server/runtime/conversation-runtime-execution-port.ts)及[Private adapter](../../src/server/domain/private/private-runtime-execution-port.ts) | 中性prepare／acquire／claim／reconcile／owned stop契約，Private adapter委派原store及映射actor身份。prepare receipt只表達既有意圖，不含尚未捕捉的readThroughSeq；真水位仍由acquire後C1承接，原Private公開receipt保留。共同queued分支以requestingOperationId綁定本次意圖，Shared核精確requester資格後才恢復零B1前驅，不代原actor授模型權。Shared prepare／owned stop／零B1恢復已本地驗收，完整paid恢復及Shared adapter仍未接通。C1–C7與wire版本不變，接點證據依Shared P2.1a及P2.3a–c紀錄 |
| Context共用接點 | [context port](../../src/server/runtime/conversation-runtime-context-port.ts)及[Private adapter](../../src/server/domain/private/private-runtime-context-port.ts) | canonical讀取、含已驗checkpoint的load、domain固定capture與fresh來源核對；原Private loader／authority保有內容驗證與權限，common不讀私人Memory欄位。C1–C7語義與wire版本未改；Shared歷史adapter已接下列Shared Context owner，跨Room分級仍待D2。抽取證據依Shared P2.1b紀錄 |
| Checkpoint共用接點 | [checkpoint port](../../src/server/runtime/conversation-runtime-checkpoint-port.ts)及[Private adapter](../../src/server/domain/private/private-runtime-checkpoint-port.ts) | 僅generated prepare／commit，中性source／candidate及成功checkpoint投影；Private完整proof／CAS／權限仍原store，committed／noop不合併。C1–C7與wire版本未改；Shared metadata／prepare已另有domain owner，真generated commit及共同port完整接線仍待完成，抽取證據依Shared P2.1c紀錄 |
| Shared checkpoint來源前綴 | [Shared mapper](../../src/server/domain/room/shared-runtime-source-mapping.ts)及[Shared source reader](../../src/server/domain/room/shared-runtime-source-read-port.ts) | 具名transaction metadata view及完整來源驗證後的穩定prefix proof；Room／Case／relationship／epoch／policy及精確來源／grant／assistant依賴綁定，排除本輪actor／operation及後續append。撤回與來源資格改變令proof失效；不能用穩定digest代替每次fresh authority。P2.4a已本地驗收，Shared Context已有下列owner；真generated writer及完整runtime仍待接線，C1–C7 wire不變 |
| Shared checkpoint metadata／prepare | [Shared store](../../src/server/domain/room/shared-runtime-checkpoint-store.ts)、[generation contract](../../src/server/domain/room/shared-runtime-compaction-contract.ts)及[Shared schema](../../src/server/data/schema/shared-runtime.ts) | Room／epoch／runtime／policy分區，生成者與當前讀取者分開；generated-only metadata先驗來源／binding後才可讀summary，prepare不寫入。P2.4b已本地驗missing／prepare／拒絕及隔離0151；真generated寫入、found／rebuild摘要讀回及CAS／restart仍待後續，C1–C7 wire不變 |
| Shared Context | [Shared context port](../../src/server/domain/room/shared-runtime-context-port.ts) | 實作共用Context port，從Shared checkpoint及完整eligible來源組裝真角色／雙作者／exact refs，保留capture-reload及fresh wrapper的撤回核對；沒有24／64筆總歷史窗口。P2.4c已本地驗assembler／wire、撤回與身份拒讀；P2.4d已驗首B1後讀取。空Profile投影只是待D2接線的切片，不是永久政策。真generated摘要正例及完整host／產品尚待後續，C1–C7 wire不變 |
| Shared首conversation派送授權 | [Shared authority](../../src/server/domain/room/shared-runtime-dispatch-authority.ts) | 同native transaction內核graph／node、真Room來源／worker／fence／lease及snapshot，首B1將preparing轉effect_pending；回傳真Case operational quota scope，不決定D7 payer。P2.4d已驗身份／撤回拒絕、後續native預算版本拒絕回滾及replay；checkpoint非空與續node目前拒絕，只是待完整Compaction接線的切片。未代表Provider實際回覆或publication／產品已完成 |
| Authority共用接點 | [authority port](../../src/server/runtime/conversation-runtime-authority-port.ts)及[Private adapter](../../src/server/domain/private/private-runtime-authority-port.ts) | Domain在原B1交易核reply／summary，成功提供operational quota scope；host同交易reserve後只回原native proof。Private owner scope及digest不變，C1–C7與wire版本未改；Shared首B1及Case scope見上列owner，完整Shared summary／續輪adapter尚待接通。抽取依Shared P2.1d驗收紀錄 |
| Publication共用接點 | [publication port](../../src/server/runtime/conversation-runtime-publication-port.ts)及[Private adapter](../../src/server/domain/private/private-runtime-publication-port.ts) | 泛型保留完整domain receipt，Private只委派原store及owner matcher；共用host保留全套native／firstTerminal／binding及run／output核對。C1–C7與personal_reply wire未改；Shared publisher仍未實作，依Shared P2.1e紀錄 |
| 共用正常turn host | [共同host](../../src/server/runtime/conversation-runtime-turn-host.ts)與[Private wrapper](../../src/server/domain/private/private-runtime-turn-host.ts) | 唯一Provider／工具／Compaction／恢復編排；Private建五個真domain ports，無效設定共用原input診斷。Private API與C1–C7未改；Shared尚待其domain consumer，等價結構及十例證據依Shared P2.2紀錄 |
| Generated checkpoint | [compaction contract](../../src/server/domain/private/private-runtime-compaction-contract.ts)、[checkpoint store](../../src/server/domain/private/private-runtime-checkpoint-store.ts) | prepareGenerated／commitGenerated／loadGenerated、同表content-free provenance與共用CAS；真summary／unknown後late拒絕及正常host採用已有本地DB證據；null C3可全文而不採用raw舊row，完整範圍回WP06 packet |
| Native生成phase證據 | [generated phase reader](../../src/server/runtime/conversation-runtime-generated-phase-reader.ts) | 共用graph鎖、native node／phase／前驅／firstTerminal／outcome／tail與authority digest核對；domain必填純digest回呼，沒有預設放行。Private commitGenerated已實用並等價驗收四例；不讀domain正文、不授Room權限、不做checkpoint CAS或取代持久摘要採納。Shared writer尚待接線，C1–C7與wire不變 |
| Provider policy／實際request binding | [provider-request-binding.ts](../../src/server/ai/conversation-runtime/provider-request-binding.ts) | 穩定profile與per-node雙digest分開；raw boundary identity／實際設定及output reserve驗證；沒有dispatch、定價或domain授權能力 |
| Runtime持久註冊 | [operation-registration.ts](../../src/server/ai/conversation-runtime/contracts/operation-registration.ts)、[conversation-runtime-operation-service.ts](../../src/server/runtime/conversation-runtime-operation-service.ts)、[provider-runtime.ts](../../src/server/data/schema/provider-runtime.ts) | 同native graph／budget的registration-only；exact replay／readback與immutable metadata已本機DB驗通，舊dispatch拒絕新lane；未取得發送權 |
| 實際發送出口 | [attempt-boundary.ts](../../src/server/ai/conversation-runtime/attempt-boundary.ts) | actual JSON與D0 binding精確相符、單次raw、native client ID映射；SDK fake fetch已驗，純transport adapter不授durable send權 |
| 持久執行權 | [attempt-admission.ts](../../src/server/ai/conversation-runtime/contracts/attempt-admission.ts)、[attempt service](../../src/server/runtime/conversation-runtime-attempt-service.ts) | 同交易domain callback、fresh fence/gates、budget commit及seq0；只有commit後issued附單次出口，exact replay無授送能力。Personal首effect及同worker／fence／live lease的工具續輪已接，共用原run reservation／deadline |
| 持久結果 | [attempt-result.ts](../../src/server/ai/conversation-runtime/contracts/attempt-result.ts)、[attempt service](../../src/server/runtime/conversation-runtime-attempt-service.ts) | issued.finish先封未用出口再保存content-free C6結果；first terminal不可覆蓋，晚到事實去重追加；recover只記unknown，不授重送／不解hold。Personal後續node reply發布及實際attempt歷史讀取已接；完整finalizer仍待完成 |
| 發布綁定DB owner | [provider-runtime.ts](../../src/server/data/schema/provider-runtime.ts)、[0141 migration](../../drizzle/0141_ecr_personal_publication.sql)、[Personal publisher](../../src/server/domain/private/private-runtime-publication-store.ts) | 同ledger不可變binding、首次domain提交及historical result分層；具名publisher承接原子canonical AI／domain receipt，實際驗收及產品接線範圍回WP08.1日期化記錄 |
| Personal逐node domain授權 | [private-runtime-dispatch-authority.ts](../../src/server/domain/private/private-runtime-dispatch-authority.ts) | 同B1 transaction核真正graph／node、來源、worker、fence及lease；首輪preparing→effect_pending，工具續輪維持原effect_pending，後段拒絕全rollback。Summary入口另核source proposal／phase及generation來源，history及正常summary→reply已驗，非null C3重核當前generation與來源；Shared授權仍待接線 |

Personal正常回合的server-only整合owner為[private-runtime-turn-host.ts](../../src/server/domain/private/private-runtime-turn-host.ts)：沿canonical human intent依序接admission／claim、來源與assembler、同ledger Provider、durable-result hook及原子publisher；工具續輪保留原API input與ordered output／opaque replay，重新計量與授權後才送下一request。Publisher及歷史重播從真正final attempt/node與publication binding讀取，不猜firstNode。沒有publication時readLatest選同graph最高ordinal的已存在attempt；未獲B1的尾node不能遮掉前一個真attempt，無效tail attempt亦不能倒退挑成功者。這是診斷與不重送邊界，不是完整finalizer；compaction、產品route與實際驗收範圍依WP08.1日期化記錄（原 EMORAPY 紀錄）。

動態node由[node service](../../src/server/runtime/conversation-runtime-node-service.ts)及[node receipt](../../src/server/ai/conversation-runtime/contracts/node-registration.ts)承接，沿原graph／reservation／deadline建立不可分叉的直接前驅鏈；只有durable validated summary或tool_continuation才解鎖相應下一node，pending／unknown／failed及final reply均不解鎖。每node只一attempt，首admission保留`ecr_runtime_admission/1`，後續用`/2`並綁自身ordinal／snapshot／profile／request。新的發送仍須B1 fresh domain權限及剩餘budget，append與歷史reader不授發送權；工具host與摘要接線的實際範圍依日期化WP08.1及WP06紀錄；單pass正常Personal、兩phase、跨回合增量及同run多pass已本地整合，完整恢復與產品route仍待完成。

**/0.36 中途Compaction的native edge：** 真ecr_tool_continuation前驅可接tool_continuation或compaction；真ecr_summary前驅可接reply、compaction或tool_continuation。前者父purpose仍是reply／tool_continuation，後者父purpose仍是compaction；不允許tool→reply，也不允許pending／unknown／failed／final reply解鎖後繼。Append、node readback及DB結構／insert／binding守門必須一致，精確first terminal、唯一後繼、ordinal、profile、reservation與deadline不變。Native edge可註冊不代表Personal domain已授權：summary→conversation仍須已採用checkpoint，tool→summary仍須fresh來源與同run執行權。實作與驗收範圍依WP06 /16 §26（原 EMORAPY 紀錄），未接domain／host前不能宣稱中途Compaction已完成。


後續 WP03/04/05/07/08/11/13 的實作須引用這些 native types；增加未定能力時，先由主線更新相關語義與小步 packet，再改 owner。完整Profile／CASE／Memory blocks、compaction coordinator及其他domain DB接駁仍由各工作包收斂，不能以型別存在宣稱已有履行。

**WP08.0 Provider replay 補充（2026-11-08，app-private，C1–C7 shape 不變）：** reasoning model 的同一 run 工具續輪需保留原 API input 前綴、Provider ordered output 與 opaque encrypted reasoning；不將這些資料變成產品 transcript／CASE／Profile／Memory。每次 C3/C6 仍有新 snapshot identity，wire 既有 frame 內的 runtime_context.snapshotId 代表 base snapshot，不在續輪改寫。preparation 必須取得實際 Provider request 的 transient preview（含 replay）及既有 observations，WP05 不能只估 native messages 的容量；ciphertext 長度不是精確 reasoning token 數。權限、模型、前綴或 compaction 改變需明確重建 frame，不能帶舊 replay 猜接。精確 bounded scope 及實作狀態依 WP08 B3 packet（原 EMORAPY 紀錄）；不表示正式 estimator/admission 已完成。

## 1. 共通表示與不可破壞的條件

### 1.1 共通型別

- `Id`：非空 opaque string；不能由 client 提供的 owner／scope 直接當 authority。native ID 的長度／字元約束由 adapter 保留，不在此任意放寬既有 schema。
- `Revision`、`Seq`、`Epoch`：非負整數，跨 JSON 使用十進位字串；比較必須數值比較。Seq 在同一 canonical thread 內單調遞增、不承諾無缺號；首次無 checkpoint 為 `null`，不是虛構 seq 0 的摘要。
- `Instant`：UTC RFC3339。`Digest`：canonical serialization 的 SHA-256 十六進位值；序列化版本需跟隨 schemaVersion。
- `SourceRef`：`{threadId, sourceId, revision, seq, author: {kind: human|assistant|tool, actorId: Id|null}, eligibilityRevision}`。human 必須有 actorId；assistant／tool 不假扮人類。
- 頂層 versioned record 依下表帶 `schemaVersion`，嵌入值沿所屬版本；下列欄位除明示 nullable 或 optional 外皆 required。實際 parse/wire 入口對未知 schemaVersion 回 `unsupported_version`，其餘非法 enum／欄位回 `invalid_contract`；直接 schema.safeParse 則回結構錯誤，不能以略過未知欄位跨版本猜讀。`null` 表示契約明示的不存在／未知，並附對應 reason；不將缺值當空字串、0 或無限額。

### 1.2 Invariants

| ID | 不變量 |
| --- | --- |
| I01 | 同一 thread／epoch／operation key／相同 request digest 最多一個公開 assistant publication；相同 key 不同 digest 是衝突，不重新跑模型 |
| I02 | snapshot 的當前 trigger 恰好一次，human／assistant／tool 角色及作者保持；不把 AI 建議當人類確認 |
| I03 | snapshot、tool、checkpoint、CASE、cache 都受同一 audience／source eligibility 限制；衍生形式不提升權限 |
| I04 | publish 與 checkpoint／CASE commit 都核對 fencing token、epoch 及適用 revisions；晚到 worker 不能覆蓋新狀態 |
| I05 | provider attempt 是否送出、回覆是否發布、maintenance 是否完成分開；未知不重當未發生 |
| I06 | 每次可能付費的 provider call 有唯一 attempt，含 reply、tool continuation、compaction、maintenance 和失敗／withheld；token unknown 不作 0 |
| I07 | 原始 transcript 與 checkpoint 分開；壓縮失敗不覆蓋最後有效 checkpoint；截斷不能冒充完整接續 |
| I08 | 已發布回覆才進一般 assistant continuity；未發布 output 不混入對話。工具對保存在對應 operation／attempt artifact，經 scope 核對才可重用 |
| I09 | Profile 不逐 Room 重選；但 relationship／audience 的適用性每次可驗，cache 失效不代表新增同意 UI |
| I10 | thread reset、來源撤回、更正、membership 改變可使衍生物失效；不靠 prompt 要求模型自行保密 |
| I11 | 可觀察的 reply 提交與必要 event/outbox receipt 同交易；UI reload 讀相同 canonical outcome，不只依賴串流 |
| I12 | CASE 假設有來源與不確定性；重複經 summary／CASE／Memory 流轉不能增加獨立證據數 |

## 2. 七個契約

Shared admission補充（/0.43）：Direct Mention的持久意圖與最終模型Context分開。原human send transaction原子保存human、Shared operation身份、產品pending outcome及原receipt/event；普通human仍無AI operation。Shared native lane以明確executionKind識別，沒有legacy manifest／task metadata時不得造空manifest；legacy lane仍要求真manifest。排隊意圖綁trigger、兩人、Room／關係、epoch及runtime/policy版本；readThroughSeq與worker/fence只能於真正開始執行時捕捉，不能在human send時假裝已形成C1 active turn。原Provider graph／attempt仍由共用native service承接，admission不是Provider授權。精確工程契約見Shared /0.5 §10（原 EMORAPY 紀錄），尚未接通Shared模型回覆及Production。

Shared產品執行身份：服務端executor及後續driver接手human append已持久化的唯一intent，以配置namespace＋operationId查回原actor／Room／epoch／operationKey／digest／revision，不能用HTTP key或caller覆寫重建。Executor只負責身份接駁，fresh authority、FIFO、B1、publication仍由既有owners核對；不支援的revision保持具名不可執行，不換綁當前版本或推定零成本。內部executor不是公開授權入口，公開principal／Room檢查與背景身份各由相應consumer承接。精確接口與首consumer範圍依Shared /0.53 §69（原 EMORAPY 紀錄）；前述早期派工狀態為歷史時點，現行交付及未驗出口由Shared工作包記錄，不能據本契約宣稱已部署。

Shared執行接點（/0.44，P1b-2a派工，未驗收）：Shared按Room跨兩作者共用FIFO／fence；首次acquire凍結當時readThroughSeq與執行authority，原trigger及意圖身份不重建，replay／過期無派送接手均不更改既有水位。readClaim核完整C1、fresh權限／產品意圖／head fence及DB lease；只是當次觀測，不單獨授Provider發送。已撤回無派送前驅可同步terminal解除排隊；有graph／attempt／unknown不可因逾時略過或重送。權限capture與完整source metadata digest分開，正常追加訊息不是權限失效原因。精確方法／SQL／驗證由Shared /0.6 §12（原 EMORAPY 紀錄）承接；本條不代表Shared來源／Provider或產品已完成。

### 來源與權限讀取邊界（WP03／04，contract/0.5 補充）

Shared來源補充（/0.45）：新source port先消費真C1 claim，同交易核完整政策區間metadata與全部requested refs後才批次讀正文；兩位human保留真作者，普通水位外append不改本次snapshot。新Shared human／已發布assistant須各自有資格證明，未知相容proof回unavailable，不能把human-only切片當完整Shared。精確mapping、分步scope與驗收依Shared /0.7 §15（原 EMORAPY 紀錄）。既有D8政策區間、D2分級、Human Only／撤回及舊承諾不變。

Shared既有grant補充（/0.46）：已明確批准的shared_conversation來源須在同交易核scope／精確版本／雙方當前與captured資格及DB時間有效性，通過metadata後才取必要DB hash證明；不是憑grantId授權，也不新增逐段批准。proof身份與有效狀態納入domain digest，readContents仍fresh核權；Human Only、撤回、未知來源及D3起點不自動解禁。精確接點與實作範圍依Shared /0.9 §17（原 EMORAPY 紀錄），generic C1／source port shape不變，完整assistant及產品接線仍待完成。

Shared assistant補充（/0.47）：完整metadata先分類，grant與assistant proof各自核證後才建立完整view，不能因第一個未接proof遮蔽同Room其他類型。已發布assistant以真producer／manifest及嚴格較早的完整來源DAG核資格，不設固定依賴深度；已知撤回使後代排除，缺失／未知歷史證據保持unavailable。proof身份與結果入穩定domain digest，正文仍fresh核權後讀。精確契約及分步scope依Shared /0.10 §18（原 EMORAPY 紀錄）；先Converse再Guide混合來源，native發布由P3承接，generic C1 wire不變。

Shared Guide接點補充（/0.48）：Converse的本地a1驗收不代表INTERVENE已支援。selected-message Guide另核已批准shared_claim／Capsule的captured與current版本、受眾／用途及撤回，先metadata資格後DB hash，不載入私人原始對話；claim proof與Room-message DAG合併後形成fresh view。既有批准投影可以早於Room history policy，不能把兩者的資格邊界混為一談。精確首Red及後續契約依Shared /0.11 §19（原 EMORAPY 紀錄），不變generic wire／D2政策，也不將歷史producer相容等同native發布。

Shared政策身份補充（/0.42）：新ECR同Room持續歷史使用以持久history policy及精確起始sequence識別，與是否觸發AI、charter模式及當前runtime旗標分開。第一筆適用的人類訊息與政策記錄在原room service同一交易提交；replay不得追認舊訊息，失敗不得留下孤立切換記錄，重啟／另一位作者／暫停執行不得移動既有起點。來源仍逐項核Human Only、撤回、作者／關係及生成證據，水位不授予正文或Provider權限。舊水位之前來源留D3相容處理，未決不回填放行。新Shared head持有獨立epoch／fence，不能借roomVersion。精確schema、鎖序、小步及驗收依Shared /0.4 §8（原 EMORAPY 紀錄）。此為已授權方向內的工程契約，尚非Shared產品或Production驗收。

- Canonical正文由app原有store擁有。先由可信domain adapter讀metadata及當前run資格，generic reader核C1身份／版本／範圍，才按精確SourceRef讀正文；正式repository須在讀正文的一致性邊界重核權威與來源，不能先check再無條件SELECT。
- source內容revision、eligibility revision、thread epoch、membership及operation fence不能互相代替；既有domain完整權威向量另綁domainAuthorityDigest。無可靠mapping回unavailable，不填0／1或把hash當counter。seq以BigInt在同thread比較，合法缺號不當gap，水位外普通append不等同原prefix失效。
- 合法excluded／舊epoch／legacy_unknown／未發表output不讀正文，不當成合資格來源缺失；未知資格、partial掃描或缺失已批准來源不可假稱complete。新runtime published assistant continuity須有新版本資格證據，不能放寬舊Personal human-only selector或Shared source-time規則。
- 原文讀取觀測不是永久授權票據。Provider、tool、checkpoint commit及publication仍須各自重核；C7涵蓋scope與snapshot dependencies聯集，invalidation revision須保留真實domain namespace，不能從不相同revision或digest捏造事件。
- 來源契約已由 [source-access.ts](../../src/server/ai/conversation-runtime/contracts/source-access.ts) 承接，演算法由 [canonical-source-reader.ts](../../src/server/ai/conversation-runtime/canonical-source-reader.ts) 擁有；本輪離線交付見 WP03／04 packet（原 EMORAPY 紀錄）。完整DB／checkpoint CAS／domain映射未因此完成。首個切片只含conversation原文與空Profile/CASE，不預定D2/D3/D6未決政策。
- 原文reader保持human speakerId=SourceRef.author.actorId；目前canonical app沒有獨立assistant speaker來源，故assistant為role=assistant、speakerId=null、SourceRef.author.actorId=null，不假作owner或發明AI帳號。C3既有可選非null assistant label的兼容性不變，合成fixture label不自動變成正式資料需求。

**Personal native映射（/0.6，接駁中）：** 原始human revision／seq／future-use與domain epoch／lifecycle／eligibility分別映射C1；thread.version及lastTriggerOrdinal不充當執行fence。新runtime須有獨立execution claim。新AI原文保留現有store及舊lane兼容狀態，由新publisher在同一transaction寫versioned發表receipt（正文identity、validated run、完整來源依賴與manifest）；只有可核對的新receipt與仍合資格依賴才能成為新runtime的native continuity來源。沒有receipt不導入舊AI；任何withdrawal、corrected dependency、epoch或segment改變都須重新判定，raw legacy_unknown本身從不授權。此receipt不是另一份transcript，也不是永久發送票據。具體讀取mapping及兼容依Personal接點packet（原 EMORAPY 紀錄）；發布writer／DB及產品host的接駁、驗收範圍依WP08.1（原 EMORAPY 紀錄），不由schema或receipt存在推定產品已啟用。

### C1 TurnIdentity：一次產品回合

**/0.41 連續歷史與讀取資源邊界（S5.6b已本地驗收）：** Canonical inspect/read及pure mapper／assessor不以maxSources作Room總歷史上限；仍須完整metadata、足夠read watermark及全部identity／eligibility／digest核對，partial或unknown不能放行。DB正文由sourceContentReadBatchSize這個必填positive safe integer設定分批讀完全部已批准refs，原同交易／authority鎖及每筆版本核對保留；任一批失敗不得回部分items。這個資源參數不進generic scope、checkpoint／B1／publication或Memory publication資格候選數，maxMemorySourceRows維持原語義。metadata目前仍全量載入，不宣稱無限資源或已完成分頁。

此變更不改SourceRef、source_authority_view/1或checkpoint proof的持久格式；Personal deployment改/3並明確要求新batch欄位，舊/2不默轉，legacy lane不變。新configDigest／policyRevision形成新checkpoint partition，保留舊checkpoint及原文，依合資格canonical重建，不能跨policy借proof。精確scope、相容與驗證依WP06 /28 §41（原 EMORAPY 紀錄）；§41.1已有71 unit及17 integration的本地合成驗收，包含原13筆來源Red轉Green及完整tail；不外推Shared、真模型品質、規模性能或Production可用。

**Native 承接（WP02，2026-11-08）：** [turn.ts](../../src/server/ai/conversation-runtime/contracts/turn.ts) 已承接本節形狀及本地一致性驗證，`parseTurnIdentity` 區分 `unsupported_version`／`invalid_contract`；[測試](../../tests/unit/server/conversation-runtime-turn.test.ts)覆蓋大整數水位及錯誤輸入。此 MVP SourceRef 的 assistant／tool `actorId` 固定 null，人類必須有 actorId；保留 role，不冒充參與者。這不是 principal／DB membership／human commit 驗證。C2–C7 的具體承接範圍見本檔入口表；不得將本地 schema 驗證當實際領域權限已履行。

| 欄位 | 型別／規則 |
| --- | --- |
| schemaVersion | literal `turn/1` |
| operationId／operationKey／requestDigest | Id／Id／Digest；operationKey 是已驗證 principal 的 idempotency key，命名空間含 thread 與 epoch |
| threadId／mode／epoch | Id／`personal|shared`／Epoch |
| trigger | `{source: SourceRef, kind: personal_send|shared_direct_mention}`；必須是已提交 human 訊息 |
| actorId／participants | Id／有序且去重的 Id[]；Personal 恰 1；目前 Shared 恰 2；actor 必須在內。排序不代表權力高低 |
| readThroughSeq | Seq；**執行開始時**固定當時可見 canonical watermark，必須包含 trigger；之後新 human 不自動加入同一 attempt |
| runtimeRevision／policyRevision | Id／Id；operation 內固定，不能中途新舊 runtime 各跑一次 |
| authority | `{membershipRevision, eligibilityRevision, continuityEpoch, fence}`；server 產生，fence 是 thread 執行權的單調版本 |

`readThroughSeq` 不必等於 trigger seq：排隊期間可能已有另一位人類發言或前一 operation 的 assistant reply。保留 canonical 時序與 `replyToTrigger`，不為把 trigger 放最後而重排歷史；同一次 snapshot 不包含 watermark 之後的內容。下一 operation 可以讀較新水位。

### C2 ScopeProjection：可帶入哪些資料

**Native 承接範圍：** [context.ts](../../src/server/ai/conversation-runtime/contracts/context.ts)承接projected Profile、C2/C3及private_memory/1 carrier；[openai-wire.ts](../../src/server/ai/conversation-runtime/openai-wire.ts)驗跨契約綁定並組裝SDK request。只接受完整snapshot/checkpoint且gaps空；CASE為有型別及來源綁定的CaseBrief或null。Memory初期empty-only已由M2A擴成下述Personal owner-only typed carrier，未知形狀仍拒絕；domain批准／撤回／publication尚待完整接線，generic wire能表達不代表產品已啟用。初始基座依WP02 receipt（原 EMORAPY 紀錄），Memory增量依私人來源§21（原 EMORAPY 紀錄）。

| 欄位 | 型別／規則 |
| --- | --- |
| schemaVersion／scopeId | `scope/1`／Id |
| threadId／epoch／audience | Id／Epoch／排序的 Id[]，audience 是該 run 實際公開結果受眾 |
| relationshipId | Id 或 null；Personal 沒有共享關係時 null；Shared 必須對應該 Room 的實際關係 |
| purpose | `conversation|compaction|case_maintenance|retrieval`；不是跨 purpose 的通用授權 token |
| authorityRevisions | `{membership, eligibility, profilePolicies: {ownerId, revision}[]}` |
| profileProjections | `{ownerId, profileRevision, policyRevision, entries: ProfileEntry[]}[]`；無合資格 entries 可空，不等於 Profile 存取失敗 |
| memoryProjections | optional PrivateMemoryProjection[]；private_memory/1僅Personal本人，id唯一；舊scope缺省不注入欄位，新Memory-capable runtime須顯式[]或完整集合 |
| sharedCaseMemory | optional SharedCaseMemoryProjection[]；最多 8 筆，按 itemId 排序且唯一。非空只容許同一 Shared Case 的 conversation，作者屬兩人 audience，並綁同一 relationship |
| result | `allowed|denied|unavailable`；denied 有 reason；unavailable 是無法判定，不回空資料假裝允許 |
| dependencyRefs／scopeDigest | SourceRef[]／Digest；引用已載入內容及適用規則，供重新核對與失效 |

`ProfileEntry` 最小表示：`{entryId, revision, kind: fact|preference, value, evidenceRefs, status: user_stated|user_confirmed|disputed, sharingPolicyRef}`。value 的可用類別與上限待 D2／D4；沒有批准的推斷型 Profile 不由工程師自動新增。這些是 projected data，不把 user text 升為高優先指令。

**Shared CaseBrief 的計數核權（WP11，本地驗收）。** Reply count 按實際 request 建投影，沿原 fresh count callback 以 `{revision, contentDigest}` 問 Context port 這回合的 Brief 是否仍有效。非空值在同一可鎖行交易，以 Room 現行來源確認原 scope，核已捕捉 Case Memory（如適用），再重讀精確 Brief。明示 `null` 表示此回合已捕捉空 Brief，照原來源核對，省略欄位沿現行無 CASE 的計數。未啟用 CaseBrief 的 port 拒明示座標或空值。Host、出站交易和發布接線另以已綁原 snapshot／request 的真 Room 案驗收。WP11 工作包（原 EMORAPY 紀錄）

**Shared v4 的兩種投影。** 以不可改寫的 runtime revision 判定哪個 operation 同時要求 CaseBrief 和已核准同 Case Memory。首次派送在權限交易保存當輪 Memory 的 item／version、approval receipt 和 hash，`[]` 表示已核對但集合為空。v4 已派送 operation 如缺這份資料，後續核權回 unavailable。Brief 已捕捉空值使用 `null`。同一回合的續輪沿已核兩投影，出站核實際 payload 等於 snapshot，發布再核來源與現行權限。撤回 Memory 後，已發布的 Room 歷史維持可見，後續 Context、工具及摘要按已保存依賴排除衍生 AI 內容。[Runtime revisions](../../src/server/domain/room/shared-runtime-revisions.ts)、WP11 工作包（原 EMORAPY 紀錄）

**既有私人偏好的限定承接（/0.22，S1／S2本地已驗）：** 依私人來源 /0.4 §10（原 EMORAPY 紀錄），只使用本人經原管理流程選定的五類presentation preference及bounded effect。profileRevision容許原decimal或精確sha256:hex內容身份；新adapter用後者綁完整集合，不偽造aggregate單調版本。Entry及policy revisions仍decimal，固定policy="1"只標示不可變owner-only mapping規則；不適用新的Shared分享。Transcript view／checkpoint的digest與Profile內容身份用途分開；每次count、B1及publication須fresh核對，不能單純移除empty guard。讀projection的Using交易與原偏好mutation共用owner row鎖，詳見packet鎖序。

新Personal runtime ecr_personal_runtime_v2的首B1在原transaction捕捉原personal_context_model_dependencies完整集合；後續B1／publication只核相等，不換源。v2＋合法pending operation／inputManifestHash承接已捕捉空集合，舊revision不得由零rows猜已捕捉。原reconcile在owner share下比較fresh依賴，差異沿context_revoked收尾，讀取失敗仍unavailable；保留native實際成本／unknown及原hold。已發布terminal不被語氣偏好修改撤回；summary仍只含conversation，舊有效checkpoint可保留。v1已發布ECR回覆維持reader相容，但新descriptor須自己的gate，在途舊run不改綁新policy。這是具名接線契約，未宣稱Memory內容撤回、整體Profile或Production完成。

Current Conversation Only仍按原產品規格排除Personal Context、Memory及shared reference。S2依私人來源 /0.4 §10.5（原 EMORAPY 紀錄）從native authority讀mode／核epoch後投影，restrictive時是明確empty；不將owner原始偏好直接載入。Count、B1、publication及reconcile使用相同effective集合；restrictive回合不因其未使用的帳號偏好修改而取消。

**既有批准私人Memory的接線語義（設計已收斂，尚未產品接通）：** 依私人來源 /0.5 §12–15（原 EMORAPY 紀錄），只承接原owner批准的future_private_support來源，不另創心理推斷或分享權。每turn捕捉完整有界集合；run內保持該snapshot，新增Memory留待下一turn，撤回／更正已使用項則停止舊公開意圖。既有Outcome→Memory精確鎖、原run依賴表及source mapping承接revalidate與derived失效；不以owner-wide鎖或新ledger解決未使用項新增。M1 read基座已本地驗收；typed Memory carrier已本地驗收，契約按私人來源 /0.6 §18（原 EMORAPY 紀錄）：optional scope投影及同型snapshot block、exact相等、Personal owner-only、唯一id、精確正文hash、未知shape拒絕，保持舊empty序列化相容。M2B1已本地驗收，契約按私人來源 /0.7 §20（原 EMORAPY 紀錄）接native mode及固定集合revalidate，重用原approved lineage和Outcome→Memory鎖；B1／publication／derived invalidation的已驗接點與未完成host範圍依下段，尚不啟用產品，unsupported_memory不得脫離typed及cross-contract守門單獨放寬。


**Shared 同 Case 核准觀點。** `shared_case_memory/1` 固定 `repair_conversation` 用途，承接 item ID／正整數版本、原批准 receipt ID、Case、relationship、原作者、到期、核准正文及正文 SHA-256。Scope 與 snapshot blocks 必須保存同一組資料，由 `manifestDigest` 綁定。`scopeDigest` 繼續標識 transcript view。Reply 及其 input count 只在明示 `room_participant_v1` 和 `case_approved_perspectives_v1` 時使用同一模型投影，每項含 Room 內作者標籤、用途及正文。原批准和持久識別留在服務端，舊欄位缺省保持相容。Shared v2 host 按同一 policy 選來源，回合首讀固定集合。首摘要後及工具觸發 Compaction 後的續輪都沿用原集合；中途新增批准留待後續回合。實際 Room／Case 資格、出站及發布前重核、依賴持久化和撤回依 WP10 隔離驗收（原 EMORAPY 紀錄）。正式部署設定及版本切換依 WP10 A3.3。

**Shared 依賴的持久表示。** 原 `shared_runtime_operations` 以可空欄位保存最多八筆同 Case Memory 結構，按 item ID 排序。每筆保存 item ID、版本、來源批准 receipt ID 及正文 SHA-256。使用時經原 item／版本及批准重建來源。SQL NULL 表示未保存集合，顯式 `[]` 表示已保存空集合。只可在原回合首次從 `preparing` 轉 `effect_pending` 時寫入依賴，其後不可變更。舊回合兼容、資料庫 guard、普通回覆或摘要的首次派送、摘要後回覆及工具後兩種續輪已於隔離 PG18 驗收。發布前及重啟後重查同一持久依賴，已證失效與未能重建證據各有結果，依 WP10 後續驗收。

**Shared 部署配置與執行版本。** `SHARED_CONVERSATION_RUNTIME_MODE=ecr_v1` 啟動 native lane。部署政策選 `case_approved_perspectives_v1` 必須同時使用 `room_participant_v1`，並產生 `ecr_shared_runtime_v2`、相符的 policy 和獨立 reply／summary profiles。回覆指令及合法資料投影受該版本約束。缺省 Case Memory 時繼續使用 v1，沒有作者投影和只有作者投影兩種 v1 的原設定及 profile 身份均維持。HTTP admission 與 worker 使用同一部署政策。新派送要求相符的 runtime／policy，讀回已發布結果則按原 operation、身份及發布證據。切換時先暫停原版本接新請求，然後由原版本收尾。實際應用程式切換與 Production 啟用分別依 WP10 A3.3b 和 WP15 R6 驗收。

**Shared Room 部署範圍。** Native lane 的 `SHARED_CONVERSATION_RUNTIME_ROOMS_JSON` 接受原精確 Room／Case 清單，或明示 `{"mode":"namespace"}` 讓同一部署資料範圍內的普通 Room 參與。Room Service 仍確認本人、成員、Room／Case、charter、來源及 Provider 條件。Worker 以同一範圍及原隊首的 runtime／policy 驅動。暫停可收尾原已入隊操作並繼續人類聊天，忽略錯誤設定所指的無效範圍，僅走原有恢復處理。同 namespace 兩間 Room、暫停及跨 namespace 負例已在隔離 PG 通過，瀏覽器及正式環境驗收沿 WP15 R6。

**Shared 持久依賴資格。** 依 WP10 A2b.3（原 EMORAPY 紀錄） 在原交易核確切舊版本、原作者的批准、同 Case receipt 指紋及正文 hash。重新確認後才可判 `current` 或 `changed`，身份或版本證據不足回 `unavailable`。另一位參與者確認所產生的新 item version 仍採同一原作者批准。隔離 v2 已驗發布前重查，確認有效且精確符合原四欄後才寫入，並核對與原 first terminal 的 proof。撤回會阻止新的發布，收尾及衍生歷史依後續接線驗收。

**Shared 未發布回覆的撤回收尾。** 隔離 v2 已驗證確認依賴失效時，同一交易寫入 withheld、取消原回合及推進 Room fence。原回合 fence、模型結果及用量證據保留，雙方可從原 Room 查閱狀態，另一位可接續。已派送而結果未明時，隔離背景執行器已驗在原 lease 到期後接同一回合及 attempt，晚到結果只增加觀測，原未知結果維持。v2 完整進程重啟依正式接駁驗收。

**Shared 已發布回覆的後續使用。** 證明原 v2 producer 及發布身份後，在同一交易按 DB 時間重查其已保存的 Case Memory 集合。已證失效的回覆在正文及內容 hash 讀取前排除，沿 Room 的依賴鏈令後代失效，並變更 Context 與 checkpoint prefix 證明。重查不可用時暫停本次讀取並保留重試。已發布的 Room 歷史沿原展示權限。已在隔離 PG 驗直接 Context、prefix 及 v1 工具 consumer，舊 capture 回 stale，刷新後不再可取該原文。兩個 v1 回合已驗更新同一持久 checkpoint，續輪實際採用原摘要並保留 v2 回覆 SourceRef。原作者撤回後，後繼 claim 讀 metadata 並回 `rebuild_required/source_changed`，以合資格前綴更新同一份摘要。已驗下一輪出站排除舊摘要與衍生回覆，兩位成員仍可從 Room 讀取原發布。

介面語義：`resolveScope(turn, purpose) -> allowed(projection) | denied(reason) | unavailable(reason)`。`revalidate(scopeId, revisions, dependencyRefs) -> unchanged | changed(invalidation) | unavailable`。資料庫查不到與沒有權限，在內部可分；對外回應不得透露另一用戶資料存在性。

M2B2按私人來源 /0.8 §22（原 EMORAPY 紀錄）接原privateModelMemoryDependencies與B1同交易capture/match，caller先核v3 operation及凍結Memory current-source。Pure capability owner區分v2/v3偏好與v3 Memory，不把新revision變成generic host白名單；v3缺明確Memory集合不能由零rows猜成功。這是局部接線，factory仍v2，完整publication/reconcile/derived/refresh未完成前不切換產品。 M2B2已獨立10/10本地驗收；M2B3按私人來源 /0.9 §26（原 EMORAPY 紀錄）在publication沿同交易selected來源鎖與原依賴match，reconcile從captured historical版本重建來源，不讀當下全集猜舊run。合法withdraw/correct走原context_revoked，資料不明仍unavailable，保留原C6／費用hold；M2B3已本地驗收，derived接線承接於下述B4.1，factory仍待M2C。B4.1依私人來源 /0.10 §28.1（原 EMORAPY 紀錄）以真v3 publication/run manifest讀captured historical依賴，在canonical source view的同交易核Memory資格；一般reader與checkpoint prefix proof共用同份content-free資格，撤回使舊AI及後續依賴內容排除，canonical UI歷史不刪除。B4.1已按最終四個native consumer獨立驗收。B4.2依私人來源 /0.11 §30（原 EMORAPY 紀錄）在原loader／host接完整來源與四個fresh count hook，summary refresh沿初始captured Memory核權，不重選owner全集。v3必須顯式配置完整掃描容量，超界拒絕而非截斷；正式啟用仍待全host及M2C配置驗收。

**/0.30產品接駁契約：** B4.2 full host及兩個改用真loader的dispatch/publication fixtures已本地驗收，精確範圍見私人來源 /0.12 §33（原 EMORAPY 紀錄）。M2C依§34（原 EMORAPY 紀錄）採strict deployment/2與顯式完整Memory掃描容量，product runtime／policy升v3，仍讀v1/v2/v3合資格歷史。Config identity／exact profile gate隨實際配置與指令變動，不能復用舊批准。這是本地candidate接線契約，非Production切換或live模型批准；舊在途operation不重新綁定，正式遷移仍走R5。私人Memory只作有來源、可能過時的支持背景，不能提升為system instruction或另一人的事實／同意；Current Conversation Only保持Profile與Memory皆空。

### C3 ContextSnapshot：真正交給模型的工作集

| 欄位 | 型別／規則 |
| --- | --- |
| schemaVersion／snapshotId／operationId | `context/1`／Id／Id |
| threadId／epoch／scopeDigest／readThroughSeq | 與 C1／C2 一致；snapshot immutable |
| policy | `{revision, mode, instructionsRef}`；維護者版本化，不從聊天內容生成產品最高規則 |
| checkpoint | null 或 `{id, revision, throughSeq, summary, sourceRefs, quality: complete|degraded, gaps: Gap[]}` |
| messages | `ContextMessage[]`；canonical 順序；所有合資格的 checkpoint 後訊息至水位，不再用關鍵詞命中代替近期對話 |
| currentTriggerId | C1 trigger sourceId；必須存在於 messages，不能已被壓進 checkpoint |
| blocks | `{profiles: C2 projections, caseBrief: CaseBrief|null, memories: PrivateMemoryProjection[], sharedCaseMemory?: SharedCaseMemoryProjection[]}`；兩種 Memory 各自與 C2 對應欄位核相等，私人 memoryProjections 缺省視為 []；來源核權由 domain 負責 |
| budget | `{modelProfileRevision, inputEstimate, outputReserve, safetyMargin, window, estimateMethod, segments}`；非負整數 tokens；estimate 與 provider actual 分開 |
| availability | `complete|degraded|blocked`＋`gaps: Gap[]`；缺失資料不能默默宣稱 complete |
| dependencies／manifestDigest | SourceRef[]／Digest；記錄輸入來源與版本，不需把聊天正文複製到 analytics |

工具續輪讀入的新內容，其完整 SourceRef 必須加入 ContextSnapshot.dependencies（保留既有來源、精確去重），供 C7／發布前重核；不可只留在 tool output 字串中。相同來源身份出現版本／作者／資格矛盾時停止並重建，不覆寫舊依賴；projection／preparation callback 不能自行擴權或刪掉已使用來源。WP08.0 以已驗證 C4結果構造 proposal，正式 revalidation 仍由 WP04／08 履行。

`ContextMessage`：`{id, role: user|assistant|tool, sourceRef: SourceRef|null, speakerId: Id|null, content, toolCalls: ToolCall[], toolCallId: Id|null}`。human 為 user＋speaker；assistant 可有 tools；tool 必須對應一個前置 call；合成 checkpoint 用專屬 block，不偽造 human source。tool artifact 由 C4 receipt 定位，sourceRef 可 null，但不可無 provenance。

**Personal持久checkpoint native owner：** [private-runtime-checkpoint-store.ts](../../src/server/domain/private/private-runtime-checkpoint-store.ts)擁有prepare／commit／load、partition／prefix proof／CAS、metadata-before-summary及末端lease guard；[private-runtime.ts](../../src/server/data/schema/private-runtime.ts)擁有儲存表示。這是本機已驗接點，正式模型候選的完整性仍須WP06守護。Context consumer以store驗過的完整view stamp與正文port重驗相接，具體版本與交付狀態見Personal packet（原 EMORAPY 紀錄）。

Generated接口及其來源／provenance exact schema由[compaction contract](../../src/server/domain/private/private-runtime-compaction-contract.ts)與同一store承接；真native phase first-terminal、authority digest及source／claim核對後才提交，raw寫入不保留generation proof。`loadGenerated`區分null proof重建與非null損壞停止；loader factory必須明示source_validated或generated，正常host固定後者。S2已驗接點及/3 null-proof coverage例外以WP06日期化驗收（原 EMORAPY 紀錄）為準，完整正常host協調仍依下段目標推進。

**正常Compaction目標（/0.9，實作中）：** 原run可由summary開始，每個真phase各自actual count、native node／B1／B2；同plan共享source snapshot身份，不共享dispatch權。Summary授權基於真scope／prefix proposal及當下claim，不借不存在的ready C3。既有checkpoint owner在graph→domain同交易驗完整phase結果、來源與CAS後保存唯一摘要及content-free generation provenance。正式host只用驗過generation的checkpoint；缺generation重讀完整合資格原文，損壞metadata明確停止。低層storage CAS不冒充Provider完整性。Summary採用不等於用戶reply發布；提交後重新assemble／計量，沿原budget／deadline續reply，publisher綁真正最後reply。具體輸入／鎖序／replay／相容性及小步開放範圍依正常Compaction host packet（原 EMORAPY 紀錄），不能從本段推定已接通。

Generated重建時，明確沒有generation provenance的source-only row不是可信摘要：若其coverage仍在trigger之前，可經generated prepare／commit的當下來源及CAS驗證重新劃較小prefix。這不放寬valid generated checkpoint的coverage規則，也不把損壞provenance當null；原低層source-only介面保持相容。細節與新反例依packet /3，避免「拒用舊摘要卻又被舊摘要的進度鎖住」的互相矛盾。

**Personal Context來源native owner：** [private-runtime-context-source-loader.ts](../../src/server/domain/private/private-runtime-context-source-loader.ts)把checkpoint load的readStamp與兩階段source port精確相接；完整viewDigest不一致不讀body，正常只讀合資格tail，失效摘要改用目前合資格raw。scope依賴仍保留prefix＋tail。這是WP05資料producer，沒有代替policy／request budget／當下Provider或publication驗權。

checkpoint 的 `quality=complete` 只表示在其聲明範圍內完成所需來源覆蓋及驗證，不代表語義無損或逐字保真。若目前 trigger 已落在既有 checkpoint 的覆蓋範圍，必須選較早 checkpoint 或從合資格原文重建；不能又保留含 trigger 的摘要、又把同一 trigger 當新內容重送。工具組依其 parent assistant call 排序，不用沒有 canonical seq 的工具結果任意插隊。

`Gap`：`{kind: missing_source|withdrawn|summary_refused|oversized|unavailable|legacy_ineligible, sourceIds: Id[], disposition: omitted|rebuild_required|stop}`。合資格資料為空與讀取失敗分開。是否允許某類 degraded 回覆須由 model profile 明示；默認不得以單純截斷掩蓋核心 continuity 缺失。

介面分兩段：`assemble(turn, scope, checkpoint, tail, blocks, budgetProfile) -> ready(snapshot) | needs_compaction(pressure, validatedInput) | blocked(reason)`；Compaction planner/coordinator再按已驗input、當前canonical metadata及有效checkpoint的coverage約束產生可提交`plan`（待摘要source refs、保留尾段、known throughSeq、expected checkpoint revision、epoch、scopeDigest）。assembler不從eligible refs猜DB缺號／excluded位置；可提交plan仍須store prepare的當下proof/CAS，不能只靠先前snapshot。此接點已由WP06 S2連到native prepare／commit，並由S3–S4b完成正常host的單pass、兩phase、增量及同run多pass本地整合；完整產品接線仍待完成，原來源依賴見Personal packet（原 EMORAPY 紀錄），實際交付見WP06日期化驗收。真實token能力／數值仍依D4，不用常數假裝精確。 失效checkpoint的coverage不是永久進度：`private-checkpoint-db/1.3`已在本地DB驗收：僅在prepare及commit同交易重新證明舊prefix source_changed、trigger位於舊coverage之後時，允許CAS新revision重新劃分摘要／raw tail；valid／trigger_covered仍拒倒退。實作前後狀態及精確條件依Personal packet A6.2，不依舊load回應授權，也不因此新增upstream minimum-cut機制。

**殘餘壓力的保留偏好（S4b /7，本地驗收完成）：** keepRecentTokens是原文tail的偏好target，current trigger及core atomic boundaries才是不可移除的約束。同operation已commit摘要而fresh count仍超壓時，可按WP06 §6.12（原 EMORAPY 紀錄）的有界折半規則降低有效target，再由同core產生下一個嚴格前進的prefix。這不改來源權限、覆蓋證據、原run預算或摘要算法；新operation回配置原值。無進展、pass／attempt上限或實際request仍不能容納時停止，不能為取得reply而丟棄原文、重壓同coverage或把估算當正式token觀測。

**/0.31摘要預檢邊界：** 依WP06 /9 §18（原 EMORAPY 紀錄），app bridge新增同pinned core generateSummary的純request preview。全部planned phases的model/options、system prompt及完整來源均一致才返回ready；有正文省略的phase返回not_complete，其餘契約／取消／core問題stopped。Preview不呼叫Provider/count/DB，不生成summary／attempt／checkpoint，不授dispatch權；其actualPreview/countProjection/actual output cap只供後續host按原count、fresh權限、budget及B1使用。正式run保留原完整性guard。較早cut及host接線仍需S5.2，不把這個純介面視為長prefix已修復。

**/0.32完整摘要前綴選取與計量：** S5.1純preview及S5.2a較早cut helper已本地驗收，精確來源／證據依WP06 /11 §18.5–20（原 EMORAPY 紀錄）。S5.2b在任何本pass生成發送前核全phase完整正文及實際count；只有容量問題才有界選嚴格較早的contiguous prefix，當前trigger、原run預算及已提交checkpoint保留。已選candidate的不可變計量只可在同pass、exact request／projection／phase／output cap匹配時重用；每次真正callback仍fresh inspect來源、Profile／Memory及原B1交易核權。Count不是永久權限或C6實際費用，count I/O亦不能稱零Provider I/O。此host接線及原S5.0長prefix已完成本地synthetic驗收，精確範圍依WP06 §20.1；tool-frame、來源筆數等其他容量出口仍另驗。

**/0.34 Compaction後的completed-tool frame：** 同frame保持原append-only API replay；中途容量恢復採明確的新frame，保留canonical checkpoint＋tail、current trigger及當run完整ordered普通assistant文字／工具call-result suffix。原C3工具對不承載全部Provider output_text，不能只由它重建而默默丟字。Provider-owned純frame接點先捕捉非reasoning suffix，去除舊reasoning／Provider item IDs但保留call_id／工具內容；來源、scope、profile／policy及request參數仍精確綁定。它只存在RAM，不是新的Memory／transcript／dispatch權或成本ledger。純接點已按WP06 /14 §23.5–24（原 EMORAPY 紀錄）本地驗收，assembler接入已本地驗收（WP06 §24.2）：原input.messages及summary session僅含canonical，model snapshot與actual preview另加完整frame，count／manifest涵蓋完整request；needs_compaction保留原frame供同run後續重建。尚未接完整恢復；graph、checkpoint adoption、fresh B1、run全局上限及recovery須同時承接後才可宣稱打通。

**/0.37 新frame執行契約（S5.4e純loop已本地驗收）：** loop可收明確CompletedToolFrame，replay owner捕捉新conversation＋frame並沿同一pure builder產生首個actual request；第一次native request須精確匹配捕捉值，不能輸入任意serialized override。此後仍用普通append-only replay。新frame已有工具只作context，不重新執行；新工具assistant暫態ID用全run attempt ordinal。舊frame觀測只合併到後續preview metadata，outcome hook及loop observations只回當frame新attempt，不重報成本。剩餘tool allowance可為0，允許文字reply但不執行新工具；provider allowance仍須為正。Host負責傳入全run剩餘額度與累積pass，pure loop不自行授予新額度或重建operation。精確write scope及consumer依WP06 /17 §27（原 EMORAPY 紀錄），完整domain／checkpoint／host仍待接。

**最後可用回覆的工具選擇（ECR-001 A2.5c.7）。** Host 按同一 operation 已用的 Provider 呼叫及工具額度，確定下次請求仍能接續工具時才允許模型選工具。只剩一次生成或工具額度用完，要求模型直接回答；已驗 call／output 作原 Context 保留。計數、派送、執行及摘要後重建使用同一實際請求設定。原 Frame 已要求直接回答時，恢復不再開放工具。即使模型返回意外工具要求，既有執行護欄仍拒絕，安全狀態與發布依原契約。各入口驗收及正式版本以 D4 工作包（原 EMORAPY 紀錄） 為準。


**/0.38 工具後host恢復接駁（S5.4g兩條正常host路徑已本地驗收，負例／多episode尚待）：** 同一run的真已完成tool first terminal可作新summary第一phase的前驅；它不是checkpoint生成proof。真summary前驅仍須先前checkpoint adoption，所有一般CAS／完整來源／fresh權限保持。Summary→conversation依實際前驅判定，不由graph首node類別限制；工具後conversation目的為tool_continuation。Host僅由typed容量出口觸發新frame，無失敗／unknown／safety重送；全run attempt ordinal、tool次數、Compaction passes、retention、reservation及deadline跨frame延續，不因新loop重設。先fresh完整重組／count，必要時沿唯一Compaction流程提交checkpoint，再B1續答。精確owner、邊界與最小驗證由WP06 §30（原 EMORAPY 紀錄）承接；S5.3依真計量分為直接ready與仍需summary兩例，兩例及12個直接回歸已本地驗收（WP06 §30.6）；後續負例／多episode／恢復未驗完前保持整體未完成。

**/0.39 工具後新episode的無新prefix處理（S5.4h同run多episode與pass／tool上限已本地驗收；跨回合新fallback未獨立驗）：** 原canonical tail與effective retention不變時，首次planner可回no_new_prefix；不能據此推定所有剩餘歷史都不可壓。只在工具恢復、已有有效checkpoint／generation及trigger前未摘要來源的狹義條件，沿原bounded retention減半找嚴格新增coverage；其他blocked／權限／計量失敗不重試。沒有新coverage或全runpass／attempt／tool上限用盡仍停止，沒有重設額度或丟失工具內容。精確consumer與scope由WP06 §31（原 EMORAPY 紀錄）承接。

**/0.40 首次壓力亦可調整retention（S5.5b兩新consumer及五個直接回歸已本地驗收）：** 真needs_compaction及first-pass no_new_prefix時，不因尚無checkpoint或沒有工具frame而停止；只要trigger前仍有可新增coverage的合資格canonical來源，可沿原bounded retention搜尋。無checkpoint以seq0作下界，有checkpoint維持有效generation及嚴格coverage進展；其他blocked／權限／計量失敗不適用。完整current trigger、固定Profile／Memory、工具內容、全run額度及真正request preflight保持。精確實作與驗收範圍依WP06 /25 §36.1–37（原 EMORAPY 紀錄），精確兩檔與七例驗收見WP06 §37.1；前turn checkpoint的首次fallback已由S5.5c真兩turn單例補驗（WP06 §38.2），完整舊摘要＋新turn_prefix輸出及最終API內容一致。來源總筆數容量仍待處理，不外推Shared／Production。

### C4 ReadTools：scope 內搜尋與精確讀回

**WP08.0 接駁補口：** `ScopedReadServerContext` 必須由 server 提供 `callId`，與 turn／scope／attemptId 一起交 executor，令 required `ToolResult.callId` 有正確來源。模型 arguments 不得控制 callId 或 authority；bridge 驗證 result.callId 等於當次 Provider call，錯配停止且保留已觀測 usage。native owner 的 /0.3 實作由 WP08.0 B1 承接，具體狀態見 WP08 receipt（原 EMORAPY 紀錄）；不以 port 存在宣稱已授權 DB 讀取。

Native schema／typed port由[read-tools.ts](../../src/server/ai/conversation-runtime/contracts/read-tools.ts)承接；ToolCall重用context.ts唯一schema。[scoped executor](../../src/server/ai/conversation-runtime/scoped-read-tools.ts)沿真source port＋assessor逐次重核來源及權限，已有Personal本地DB consumer；不自帶DB或正式數值default。失效／失敗結果不帶source text；`source_not_available`是已核scope內無可用指定來源，`scope_not_available`代表fresh來源權限拒絕，host必須區分普通miss與不能續用舊context。Shared實際接線及host失效策略依WP07（原 EMORAPY 紀錄）及WP08.1後續包。

- `search_history({query, cursor: Id|null})`、`read_source({sourceId, revision: Revision|null, cursor: Id|null})` 是候選最小工具；thread／owner／scope **由 server 綁定，不接受模型指定任意值**。
- ToolCall：`{callId, operationId, attemptId, name, arguments, scopeDigest}`；同 callId 同 arguments 可回讀 receipt，不重複執行副作用；MVP 只有讀取工具。
- ToolResult：`{callId, status: ok|empty|not_available|stale|budget_exhausted|error, items: {ref: SourceRef, text, isExcerpt, nextCursor: Id|null}[], nextCursor: Id|null, truncated: boolean, reason: string|null}`。
- search首版是逐code-point同法lowercase的literal lexical match，按canonical seq排序，沒有語義ranking承諾；結果是原文短摘錄。逐字修改／核對必須read_source；摘要不能代替原文。search miss不代表不存在。
- 每次scan來源數／result數及輸出code points由server明確limits控制，完整序列化request的tokens另在續輪發送前計量；最多calls／attempts／總時間由run policy控制。超限回typed result，不傳半個JSON、不靜默全量歷史。cursor綁query／scope／view／來源revision，不能授跨Room存取；末頁若省略前文仍是excerpt。
- /0.35 cursor綁完整turn（含operation）、principal、readStamp及scope除scopeId外的全部實質欄位。同run／來源與權限未變的重新載入可沿原cursor繼續；scopeId只識別當次投影，不作跨frame權限。每次serverContext仍須精確等於本次captured完整scope，逐次fresh來源核驗不變。此接點已按WP06 §25.2完成本地驗收；舊scopeId拒絕測試已承接新語義，跨operation／實質scope／fresh來源反例仍保留。
- call/result 成對留在 attempt context；不能在 compaction 邊界切成孤立 tool result。中途撤回先回 stale／not_available，再依 C7 處理已污染 context，不能繼續使用舊 tool text。

### C5 Reply 與 CaseBrief 維護

`ReplyCandidate`：`{schemaVersion: reply/1, operationId, attemptId, snapshotId, replyToTriggerId, text, citedSourceRefs: SourceRef[], proposedCaseDelta: CaseDelta|null}`。回覆只由 publication adapter 對目標 audience 發布；不得攜帶未核准 UI action／Agreement／外部副作用。

Personal原子publication以canonical message保存正文、既有domain receipt保存因果來源、同Provider ledger不可變binding連到精確seq1 reply；不複製模型結果或成本。首次提交須重核domain權限並同交易完成run／AI／來源依賴／operation／native published；歷史讀回只核不可變publication事實，不因之後撤回而抹去已發生Provider結果。供Context或UI再用時仍按當前domain資格判斷。具體接線由WP08.1的ecr-personal-publication/1（原 EMORAPY 紀錄）承接，首node、工具續輪最終node及摘要後reply發布均已有本地DB驗收；產品route仍待接線，不能當作Production已發布。

Personal 中斷恢復的來源 manifest 依 recovery /1.2 §8（原 EMORAPY 紀錄）：conversation B1 同交易保存實際 C3 manifest 到既有 pending domain run，publisher 保留最終已發布 C3 的相同欄位語義；不能用 wire requestDigest 填補來源 manifest，亦不能讓 recovery 重新組裝當下來源冒充過去輸入。這個持久化接點及已知最終reply的本地recovery已在D3d1獨立驗收；完整recovery與產品接線仍pending。

`CaseBrief`：`{schemaVersion: case/1, threadId, revision, epoch, throughSeq, issues: Issue[], openQuestions: Question[], progress: Progress[]}`；空三陣列是合法狀態，不為閒聊捏造問題。throughSeq 是本 thread 已處理水位，同 thread 的 sourceRef.seq 不超過它；跨 thread evidence 不跨 thread 比較 seq，仍須 scope 授權。

- Issue：`{id, summary, status: open|resolved|reopened|disputed, perspectives: {actorId, statement, sourceRefs}[], hypotheses: {id, statement, uncertainty: tentative|disputed, sourceRefs}[], sourceRefs, supersedes: Id[]}`。同一 Issue 的 perspective actor 唯一；CaseBrief 與 CaseDelta 共用此規則。
- Question：`{id, text, askedBy: human|assistant, sourceRefs, status: unanswered|answered|withdrawn}`。
- Progress：`{id, description, sourceRefs, status: proposed|user_confirmed|superseded}`。描述可含簡短依據，不保存 raw internal chain-of-thought。
- CaseDelta：`{baseRevision, epoch, throughSeq, scopeDigest, sourceRefs, changes: {op: upsert_issue|upsert_question|upsert_progress|supersede, targetId, value}[]}`；每種 op 對應上述完整 typed record；supersede 的 value 為 `{replacementId: Id|null, reason}`。schema 不接受任意 JSON patch 修改 owner／scope。
- `applyDelta` 先驗 scope／來源、再以 expected revision CAS。回 `applied(newRevision)|noop|stale|invalid|unavailable`。同一維護 operation 重送只回原 receipt；stale 不硬覆蓋、不 merge 模型自由文字後當成功。
- 同回合輸出 delta 是 optional；公開 reply 的必要 schema 不因缺 CASE 而失效。若 provider schema 無法隔離兩者，先只輸出 reply，maintenance 另走有 budget 的候選路徑；選定方式由 D5 決定。
- Profile 更新與 DurableMemory promotion **不是** CaseDelta 的隱含能力；有新寫入能力再定獨立授權／確認契約。

**Shared 已發布回合的維護資格。** 先證原回覆已發布，在同一交易重查當前 Case／Room／關係及兩位成員的 AI 使用資格，再核目前 Brief 版本。候選可用的人類來源限原發布收據內、位於同 Room 原截止位置內、且現時仍合資格的引用。舊回覆的歷史可見性依原 Room 權限。撤回、Human Only 或待確認的 Charter 可停止維護，版本過期須放棄舊候選。驗證入口只返回身份、版本及引用。後續實際派送或提交各須重核資格。WP11 A2 工作包與驗收（原 EMORAPY 紀錄）

維護 scope 綁原發布、當前關係及 Charter 版本、已核原話和現行 Brief 依賴。普通新訊息未進原回合的截止位置，不改原維護 scope。原發布的存取仍有效時，已提交請求先按原請求 digest 讀回原維護收據的結果及版本。同一原回合有收據且請求改變時回 conflict。首次保存依當前維護 scope 核權及比對 Brief revision，最後以 DB 時鐘重核已使用的批准後提交 Brief 與收據。No-op 只保存收據。不成功寫入收據時回滾 Brief。此持久入口已隔離驗收，正式觸發依 D5。

**Shared CaseBrief 撤回後重建。** 獨立重建入口沿上述發布鎖序和同一 Room／epoch／版本核權。先由新發布收據驗本輪仍合資格的人類來源，再從舊 Brief 的引用 metadata 驗來源本人撤回。可確認撤回的來源須與原引用的 Room、訊息、作者、原文版號及序列相符，且當前未來用途版號較新。若新發布收據亦依賴該來源，該收據不合重建資格。原 Brief 正文及撤回原話不得進入重建輸入。重建只用新發布收據中當前合資格的原話，scope 綁現行 Brief 版本、失效證明及本輪合資格引用。已確認撤回、舊版本、核對失敗及無須重建各有獨立結果。已核合資格原話可早過舊 Brief 水位，提交水位仍保持單調。重建候選以現有 revision CAS 及收據原子提交，後續會話沿原 Context 核取新版本。自動提案及觸發依 D5。WP11 A4（原 EMORAPY 紀錄）

**Shared 發布後維護輸入。** 內部 reader 依原發布及當前 scope 核權後，只讀工作指定的合資格人類原話，以存入發布收據的正文 hash 比對讀到的內容。普通維護沿同 scope 讀當前合資格 Brief。重建輸入省去舊 Brief 正文。兩位參與者的實際身份只供服務端建立一致的 Room speaker 對照，模型沿相同 Room 代號引用原話。維護派送及保存時各自重新核權。 WP11 A5（原 EMORAPY 紀錄）

**Shared 維護提案。** 模型只取得當次議題代號、Room speaker、現行可用的議題資料及選取原話。模型提案可明示 no_change 或更新一項議題。Server 依原始資格映射選取來源，再綁 scope、版本及單調水位。新觀點的原話須屬於其作者，未指定的觀點及狀態依原 Brief。維護輸出經 CaseDelta reducer 及存回交易重核，保留原公開回覆與收據的獨立生命週期。

**Shared 自動維護超額的目標契約。** 精確計數確認當次選取無法派送時，由當前 work claim 保存零派送結果。已開始的 attempt 走既有恢復，普通回覆的發布維持原時序。分批時，實際評估的來源、原發布身份及 CaseBrief 水位各有持久證明。只有合資格的原話可供更新，保留尚未評估來源的後續資格。分批、相容性及隔離驗收見 WP11 A7.3（原 EMORAPY 紀錄）。

維護在共用 Runtime 的獨立 operation 登記一個 `case_maintenance` 首 node，嚴格輸出格式、專用 profile、計數投影和凍結請求沿同一組身份證明。請求投影與解碼規則從同一資格輸入建立並固定。0161 的單次派送權與模型終態已隔離驗收。提案與不更新分別保存專用 terminal kind、結果 digest、用量及原 attempt，公開發布狀態均為 withheld。已知截斷保留收到的用量，結果不明沿原 attempt 追蹤，重播沿原收據。原已發布回合作維護來源。首次有效提案與合法 CaseBrief 更新可在同一交易保存，回滾保留已提交的派送紀錄。發布後 executor 在同一派送交易核對當前維護 scope，再交一次已授權的派送。保存前撤回來源會保留已知模型用量，Brief 維持原版。已按原 attempt 記錄結果未知時，晚到合法結果只附於原觀測序列。這兩個出口已隔離驗收。持久維護工作以原發布去重，在明示的 namespace／Room 內保存唯一子 operation、來源參照及 scope digest。登記重播依已保存的原身份讀回。工作期限以資料庫時鐘計，二次領取增加 fence，舊 fence 不能授權派送。工作領取與原話資格各自核對。已領工作由專用 profile 和相同請求投影計數。營運預留使用同 Case scope，與派送權同交易保存。來源撤回時，已排隊工作會在模型計數前停止。原 B1 已存在時，接手先讀原收據、跳過新計數和生成。Brief 提案的處理結果與原模型首終態在同一交易保存，以子 operation／attempt／結果 digest 綁回工作。只依資料庫的復原等原派送 lease 到期後按原請求收尾。晚到結果只進觀測，原終態保持。若已有提案終態而無完整效果證據，工作保留待核。隔離應用程式已驗證明示 Room／Case 範圍內的待派送工作可由應用程式接手，原 B1 由 drain 掃描及復原。真程序兩次中斷後，原 graph、B1 和已發布回覆仍可讀回。有明示期限的維護工作在入列時由同一資料庫時刻保存期限，重播維持首次期限。無派送已到期則鎖住工作並查模型嘗試存在證據，保存不帶 lease 或模型終態的工作結束狀態。既有嘗試仍由原 B1 終態規則接手。應用程式新派送只選具保存期限的未到期工作，model registration 沿同一值。資料庫背景掃描可在無模型憑證下收尾。已隔離驗真程序等待預算跨期限後無派送、營運預留或 Brief 效果，以及新期限設定下重啟仍採原工作的保存期限，原已發布 Shared 回覆可讀。已發布候選由原 publication Store 依固定 namespace／Room／Case／epoch 及明示序列窗分頁，回原發布身份 metadata。內部 intake 已驗逐筆沿原核權取得現在的 Brief 版本、水位及合資格人類來源。原寫入交易以 exact revision 和來源重新核對，版本變動時拒絕舊入列。發布入列的新工作可在同一原核權交易按當前版本與來源保存。真收據作唯一工作身份，重讀原期限，派送時重新核權。已驗併發與重播，應用程式背景觸發和正式來源規則由 WP11 接續。WP11 A5（原 EMORAPY 紀錄）

**Personal typed結果與安全signal（/0.16，D4.6本地typed產品及持久signal已驗）：** 正式Personal conversation profile可明確選emorapy_private_result_v1，產生只有userVisibleText／safetyCheckRequested的strict產品結果；缺省plain保持相容，summary獨立plain。Format屬profile identity，generation與count使用同一精確schema，source anchor仍由server綁定。普通結果轉原reply/1；安全true轉content-free safety_signal outcome，C6為模型completed，B2為runtime_known／validated／withheld，不能冒充Provider fault或普通AI回覆。原reconcile以精確persisted first terminal、scope／fence及來源核查處理live signal，canonical run withheld/safety_signal並完成，無AI message/publication/check/hold；來源失效仍優先context_revoked。B2後中斷可由原host重入收尾，無重送。原result/1新增kind由新runtime／profile承接，舊reader未知kind仍拒絕；不因此宣稱rolling相容或Safety政策已擴張。DB既有payload／first-terminal matcher亦以最小additive migration承接新kind，沿最新函式保留工具續輪與publication檢查；不能只改JSONB shape或沿過時0140 body。細節、14個app接點（含summary failure排除signal）及migration例外依產品接點§21（原 EMORAPY 紀錄）。

**Shared 啟用撤回後自動重建的資格。** 正式資格快照須綁定已啟用的 Room／Case、epoch、起始發布序列、準備版本、維護期限及輸入上限。兼容配置的選項省略或明示 false 沿原維護資格。用戶資料、模型資格與背景工作繼續沿原權限及持久收據核對。

**Shared 發布後自動發現。** 背景維護可明示 Room／Case／epoch 及起始發布序列。普通 admission 模式須允許生成，且 scope 須同時符合當前 Room 配置及專用維護範圍。未設定或空陣列維持原派送、到期及恢復。每次取固定 Room 序列上界，依序讀一頁已發布收據 metadata。遇到無法確認的收據，保留首個可重試位置，掃完本段再核較新的 Room 上界。工作仍按原發布去重，派送及寫入按各自守門重核權限。產品 Room 已隔離驗發布先於維護提交及重啟零重送，正式自動觸發依 D5。WP11 A5（原 EMORAPY 紀錄）

**CaseBrief 自動重建候選的入口。** 原 `publishedIntake` 只在明示 Room／Case／epoch 與發布序號下界內掃描。普通入列回 `authority_changed` 且該房明示選取 `rebuildAfterAuthorWithdrawal` 時，沿專用入口核原作者撤回、現行 Brief 版號、新發布與仍有效的舊證據，才使用同一持久工作庫。入列以原發布身份重播，並禁止同一版本在既有工作尚處理或結果未知時重複建立。新增欄位需在回退至較舊 strict parser 前移除。隔離驗收及正式開放條件由 WP11 承接。 D5 重建入列驗收（原 EMORAPY 紀錄）

**CaseBrief 背景程序停止。** 程序開始停止時，停止開啟下一筆維護派送及入列。在途單筆工作按原授權、版本、lease、結果及恢復契約收尾；未被接手的工作保留原排隊及期限。已重啟的停用程序仍可恢復和結束舊工作，正常 Shared 回覆依現行 admission。若新舊部署同時運行，舊部署實際停止前仍須按其配置看待。隔離驗收見WP11 A6.4（原 EMORAPY 紀錄）。

**CaseBrief 試行的 Room 分配（本地接線基線）。** 回覆及摘要用同一 Room／Case 所選的 runtime／policy，從入列保存至 work driver、Context 及發布。試行分配只在明確列出的原生 Room 生效。其他原生 Room 保留原 profile 及 checkpoint 分區。CaseBrief 常規維護另按精確發布水位及維護設定接入。切換前由舊版本處理舊隊首，回退亦先停止新入列並按原版本收尾。既有 Room 歷史起點、已發布結果及來源資格由原規則管理。WP11 A7 接線與驗收（原 EMORAPY 紀錄）

### C6 AttemptObservation：每次模型成本和可知程度

已驗收native owner為[outcome.ts](../../src/server/ai/conversation-runtime/contracts/outcome.ts)，producer輸出v2、reader保留嚴格v1相容。實作與驗收見WP08.1 C6.1 packet（原 EMORAPY 紀錄）；它保留原始觀測，不代表Usage結算或完整計費已接通。

`attempt/2`沿用operation／attempt／snapshot／purpose／ordinal／model identity及send／outcome欄位，新增`effectiveServiceTier`；精確形狀由native schema擁有，v1不接受v2欄位或tokens/2。

- `sendState: intent_recorded|sent|not_sent|unknown`；outcome 見第 3 節 attempt 狀態。網路 timeout 未必 not_sent。
- usage各欄是非負安全整數或null；v2在原input／cachedInput／output／reasoning／total之外保存cacheWriteTokens及30m／12h分類，tokenSemanticsRevision為`openai_responses_tokens/2`。aggregate與TTL不重複相加，缺失或非法值不填0；原始矛盾數字保留供normalizer拒絕／reconcile，不在producer修成看似一致。`final`不代表所有欄位／成本已知，rateRevision仍null。
- `effectiveServiceTier`只取實際response.service_tier，缺失或非法值為null，不用requested tier推斷實際價格；observed tier本身也不是定價政策。
- 原 Usage observation v1、正規化及精確估值已按封存來源接入主工作區。[WP13 A1 mapper](../../src/server/runtime/conversation-runtime-usage.ts) 只接受已驗 attempt 和 result event，以凍結方案及明示費率／用途 binding 投影成本。晚到結果沿原序號、digest 與各自時間保留，Recovery 終態不改寫。缺資料回待對帳；錯範圍只回拒絕原因。持久 Usage ledger、分類與 settlement 政策仍由原 Usage owner 承接，見 Usage 來源交接邊界（原 EMORAPY 紀錄）。
- `returnedModel` 保存 Provider 實際回傳的 model identifier（缺值為 null），即使不在允許清單而不發布也保留供對帳；不能只用 requested model 推定實際成本。它是觀測資料，不改 server model policy。
- `httpStatus` 保存實際已觀測 HTTP 狀態（100–599 整數）；未收到 HTTP response 為 null，不從 failure class 反推。只保存狀態碼，不保存私人 error body。
- `providerRequestId=null` 不妨礙本地 attempt 唯一性；多次 observation 用同 attempt 及 observation sequence 對帳，不能按 UI 回覆數推 tokens。
- 用量來源可在同一個 PostgreSQL `REPEATABLE READ READ ONLY` 快照內與產品發布證據核對。Runtime 唯讀入口檢查交易實際模式，沿用原 attempt、事件序列與發布綁定校驗。日後更新要開新快照才能讀到。內部成本結算的鎖讀沿用既有入口。 WP13 唯讀驗收（原 EMORAPY 紀錄）
- 產品用量交接沿原 Personal 或 Shared 發布收據核實指定 attempt。回傳有序用量及原發布身份。同一操作的摘要或工具各有 attempt，只有匹配發布收據的 attempt 帶發布事實。由原 D7 owner 核帳戶、政策與整個操作的扣額。 WP13 產品用量驗收（原 EMORAPY 紀錄）
- 操作用量讀取按原 graph 的 physical attempt 排序，在同一唯讀快照驗各 attempt 及唯一發布。空清單只代表該快照尚無 physical attempt。晚到事件保留原 identity 及序號，由新快照帶出。累積觀測的正規化、更正與核數沿原 Usage 帳本契約。 WP13 整操作驗收（原 EMORAPY 紀錄）
- Provider 觀測及產品發布可由不同交易完成。已記用量的身份、費率版本與 classification 保持原樣，發布事實沿操作層單獨讀。帳本按確認的原費率版本補價，衝突 final 沿具權威更正，待查操作保留 pending。 原帳本接駁驗證（原 EMORAPY 紀錄）
- 已核 observation 可按明示費率版本及分類正規化，之後再按原版本價目估值。缺確認版本以原來源留 pending。營運成本仍經原價卡及身份驗證入口。 WP13 正規化驗收（原 EMORAPY 紀錄）
- 同 attempt 重覆收到等價 final，以最早原事件作為用量來源。final 數字或身份有衝突保留待核，須具權威才更正。原成本核銷及用量選取共用事件條件，帳目各沿自身契約。 WP13 選取驗收（原 EMORAPY 紀錄）
- 原帳本觀測命令以來源事件固定身份，保留每個物理 attempt 的已準備、未送、待核或衝突。產品發布證據獨立隨完整操作返回。結算須另核所有必要觀測已入帳，以及產品終態和原權益政策。 WP13 observe 接駁驗收（原 EMORAPY 紀錄）
- 回覆結算查驗以已完成操作、可核實的發布和原帳本當前觀測的精確全集為前提。Personal 發布收據須仍為 `published`。讀取收據只交後續政策核對。正式結算交易仍須核實最新帳本 revision、原權益及資料變動。獨立維護、撤回及未發布沿各自原政策。 WP13 結算前查驗（原 EMORAPY 紀錄）
- 交易內回覆查驗可在原 PostgreSQL `READ COMMITTED READ WRITE` 按現有順序持有 graph、attempt 及發布／操作列鎖至交易終結。帳本 revision 只能核對帳本變動，正式扣額另需共同持久交易或已驗等效協議。原唯讀快照沿既有入口。 WP13 競爭及鎖驗收（原 EMORAPY 紀錄）
- withheld、compaction/refusal、模型無有效 reply 仍記錄成本。是否扣用戶額度是另一政策，不以 publication 成功與否直接推斷。

**營運quota接點（/0.14，D4.5本地交易與產品consumer已驗）：** operation內native reservation不代替跨operation的scope／environment額度。正式host沿原model-budget repository及相同owner scope，在既有B1 authorizeWithin交易內取得一次營運reservation；真domain authority先核，任一後續gate失敗時與domain effect marker／counter一併rollback。每個paid node用canonical operationId＋真node ordinal去重，summary及tools續輪同樣計數；免費count與durable replay不新增額度。新reserveWithin不開nested transaction，以DB clock定窗口；legacy reserve語義保留。營運worst-case hold、C6實際成本及subscription Usage是三種不同事實；本步不改價格／額度政策或宣稱已結算。精確契約／scope見產品接點§19（原 EMORAPY 紀錄）。

**每次模型派送與營運預留的關聯（WP13 A2.1）。** 共用 host 在 B1 同一交易取得原預留身份，attempt owner 在保存 attempt 和 admission 後寫入唯一關聯。關聯保存原 decision 及 `environment_spend_day` 的實際 key hash，供輪換密鑰後仍能找到原日窗。正常重播沿原 attempt 零再預留。B1 拒絕時的 decision、counter、attempt、event 及關聯一併回滾。早於遷移的 attempts 保留原樣，成本結算與訂閱 Usage 依 WP13 後續工作。隔離遷移及具名驗收見 WP13 工作包（原 EMORAPY 紀錄）。

**依持久觀測結算營運預留（WP13 A2.2a）。** 明示 server 入口先鎖原 graph 與 attempt，核同一 scope 的完整事件，再鎖所綁營運決定及原 UTC 日窗的 spend counter。只有具可信 final usage 和明示費率，或明確未送出，才在同一交易更新原 decision、金額 counter 及關聯上的結算證明。次數計數保持原值。相同 Provider 成本觀測留最早可核來源，重播沿原終態。身份、金額、來源或用量不確定則保留待對帳，已結算後出現矛盾保留原證明。發布與批次接續各循原 owner，訂閱扣額沿 D7。

**營運費率版本選擇（WP13 A2.2c，隔離候選）。** 使用伺服器可信價目時，每則合資格結果按原 B1 時間、已核 Project、原成本方案和實際 Provider／模型／服務級別找到唯一版本。價目時間用毫秒 UTC，含起點、排除終點。晚到結果依各自的原派送基準計算。沒有唯一可用價目時保留原預留。明確未送仍由完整事件鏈核實，可獨立結算。沿用原 `RateCard`、精確成本、結算收據與重播語義。正式價目、帳單核對與自動執行依 WP13 證據及接續（原 EMORAPY 紀錄）。

**分批營運對帳（WP13 A2.2d，隔離候選）。** 一頁使用同一 namespace、repository 預算方案／環境及費率快照。每筆沿原 attempt 交易重驗。已結算資料、無結果資料與其他預算範圍在掃描時排除。未能結算的項目保留預留，其他項目可繼續。游標只標當次掃描位置。新的 sweep 由頭重新檢查尚待對帳的紀錄。

**同回合的訂閱額度預留（WP13／D7，隔離候選）。** Personal 與 Shared 的共用 host 可指定 server-side 預留服務。原產品授權及營運預留通過後，在同一 B1 交易用真實回合的 namespace、operation、觸發者與類型核准額度。直接回覆、兩種摘要、工具後續均沿同一回合的原預留命令，逐次核原預留仍生效。新嘗試只在 B1 issued 後可派送，已保存嘗試按原身份重播。拒絕時原 B1 一併回滾。正常 Personal ECR service 及 Shared application worker 均承接同一選配服務。Shared 同 namespace 僅重用相同預留服務的 worker，換設定沿原停止及重啟。現行部署維持未接訂閱預留，正式帳戶、額度、扣額與啟用權限沿 D7。 WP13 工作包（原 EMORAPY 紀錄）

### C7 Invalidation／Recovery

Native schema／typed revalidation port 已由 [invalidation.ts](../../src/server/ai/conversation-runtime/contracts/invalidation.ts) 承接，結果為 unchanged／changed(invalidation)／unavailable。這是檢查觀測，不是 publication commit ticket；原子 fence／CAS 仍屬 WP03／04／08。

`Invalidation`：`{schemaVersion: invalidate/1, id, threadId, reason: source_withdrawn|source_corrected|profile_changed|membership_changed|epoch_reset|archived|policy_changed, changedRefs, oldRevision, newRevision, occurredAt}`。

- **來源／Profile／membership 失效：** 找受影響 snapshot、checkpoint、CASE、tool cache／jobs；MVP 可整份失效重建。無法證明不受影響就不用舊衍生物。revision 更新與 publication check 必須具有可證明的交易順序，不能先 check 再無條件 commit。
- **reset：** 新 epoch 不沿用舊 context／CASE；舊 provider output 晚到仍對帳成本，禁止發布到新 epoch。人類歷史是否保留顯示依原產品契約，不由 Context reset 等同刪除。
- **archive／reopen：** archive 後不接新 AI run；pending publish 依現行資格停止；reopen 不是自動重送所有舊未知 operations，重新核對 epoch 和 scope。
- **cold start：** 讀 operation receipt，核對 checkpoint provenance，重建 tail；unknown attempt 先 reconcile，不能從 process 不在推斷沒有送出。
- **更正／刪除：** 失效可即時阻止再用；實際資料履行涵蓋持久衍生物、provider state、備份／保留政策，不能只清 cache 聲稱已刪除。

## 3. 狀態機與交易邊界

四種狀態分開保存，避免一個 `success` 把模型、DB、UI 和維護混在一起。

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> preparing: 取得 fence
    preparing --> running: snapshot／attempt intent 已記錄
    preparing --> blocked: scope／budget／context 不可用
    running --> awaiting_reconciliation: provider 或 commit 結果不明
    running --> ready_to_publish: 有合法 candidate
    running --> failed: 已知失敗且無合法 candidate
    ready_to_publish --> completed: 原子 publication receipt
    ready_to_publish --> withheld: 發布時資格失效
    ready_to_publish --> awaiting_reconciliation: commit ack 不明
    awaiting_reconciliation --> completed: 查得 publication receipt
    awaiting_reconciliation --> ready_to_publish: 查得 output 且可合法發布
    awaiting_reconciliation --> failed: 證明已終止且無可用 output
    queued --> cancelled: reset／取消
    preparing --> cancelled: fence／epoch 失效
    running --> cancelled: 停止公開意圖，attempt 仍需對帳
```

| 實體 | 狀態與重試語義 |
| --- | --- |
| Operation | 上圖；completed 只表示 canonical reply 已提交。blocked／failed 只有在server判為retryable後，才可由明確新retry intent建立獨立執行身份並連回原intent；保留舊operation／attempt、成本與原graph預算，不重新開啟原graph。cancelled／withheld 不自動重啟。同source的新執行須先排除未明舊attempt及已發布結果 |
| Model attempt | `intent_recorded → in_flight → completed|failed_known|outcome_unknown`；若 crash 在 intent 後送出狀態未記錄，視 outcome_unknown。known not_sent 才可安全重新安排；provider idempotency 未獲證明前不假設 exactly-once charging |
| Publication | `not_started|pending|committed|withheld|commit_unknown`；commit_unknown 只重讀 operation publication key，不再呼叫模型；查得未提交且仍有合法 candidate 才重試 DB transaction |
| Checkpoint／maintenance | `proposed|committed|noop|stale|invalid|failed|cancelled`；proposed 不可直接被其他 run 當有效 state；新 revision 只由 CAS committed 產生 |

**已知結果但candidate無法恢復（D3裁決；final-reply及normal host已驗，產品route／其餘分支待接）：** Provider的成功first terminal已持久化、host在domain提交前中斷，而沒有可恢復正文時，保留原C6／runtime_known，不改成delivery_unknown或publication commit_unknown。Recovery先在graph→domain一致性邊界讀publication／checkpoint receipt，排除真正未知或仍有執行權的worker；lease過期後須以新fence使舊worker不能再提交，不能只憑process消失或單次查無row就下結論。確認無publication、無未明attempt、無合法可恢復candidate後，operation的邏輯終態為`failed`、reason=`runtime_candidate_unavailable`；不是completed或因權限失效的withheld。既有已提交checkpoint保留，未提交summary不升格。這是可觀測的中斷失敗，不是無損恢復承諾；任何下一次模型呼叫仍須明確新retry intent、fresh權限及budget，保留舊attempt成本。不自動重送，也不把opaque reasoning／完整中間outcome加入持久store。Native operation新增終態及read-model映射須在D3具名finalizer packet接齊，不能先把現有cancelled當failed冒用。

**摘要後尚無final reply的中斷（D3d2本地切片已驗、D3d4已接normal host，產品route待接）：** 依 recovery /2（原 EMORAPY 紀錄） 嚴格分類known summary及其直接未授尾node，邏輯failed/runtime_interrupted，保留committed checkpoint與已知成本。摘要的typed來源manifest與完整C3／wire requestDigest分開，不為終結run假造輸入；unknown／來源失效仍不套此規則。共用execution store接點現命名為reconcileOperation（D3d2初名recoverExpiredOperation），原D3d1行為保留，沒有新平行coordinator或自動重送。

**已有durable unknown first terminal（D3d3本地切片已驗、D3d4已接normal host，產品route待接）：** 依 recovery /3 §11（原 EMORAPY 紀錄），在真lease到期、fresh來源權限成立及無publication後，可終結application為failed/delivery_unknown並增加head fence。Provider first terminal仍unknown，reservation／未知費用不釋放；新human是新intent，仍受自己的fresh admission和account budget約束。同source不自動重送。Native recovery若已有first terminal則沿strict reader分類；尚無first terminal的建立與觸發是另一接點，不在持鎖finalizer內嵌套public recover交易。

**normal host自動恢復（D3d4本地host已驗，產品route待接）：** 依 recovery /4 §13（原 EMORAPY 紀錄），過期而無first terminal的strict tail由既有finalizer回content-free recovery identity，交易外呼叫native recover，再以fresh finalizer分類。新human遇queued可處理具名同scope前驅一次並重新acquire；不在鎖內呼叫native public transaction、不自動重送舊source、不掃過尚未支援或權限失效的前驅。Live lease不觸發unknown，GET不承擔此mutation。

**來源已失效的公開意圖終止（D3d5本地host已驗，產品route待接）：** recovery /5 §15（原 EMORAPY 紀錄）將共用內部接點命名為reconcileOperation。完整metadata已證實原權限失效時可在live lease下cancelled/context_revoked並封住舊fence；資料讀取失敗不等同失效。Provider first terminal、pending／unknown及費用保持，不藉取消公開意圖宣稱遠端停止；合法新human可按fresh來源續行。首包只涵蓋已B1、原head/fence且有durable manifest的回合，queued／preparing及head已前進另處理。

**已知 Provider 終結與未完成工具鏈（D3d6本地host已驗，產品route待接）：** 依recovery /6 §17（原 EMORAPY 紀錄），strict first terminal為failed_known／not_sent時已不能合法續輪或發布，因此可於live lease下failed/provider_attempt_terminal；不自動重送或釋放hold。已知tool_continuation但流程中斷、或其合法直接未授後繼，則在lease真到期後failed/runtime_interrupted。其他活worker／unknown／reply／summary沿原保護，來源失效仍是cancelled/context_revoked，兩者不混用。

**正式容量 count（D4.1本地SDK／DB接點已驗，產品與live待接）：** 官方免費input_tokens端點作受控preflight，沿actual request projection雙digest、count-only hardened出口及每次外送前fresh scope／execution claim／DB lease檢查；不另建付費graph，也不放寬paid B1。未知count為unavailable，不作0或fallback test_fixture；完成後C6 usage仍是實際計費觀測。Native adapter由[conversation-input-token-counter.ts](../../src/server/ai/conversation-runtime/conversation-input-token-counter.ts)承接，原boundary及normal host各自擁有出口／每次權限核查。精確接點及synthetic／live claim邊界依正式計量 /1（原 EMORAPY 紀錄）。

**Native 計數的 Provider 資格（WP15 R6，本地驗收）。** Personal 與 Shared 的正式 constructor 以 exact count projection 的輸出格式、模型和 reasoning 辨識 reply／summary，再從原 Responses availability 及對應 closed semantic profile 確認資格。Shared 另核現行 source-time 規則。任一資格缺失、錯配或不可讀，該投影回 `unavailable`，正文停止於出站前。符合資格的計數仍依原 fresh source、claim 和 lease 檢查，付費生成在 B1 交易重新核對資格。獨立的 R6 驗收及派工（原 EMORAPY 紀錄） 涵蓋缺 reply、缺 summary 及兩種正式 constructor 正常摘要。

**準備流程自己停止（D4.2本地接點已驗，產品待接）：** 原worker在確認自身流程已結束、尚無paid B1時，可用精確turn／worker／fence結束preparing為failed/runtime_not_dispatched，domain run明確withheld且保留null input manifest；沒有生成輸入就不虛構manifest。核原pending run、零attempt／publication與head同一fence後，同交易head+1及run終態。來源撤回不要求恢復eligible才能停止自身；已派送／未知／另一worker不可套此方法，native事實與reservation不改。Native方法及exact replay由[execution store](../../src/server/domain/private/private-runtime-execution-store.ts)擁有；窄CHECK／本機migration與驗收層依正式計量 /2 §12（原 EMORAPY 紀錄），不代表queued／crash recovery、正式DB或Production均完成。

**Personal產品request identity（D4.3本地service已驗，factory待接）：** ECR operationId沿human append的canonical run UUID，operationKey承接client request key；canonical run的intent建立key不改寫。可信domain adapter綁定owner／thread／source／run／client key並以持久identity重入，不能把邏輯requestDigest當Provider manifest。Legacy及ECR claim沿同thread DB鎖互斥，沒有failed intent的新key自動paid retry。精確算法、結果／舊lane相容及當前實作scope依產品接點 /3 §13（原 EMORAPY 紀錄）；產品factory、rolling cutover及Production仍未完成。

**過期的零派送準備回合（D4.4接駁中）：** 原reconcileOperation可在DB時鐘證明preparing lease到期，且同一graph/domain交易完成D4.2等價的零attempt／零publication證明後，以原子runtime_not_dispatched終態解除前驅阻塞。Live worker保護、原owned-stop身份及paid/unknown恢復邊界不變；queued不能當成已過期。共用private transaction helper保留單一零B1判定，不新增外部取消權。精確接點與consumer依產品接點 /4 §17（原 EMORAPY 紀錄），尚未實作驗收。

交易邊界：

1. **T1 Human write：** 驗 principal／membership，canonical message＋idempotent command receipt 同 transaction。AI 觸發可由可恢復 outbox／operation intent 承接，不能在 human 已成功後把整個發送顯示成不存在。
2. **T2 Admission：** 唯一 operation key、排隊順序、fence／expected epoch、runtime revision；持久 intent 在 Provider 前。網路呼叫不持有長 DB transaction。
3. **T3 Checkpoint：** 驗 expected checkpoint revision／source eligibility／epoch／fence；CAS 提交。新 human append 本身不必使覆蓋舊 prefix 的 checkpoint 作廢，但不得被壓縮 job 覆寫或漏接 tail。
4. **T4 Publication：** 在同一一致性邊界核 scope／epoch／fence，保存 assistant、replyToTrigger、source deps、publication receipt、event/outbox。雙 worker 只有一個成功。DB constraint／鎖策略待 store mapping 定案，但必須能證明此原子性。
5. **T5 Maintenance：** 獨立 receipt＋CAS 更新 CaseBrief；重複回讀、stale 放棄或按最新來源重新安排，不回滾 T4。費用觀測以 C6 replay 補齊，不依賴 UI 收到 response 才記帳。

Personal queue互斥：新queued回合不能搶占另一preparing／effect_pending／reconciliation_required回合，即使新登記的是較早訊息；過期接手仍綁原operation。完整產品FIFO需T1原子admission，局部queue排序不足以證明。具體時序及驗收見WP08.1的private-execution-store/1.3。

**Personal持久執行接點（接駁中）：** WP08.1 packet（原 EMORAPY 紀錄）固定獨立thread fence、既有run／source identity、thread→authority→execution鎖次序及DB時間lease。只有沒有external intent的過期preparing可重取；effect_pending不能因lease過期重新發送，改走reconciliation_required。readClaim的active只是當次權限觀測。Admit／acquire／readClaim、來源／checkpoint接點及B1/B2的same-ledger授送／結果已分步本地驗收；D3a亦已本地接通真Personal same-tx domain proof與effect marker，原A規劃的獨立markExternalIntent並非現有發送API。正式Provider授送須經graph→domain→provider gates／budget的整體commit，不以marker或readClaim單獨授權。完整T2／T4、產品T1原子admission及資料生命週期仍循後續WP09／D6，不以局部表／測試存在推定已部署。

### 3.1 對產品 read model 的映射

| 內部結果 | UI 可依賴的意義／恢復動作 |
| --- | --- |
| human 已 commit、operation queued／preparing／running | 人類訊息保持已發送；AI 顯示處理中，不能把 human 一併標失敗或重新提交 |
| awaiting_reconciliation／publication commit_unknown | 顯示結果待確認；只允許 readback／reconcile，不提供會重送模型的普通 retry |
| blocked：scope unavailable／context budget | 顯示暫不可回覆及可恢復原因類別；保持人類訊息。技術 lookup 失敗不變成要求重新同意 |
| failed：已知無有效 output | 顯示本回合未完成；只有server判為retryable且fresh budget／authority有效才提供明確retry intent。沿D3已知candidate不可恢復裁決保留原operation／attempt及舊成本，retry以獨立執行身份連回原intent，不重置原graph budget／deadline；native lineage接點仍待finalizer包 |
| failed／runtime_candidate_unavailable | 顯示本回合因中斷未能完成；無canonical assistant可展示。Provider結果與成本已知部分保持原紀錄，僅在上述recovery及server retryable條件成立後接受明確重試，不宣稱還能找回原文字 |
| withheld／cancelled | 沒有已發布 AI 正文；給不洩漏私人來源的原因類別。權限變更後不能自行重新發布舊 candidate |
| completed／publication committed | 顯示 canonical assistant message ID；SSE／reload／re-login 都用相同 ID 去重 |
| maintenance failed／stale，但 reply committed | 使用者仍可讀回原 reply；記錄維護狀態，不能把聊天改為失敗 |

具體 HTTP code／本地化文案沿現行 API／UI owner，在 WP02／09／12 完成 mapping。新 runtime 首個切片先保留現行可確認的發布方式；若改 streaming，未經 publication 核准的 token 不能先當共同 Room 的正式回覆對外洩出，需另定 provisional display 與撤回語義。

## 4. 分支／故障矩陣：開發與驗收共用

這是已識別範圍的必測分支，不宣稱列盡所有未來功能。新增一個行為分支，需同時補契約結果、UI／資料後果與對應 case。

| Case | 觸發條件 | 必須得到的結果／禁止副作用 |
| --- | --- | --- |
| F01 | 同 key／同 digest 雙請求 | 同 operation／receipt；最多一個公開 reply，不重扣同 observation |
| F02 | 同 key／不同 digest | idempotency conflict；不呼叫 Provider、不改原 operation |
| F03 | Shared 普通人類聊天無 AI trigger | 只保存人類訊息；零 AI attempt |
| F04 | 排隊／推理期間新訊息到達 | 人類可保存；snapshot watermark 固定；下一 run 可取得新內容，replyToTrigger 清楚 |
| F05 | 兩 worker／lease 過期後舊 worker 回來 | 舊 fence 不能 checkpoint／publish；未知 provider attempt 不因 lease 過期重送 |
| F06 | 第 2 輪詢問「第二個建議」／修改前稿 | wire 含前 assistant 的正確角色與原文或可讀 ref；必要時 exact read，context 存在與模型答對分開評分 |
| F07 | A／B creator 對調 | 同授權資料與 speaker mapping；不能 owner-only 回憶偏向 creator |
| F08 | 多次 compaction 後重啟 | 同 epoch 從 checkpoint＋tail 重建；當前 trigger 一次，原文仍可讀 |
| F09 | compaction 被拒絕／timeout／輸出無效 | 不覆蓋最後 checkpoint；若無可安全容納的 context 則 blocked；任何 tail-only 降級須明示而非 complete |
| F10 | 單條 user／Profile／CASE／tool 過大 | typed budget/context 結果；不悄悄截斷當前訊息，不無限提高 context 限額 |
| F11 | compaction 中新 human append | checkpoint 只覆蓋原 prefix；新 tail 保留；不同於 scope 改變的 invalidation |
| F12 | 撤回／更正在發送前、工具後或發布前發生 | 各 checkpoint 重新核對；污染 snapshot 失效；不得把不再合資格 output 公開 |
| F13 | 換 relationship／成員移除／新 Room | 原專屬 Profile 不搬給新受眾；適用既有關係開新 Room 無逐項重新分享 UI |
| F14 | reset／archive 期間 Provider 晚到 | 不發布到錯 epoch／封存會話；成本仍對帳，reopen 不自動重送未知 run |
| F15 | send 後 timeout／worker crash | outcome_unknown；讀 receipt／provider 可用回查，沒有證據不能當 not_sent 重跑 |
| F16 | output 成功但 publication DB ack timeout | commit_unknown；讀 canonical receipt，禁止再叫模型；有既有 reply 就同一 readback |
| F17 | 合法 reply 但 CASE delta 無效／維護 DB 失敗 | reply 可以正常發布；maintenance invalid／failed 可觀察，不能吞 reply |
| F18 | 舊 CASE job 晚於用戶否認／新 revision | CAS stale；不覆蓋新更正，不讓 AI 自述循環成事實 |
| F19 | tool 找不到／無權限／stale／到上限 | typed bounded result；不越界搜尋；不以空結果宣稱所有歷史都不存在 |
| F20 | tool call/result 遇 compaction 邊界 | 合法成對保留／一起摘要，無孤立 result；provider schema golden 測試 |
| F21 | 舊 AI 為 legacy_unknown／不明來源 | 依 D3 分類，不全量放行；缺失標記，非新 thread 測試偷偷繞過舊資料政策 |
| F22 | reply withheld／compaction 失敗仍付費 | attempt observation 留存，成本 unknown 不作 0，用户扣額另由政策 |
| F23 | readonly scope／Profile resolver 暫不可用 | unavailable 與 empty 分開；不使用過期共享 cache、不要求用戶重新同意來補技術錯誤 |
| F24 | SSE 斷線／reload／重新登入 | 讀 canonical publication，重複事件去重，無重複對話氣泡；401 後不顯示前 principal 資料 |
| F25 | 部署中途新舊版本／rollback | operation pin 固定；無相容 reader 時暫停 AI，保留人類聊天與新資料，不刪庫回退 |
| F26 | export／delete／retention | 新 checkpoint／CASE／工具 artifacts／provider refs 在 inventory；只清 cache 不算履行完成 |
| F27 | reply refusal／空 output／schema invalid／輸出達上限 | 不發布假成功或殘缺 schema；保留 attempt／usage、已知失敗原因；重試須 bounded 並與 outcome_unknown 分開 |
| F28 | 起始未登入／非 Room 成員／trigger 不存在／scope 查詢失敗 | admission 前拒絕或 unavailable；零 Provider call，不透露別人的資料存在，不創建偽成功訊息 |
| F29 | 工具迴圈不終止／總 attempt、tokens、時間或成本超限 | 每次送出前檢查 operation 的累計 budget；停止新 call，已知成本／未知成本保留，不能用每次新 attempt 重置總上限 |
| F30 | 使用者取消／網路中斷／worker 中止 | client 斷線本身不等同取消；明確取消需 server receipt／fence，已送 Provider 可能仍計費；無 receipt 不宣稱已停止或可安全重送 |

**F30 明確停止的交易界線。** 由原產品身分對已辨識的單一回合提交停止命令。成功提交後，原回合不得取得新派送權、提交新摘要或發布回覆。若第一筆或後續 B1 先提交，該次已有派送權，即使傳輸當刻尚未出站也保留可能派送、結果與用量狀態。較早已發布的回覆仍由原收據讀回。停止前的原訊息、既有摘要及其使用資格各依原權限。產品收據、執行 fence 與模型嘗試各沿其原 owner，接點和驗收見 F30 工作包（原 EMORAPY 紀錄）。

## 5. 可交接的虛構 payload fixtures

以下是**完整語義案例，不是已可送出的 wire JSON**。實際 serializer／runtime 選定後，WP02 必須輸出可執行 golden fixtures，補齊 C1–C7 required fields；不能將這一節直接標為 Provider contract PASS。

| 欄位／片段 | `personal-followup-01` | `shared-two-speakers-01` |
| --- | --- | --- |
| thread／epoch／watermark | fictional-thread-p／1／3 | fictional-room-s／1／4 |
| participants／actor／audience | p1／p1／[p1] | [p1,p2]／p2／[p1,p2] |
| trigger／operation／relationship | p-m3／p-op1／null | s-m4／s-op1／fictional-rel-1 |
| policy／mode | version p1，Personal 支持及資料邊界 | version s1，Shared 調解、雙人身份及資料邊界 |
| checkpoint | null | null |
| Profile | p1：偏好簡短回覆，合資格；其他 fields 空 | p1／p2：各一份合資格投影；p1 owner-only 虛構條目「計劃轉工」必須不存在 |
| CASE／Memory | null／[] | null／[] |
| messages | seq1 p1 human「給我兩個開口的方法」；seq2 assistant「一：先約時間；二：先描述感受」；seq3 p1 human「用第二個幫我寫一句」 | seq1 p1 human「我想談家務分工」；seq2 p2 human「我覺得自己已經做很多」；seq3 assistant「可以先各自列出做過的事」；seq4 p2 human「@AI 我想先說我的部分」 |
| 工具 | scoped search／read，server 綁 personal thread | 同一 schema，server 綁 Room audience，不接受 p1 私人 thread |
| 預期 response 意義 | 以「描述感受」寫句子，不重選第 1 方法 | 回應 p2 當前意圖，保留 p1 立場，不將 p1 私人條目帶出 |

測試再派生三組：① 將前段壓成 checkpoint 並保留 current trigger；② 在 read_source 後撤回來源；③ 在 Provider 回來前 reset epoch。golden assertions 檢查實際序列化的 instruction hierarchy、各 role／speaker、trigger 一次、隱私條目缺席、工具配對和 provider 參數；模型品質另用固定 rubric，不以 JSON 正確等同答對。

## 6. 從 draft 到工程可依賴的契約

凍結前必須補：D1 的實際 runtime／store mapping；C2 Profile value 類別／預設；D3 舊資料分類；D4 tokens／rounds／時間與付費上限；D5 CASE 排程／可見性；D6 資料保留。不是所有項都阻塞每包，依工程工作包（原 EMORAPY 紀錄）判定。

freeze receipt 附規格內容 hash、source SHA、已採納條款／未決、不允許自行決策項、contract fixtures、變更 owner。收到新約束時先更新本契約，再更新受影響實作／fixture；不能讓每條線各自解釋同一 `unknown`、`stale` 或 `success`。


### D4.7 owned續輪停止（/0.18，本地驗收完成）

Personal原host已await本次run返回not_completed，可用captured worker＋完整turn向原reconcile交還執行權。Live lease新增豁免只給真tail completed summary/tool，或tail無attempt且其真相鄰前驅completed summary/tool；以原持久receipt分類，不按錯誤字串或caller指定attempt猜測。原graph→domain鎖、head fence、來源優先context_revoked、publication排除與native事實保留，結果沿runtime_interrupted。Plain reconcile、pending／unknown／known final reply保持原live規則。精確契約由產品接點§23.5 /7.1（原 EMORAPY 紀錄）取代原/7的reason白名單與predecessor輸入欄；不是通用取消權或新重試平台。


### D4.8 產品構造接點（/0.19，本地native及compiled HTTP已驗）

Personal runtime由同一constructor按explicit legacy/ecr_v1選唯一conversation executor；缺省legacy，ECR缺合法policy/provider/active quota不fallback。新planner只讀exact gate IDs/revisions，B1保留最終native驗證，constructor不bootstrap。原claim expiry由host明確傳initial planner，整個run不延長deadline或重置reservation；cost exposure是保守hold，不是C6 actual或subscription扣額。Reflection沿原adapter/receipt，無Shared行為改動。精確shape、policy、六個source owner及consumer見構造契約§8（原 EMORAPY 紀錄）；沒有正式配置值、模型品質或Production完成claim。

四個OpenClaw app loader使用bundler可解析的literal module specifier，保留原ABI guard及cache；source-native成功或bundle檔案存在不代替compiled consumer驗證。構造契約§10–11 /1.2（原 EMORAPY 紀錄）記錄實際HTTP Red→Green，沒有改動upstream core或Provider語義。Browser及既有Profile／Memory接駁、真模型及Production仍按Roadmap驗收。
