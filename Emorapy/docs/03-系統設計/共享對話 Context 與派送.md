# 技術設計與契約｜共享對話 Context 與派送

> ECR-001 target承接差異（2026-11-10）：依[共享AI業務§2D](../02-業務規格/業務模組/共享%20AI%20授權與介入.md#2d-ecr-001-shared持續歷史與跨room資料方向)，新ECR正常AI對話不沿用本文件舊bounded-window之外逐段批准規格，也不新增完整歷史啟用流程。跨Room已整理Profile／Memory依持續分級／關係／受眾自動投影的方向保留；原始私人對話、Human Only、撤回與舊不使用承諾不自動放行。新source／authority mapping依Shared /0.2（原 EMORAPY 紀錄），舊實作與既有承諾的相容仍須核對，本文件的歷史runtime敘述不因此變成新runtime已部署。

> 文件身份：草案；本設計擁有 Shared Room 的 source selection、charter／Frame 依賴、dispatch、readback、失效與 recovery 技術邊界。產品資格由[共享 AI 授權與介入](../02-業務規格/業務模組/共享%20AI%20授權與介入.md)擁有；Direct Mention具名修復與永久qualification successor的2026-11-07交付證據回05主源（原 EMORAPY 紀錄）。其他task、完整mixed-version及較廣recovery仍未由此交付證明。

## 0. 文件身份與責任

| 欄位 | 填寫 |
| --- | --- |
| 項目 | EMORAPY |
| 文件身份 | 草案；未有確認採納事件 |
| 設計類型／scope／適用基線 | Shared Room message、Context、AI dispatch、Frame、source invalidation；Direct Mention具名交付回05，其他provider／hosted／mixed-version範圍仍未確認 |
| 內容主源 | 本文件；擁有 shared source manifest、charter／version fence、dispatch／publication／readback 及局部 recovery |
| 相關業務／產品語義 owner | 02 Shared Room、共享 AI、Capsule／Memory、Safety modules；本文件不批准業務權限 |
| 維護者／Decision authority | 03 shared runtime owner；Room／Case／charter 決策回 02；正式 native handoff 待確認 |
| 來源、AC／需求 reference | AI-R01–R08、AI-AC-01–09、CAPS／MEM／SAFE 相關規則；結果回 05 |
| 唯一確認事件 reference 與適用 scope／revision | Direct Mention採納及具名交付沿05正式啟用任務；不提升其他draft／未決scope，source行為仍按目前檔案核對 |
| 未決／阻塞 | Guide source 形式（包括 current candidate 對 plain leading `@Emorapy` 文字的額外 guard 是否屬產品規則）、較長歷史逐次選取、Frame 上游 freshness、source invalidation 全鏈、跨 reload／provider recovery 尚未完成跨層核對。 |

## 1. 設計目標、邊界與選用章節

- 要支援的產品能力／契約：把 human message 保存、AI intent admission、source manifest、provider dispatch、結果 publication 和 Room readback 分開。
- 技術設計目標與限制：client 不提供可信來源內容；server 重讀 exact message／version、Room／Case／charter／Frame／source-time；結果不明不得自動重派。
- 明確不涵蓋：Room membership／產品 mode 語義、private source consent、Agreement／Memory／Safety 的業務資格、provider activation、hosted release。
- 外部依賴與 failure boundary：Room／Case service、charter policy、source-time authority、Frame／Memory compiler、provider readiness、event／realtime read model。
- 適用小節：架構、API／event、Data／source manifest、Runtime／recovery、共用錯誤／一致性。

## 2. 系統、component 與資料／trust flow

| Component／external system | 技術責任 owner | 收到的資料／事件 | 輸出／副作用 | Trust boundary／principal context | 持久化／觀測責任 |
| --- | --- | --- | --- | --- | --- |
| Room／Case service | Room domain | participant command、expected version | human message、charter／Frame／Room version | authenticated participant、Room／Case scope | transaction、version、receipt |
| Source-time authority | shared AI runtime | exact source、建立時 charter、作者 future-use | eligible／prohibited／unknown source decision | server source owner；可見不等於可用 | source metadata／manifest |
| Context／Frame compiler | shared context owner | bounded Room messages、Capsule／Memory、claim lineage | exact manifest、hash、Frame candidate | audience／purpose／scope／duration | compiler result／dependency record |
| Model task／provider | provider owner | task、manifest、charter／authority、budget | attempt、result、delivery／usage | server credential；provider 非 product authority | operation／attempt／exposure receipt |
| Room read model／realtime | frontend／Room owner | saved message、intervention status、hold／invalidated event | neutral status／published output | current authenticated Room participant | readback、broadcast；不負責 dispatch |

主要資料／控制流分兩條：普通訊息為 `ordinary human append → message receipt／Room readback`；structured AI request 為 `request → readiness／source-time admission → (reject before insert | human append + AI operation) → exact source manifest → budget／dispatch → provider result → schema／authority／safety recheck → publish／withheld → Room readback`。Source invalidation 另走 `source correction／withdrawal → reconciliation hold → receipt／generation readback → safe release`。

## 3. 契約表示（只展開適用範圍）

| 契約種類 | Consumer／producer | 語義 owner／reference | 表示範圍及版本 | 驗證／錯誤／相容性 | 目前契約本體／交接 reference |
| --- | --- | --- | --- | --- | --- |
| Human message／AI intent | Room append；participant producer | 02 Shared AI／Room | exact message、author、Room／Case、intent、creation charter version | ordinary append 不依賴 AI；structured intent／direct address／mode／pending charter 先核對 admission；pre-insert gate 或 insert 後同 transaction preparation 失敗都不留下 durable message／AI work；commit 後 AI 狀態仍與 message 分開 | [Room request schemas](../../src/server/domain/room/room-request-schemas.ts) |
| Charter proposal／decision | Room service | 02 Shared AI | `expectedRoomVersion`、effective／pending version、mode／trigger set | mismatch → `invalid_request`／`stale_version`；不一致時採較嚴格 effective mode；non-comparable increase 等待另一方同版批准 | [Room service](../../src/server/domain/room/room-service.ts) |
| Source manifest／window | compiler／provider／readback | 02 Shared AI＋各 source owner | exact IDs、version、sequence、hash、source-time、purpose、authority | current recheck；失效／unknown／ineligible 不得進 provider | [source-time authority](../../src/server/domain/room/shared-ai-source-time-authority.ts) |
| Intervention status | Room UI／participant；service producer | 02 Shared AI | `not_started`、`pending`、`withheld`、`delivery_unknown`、`published`、`unavailable` | readback 只讀；不以狀態本身派送／重試／改寫 | Shared intervention service／Room projection |
| Source invalidation／hold | Room mounted client／derived consumer | source／Capsule／Frame owner | exact claim／Capsule／Room version、generation、receipt、hold state | receipt 未核對前 hold；`not_observed` 不證明 command 未執行 | shared claim correction routes／Room readback |

### 契約本體（關鍵技術規則）

- Human Only 相容 mode 為 `listen`，不授權 shared model。Mention／Guide 只在 effective charter、participant、trigger、source-time、provider readiness 及 budget gates 同時成立時進入 dispatch。
- Human-first 只適用於沒有 structured AI intent 的 ordinary message：current `room-service.ts` 對帶 `direct_conversation` 或 `selected_message_clarification` 的 request，會先核 shared-model readiness（及相關 source-time gate），並在同一 transaction 內完成後續 preparation／pending intent；pre-insert 或後續 preparation 未就緒都 rollback 整個 request，不能把「human message 先保存」泛化到每一條帶 AI intent 的 Room path。commit 後的 provider／publication failure 才與已保存 message 分開；這是 source inspection，尚未重新執行驗證。
- Direct Mention 的 bounded-exact selector 最多 16 則、16,000 JavaScript UTF-16 code units，保留當前 trigger；按 `messageSequence`／message ID 排序及 trigger 截點。原版 `(created_at, id)` 描述與 source 不一致，未決不在此裁決。
- Human message 的 creation charter version、建立時 usage category、作者 future-use state、retroactive grant version 和 derived use state 須與 message／charter version fence 一同提交。Human Only 建立的 `ordinary_prohibited` 不因後來增權自動變合資格。
- Charter proposal 在 transaction lock 下比較 expected Room／effective／pending version；降權可立即生效，增權或不可比較 trigger 集合須等待非提出者對同一 pending version 決定。拒絕保留原 effective charter；stale proposal 不覆寫更新版本。
- Guide 是獨立 task：selected message 必須是同 Room、participant-written、current 可用且不是 direct AI request；invocation 綁 exact `replyTo` ID／version、charter／Frame。pending continuation 還必須同時核對 persisted operation actor 與 invocation human message author；selected message 的作者可不同，但不因此取得該 operation 的執行權。expected-principal 只作 session mismatch check；另一 participant、headerless legacy caller 或 mounted actor switch 只能得到中立 no-result／拒絕，不呼叫 model、不改寫 pending operation。client 不提供可信 source text；相同 candidate 不重複建立。
- Guide route 回 `204` 或 `null` 不足以證明 published、未派送或 safety hold；mounted UI 保留 unconfirmed，不能把 Direct Mention status 套用到 Guide。
- Shared Direct Mention 的 local fake p1 timeout 是受限的 reconciliation path，不是一般 retry：current service 在 Relationship／Case lock 下把逾時且有本地 claim provenance 的 pending operation 收斂為 `withheld/delivery_unknown`；歷史 `withheld/timeout` 只按 unknown 讀回，不重寫。相同 key 只能回讀原 operation；不同 key 不得重用同一 source／operation，Room projection 不提供 legacy Resume。`interventions/reconcile` 只核對 authenticated actor、exact source message 及 current Room／Case，返回 `pending`、`delivery_unknown` 或 `unavailable`，不呼叫 model、不建立 generation；provider-capable attempt 有自己的 normalization，不能由 fake path 代替。
- Shared Frame 需要非 `listen`、恰好兩位 participant、至少兩個合資格 claim 且來源涵蓋兩人；Capsule／Memory 必須匹配 audience、purpose、scope、duration、exact version。Frame 與普通 Direct Mention 的 source contract 不同。
- 斷線或來源變更後，current Room readback 與 Memory authority 都須重新核驗才可解除相關 AI 顯示 hold。工具草稿仍需明確 reload 時，獨立的只讀 Memory verifier 可使用既有 expected-principal、schema、deadline／expiry 及 snapshot checks；不得因此恢復編輯／command surface。Memory 讀取失敗、身份失效或 authority 再次變更時保持 fail-closed。
- Source correction／withdrawal 綁 exact claim、Capsule、Room expected version 和 idempotency key；成功後另做授權 readback。`not_observed` 只代表該 snapshot 未見 receipt，不表示 command 取消。
- Frame 的每次 read 亦必須重核 Capsule 的 current version、source authority 及 consent；不能因 manifest、claim FK 或歷史 exact version 仍存在而繼續顯示。現行 source inspection 顯示，`context-capsule-service.ts` 的 edit／decision 會寫新 version 或 consent 並使 participant readiness 失效，但未見直接更新 `sharedFrames` 或其 dependency rows；普通 Room 的 `readEligibleCapsules`、`readCurrentSharedFrameUsing` 及 Guide 的 `readExactInterventionFrameCandidates` 都沒有直接 join `contextCapsuleVersionSources`／structured item 的 current version／confirmation，也沒有呼叫 `readContextCapsuleSourceAuthorityUsing`。它們局部核對的是 current Capsule／claim pointer、exact consent／`source_approve`、manifest／content hash 及 withdrawal；這些不等於上游 structured source 仍 current。故普通 Frame 與 Guide 的上游 freshness／fan-out 是 implementation risk，不是已重現事故；在獨立驗證前，read model 應按 unavailable／hold 處理而不當成 current shared evidence。
- 這不等於現行完全沒有局部失效：`shared-source-service.ts` 的 shared claim correction／withdrawal command 會在同一 transaction 以 exact 舊 claim version 找出仍有效的 Frame／intervention dependencies，標記 dependencies、current Frame／intervention 及 facilitator display message 失效，呼叫 pending Agreement invalidation，提升 Room／Case version，並寫入 `room_shared_source.invalidated` event。這只支持該 shared-claim command 的 bounded native fan-out；不支持直接 Capsule edit／withdraw、Shared Memory／Living Memory、provider 副本或所有 consumer 已有相同 fan-out。

### 風險欄位追查

| 欄位／欄位組 ID | 業務含義／可改性規則 owner reference | Request/source → authoritative input | Server handling | Persisted／native 欄位 owner 與位置 | Consumer／visibility／scope／privacy | 相容／轉換限制 |
| --- | --- | --- | --- | --- | --- | --- |
| SHR-01 trigger／replyTo | AI-R02、AI-R04 | participant command＋exact message | validate／derive；不信任 client text | Room／intervention service | current Room participant | 普通 `@Emorapy` 不等於 structured intent |
| SHR-02 charter／Room version | AI-R03、AI-R08 | expected version＋DB current | lock／compare／reject stale；不一致時維持較嚴格 mode | Room service／charter policy | Room participants | old approval 不追認新 proposal |
| SHR-03 source eligibility | AI-R04、AI-R05 | source-time authority＋owner future-use | select／hash／recheck／withhold | source authority／manifest | task-specific audience | visible／provider continuity 不等於 eligible |
| SHR-04 result status | AI-R06 | receipt／publication／readback | map neutral status；不自動 retry | intervention read model | no private content in shared status | `pending`、`unavailable`、`delivery_unknown` 不互換 |
| SHR-05 invalidation hold | CAPS／MEM／SAFE | exact correction／withdrawal receipt | hold／reconcile／release only after generation/readback | Room mounted／source services | shared derived output only; human chat independent | one readback／`not_observed` 不足以 release |
| SHR-06 AI admission／message save order | Room／Shared AI owner | requestKind／replyTo、readiness／source-time | structured path 先 gate，並以同一 transaction 綁定 message 與 pending intent；ordinary path 分開保存 | Room service／message transaction | participant Room scope | pre-insert gate 或 insert 後 preparation failure 均 rollback structured request；commit 後 execution 才另行判定 |
| SHR-07 pending Guide actor binding | Shared Guide／recovery owner | authenticated actor、persisted operation actor、invocation author、selected source | continuation 前重核雙 actor binding；mismatch → neutral no-result／hold | `ai_interventions.actor_user_id`、invocation `room_messages.author_user_id`、Guide service | participant／Room scope；selected source author is separate | expected-principal 不授權；mounted actor switch、headerless legacy、cross-reload／provider recovery 仍需獨立驗證 |

## 4. 有效設定、runtime 與外部依賴

| 設定／依賴 | 宣告來源及 owner | 生效時機／scope | 預期 default／fallback（若有） | Secret retrieval reference | 未知／故障影響 |
| --- | --- | --- | --- | --- | --- |
| `CTX_SHARED_AI_SOURCE_TIME_MODE` | shared runtime config | source selection／dispatch | default disabled；`enforced` 才可進要求的 gate | secure config binding | unavailable／reject |
| `CTX_SHARED_AI_ROLLOUT_MODE` | rollout owner | task／provider admission | profile-specific；不由 charter 單獨批准 | secure config binding | unavailable；不 fallback 擴權 |
| `CTX_SHARED_EXACT_LONG_HISTORY_ENABLED` | shared history owner | long-history path | default false；另需 purpose／scope／source／雙方 exact charter | N/A | route unavailable；不自動取 history |
| Provider readiness／DB authority | runtime／provider owner | before dispatch | task／provider／DB gates all pass | secret reference only | `provider_handoff_disabled`／`model_unavailable` |
| Realtime／read model | Room／frontend owner | after save／result／hold | readback is read-only | N/A | status unknown；不自行派送 |

## 5. Native artifact／欄位組 handoff

| Artifact／欄位組 | 適用 scope／基線 | Handoff 前 current normative owner／位置 | Handoff 後 native owner／repo 相對位置 | 規範結構是否已被新 owner 承接 | 仍保留語義／相容要求的 owner | 確認／handoff receipt reference | Handoff state |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Charter／trigger policy | Shared Room | 02 Shared AI | `src/server/domain/room/room-charter-policy.ts`、`src/server/domain/room/direct-mention-policy.ts`、`src/server/domain/room/guide-trigger-policy.ts` | trigger／charter source 可回查；完整產品交接、route parity、hosted 未確認 | 02 Shared AI | `tests/unit/guide-trigger-policy.test.ts`、`tests/unit/direct-mention-policy.test.ts`（未執行） | 部分／待核對 |
| Source-time authority | exact shared source | 02 Shared AI／source policy | `src/server/domain/room/shared-ai-source-time-authority.ts` | 局部 source 存在；全路徑 freshness 未確認 | 02 Shared AI | 未確認 | 部分／待核對 |
| Intervention／Frame service | dispatch／publication／hold | 02 Shared AI／Capsule | `src/server/domain/room/shared-intervention-service.ts`、`src/server/domain/room/shared-intervention-read-model.ts`、`src/server/domain/room/shared-frame-service.ts`、`src/server/domain/room/shared-frame-read-model.ts` | dispatch／read model／Frame source 可回查；provider／hosted／race 未確認 | 02 modules | `tests/integration/shared-intervention-reconcile.test.ts`、`tests/integration/shared-memory-service.test.ts`、`tests/unit/server/shared-intervention-reconcile-route.test.ts`（未執行） | 部分／待核對 |
| Room readback／realtime | status／published／hold | 03 design | `src/server/domain/room/room-service.ts`、`src/server/domain/room/room-event-service.ts`、`src/server/domain/room/room-event-stream.ts`、`src/server/domain/room/shared-intervention-read-model.ts`；frontend consumers 另按 UI owner 核對 | local read／event／hold representation 可回查；cross reload、permission-change race、hosted 未確認 | 03 design＋05 evidence | 未確認 | 部分／待核對 |

## 6. Quality、transition 與失效處理

- schema、source、charter、safety、relationship／Case、provider readiness 任一 gate 失效時，工作 withheld／cancelled／unavailable；普通 human chat 按其獨立資格處理。
- `delivery_unknown` 不證明未派送；同一 operation 的 retry 必須遵守 task-specific recovery、authority、manifest 和 idempotency，不可換 key 自動重派。
- Source invalidation 後，Shared Facilitator replies、Frame 及依賴工作可進 reconciliation hold；人類對話及安全入口不因共享 hold 自動消失。解除需匹配 receipt、generation、Room version 及 current readback。
- Long history、private-informed support、persisted continuity 均 default-off；flag、registry 或 fake provider 存在不等於 enabled。
- Transition／rollback 需 00 Runbook、04 decision、05 verification／delivery evidence；本文件不將 local fictional evidence 擴成 hosted／real-user claim。

## 7. 先自答、邊界與最低完成

- 哪份來源定業務含義？02 Shared AI／Room／Capsule／Memory／Safety；本文件定 Context、manifest、dispatch、readback。
- Room access 是否等於 AI source authority？否；須按 creation charter、source-time、用途、owner future-use、current version 逐次核對。
- `204`／`not_observed`／`pending` 是否等於成功或未發送？否，均是局部結果或不明狀態，不能替代 receipt／readback。
- 哪些未知會改變安全？Guide null path、Frame upstream freshness、provider exposure、in-flight invalidation、cross reload／mixed-version、hosted readiness；均未在本次驗證。

**邊界：** 本文件擁有 Shared Context／dispatch technical contract；02 擁有產品資格；provider owner 擁有 transport／retention；00 擁有操作方法；05 擁有一次 run 的證據。它不批准 shared AI、共同事實、Agreement、Memory promotion 或 safety decision。

**最低完成條件：** source、charter／version fence、manifest、dispatch／publication／readback、hold／recovery、失敗／未知狀態、native handoff 及未決責任均可回查；未經獨立 evidence 不聲稱 provider、hosted 或跨版本全鏈已安全。

## 2026-11-06 Direct Mention 採納增量

本節依正式啟用任務（原 EMORAPY 紀錄）承接 AI-R10／R11；其餘 draft／Guide 未決不變。執行及部署結果只回該任務。

### Server-owned speaker contract

- `compileDirectMentionConversationCore` 將同 Room 的兩個 server participant IDs 固定排序為 `participant_a`／`participant_b`；輸入 enumeration 改變不改映射。這是 Room 內穩定代號，不代表姓名、權力或優先次序。
- `conversationContext` 的 native owner 為 `model-task-request.ts`：`shared_speakers_v1`、current speaker／exact source ID，以及與選取來源順序一致的 source-speaker map。human 僅能對應兩個 participant；AI 僅能對應 `facilitator`。當前來源必須是最後一個合資格 human trigger，與 evidence／current speaker 一致；缺少、重複、跨來源或角色不符拒絕。
- provider projection 只輸出上述代號，沒有 participant UUID／姓名；訊息內容仍為 untrusted。AI 前文保留 `shared_ai_message_context`，不得在 human evidence 中引用。Shared task version 升為 3、provider config family v5；response sampling/schema 相容策略仍為 v4。歷史 profile digest 不可直接取得 v5 admission。
- bounded-exact 的 source selection profile 仍為 `shared_direct_mention_v2`，16 則／16,000 UTF-16、截點、來源資格與撤回不擴張；沒有為 metadata 另建 DB migration。candidate model-input-vnext 的未啟用 policy 不因本次變更取得 runtime adoption。

### Persistent public admission

- `CTX_SHARED_AI_ROLLOUT_MODE` 可為 disabled、scoped 或 public。scoped 保留原一次性／最多一小時 grant；public 不讀取或自動續發該 grant。
- public 必須明確綁定 exact provider profile digest 與 operator-reviewed qualification evidence digest；缺失／無效設定只關閉 Shared。有效的 content-free base-transport semantic breaker 必須無單次 qualification epoch、同 profile、closed，且 decision digest 等於該 evidence。現有 availability gate 必須 available。
- qualification 是 profile-wide；每次 operation 仍綁定 Room／Case／Relationship 與雙方 membership versions，交給 provider kernel 的 transaction 在 dispatch 前重新核對。既有 source-time、charter、publication fence、write-ahead attempt、semantic revision、unknown recovery、budget reservation 與 exact replay 仍執行。profile／設定變更不自動建立 qualification 或關閉 breaker。
- 同 family 先前的 base breaker 已 open 時，永久重新資格確認由 operator-only `shared-public-qualification-service` 建立 immutable `provider_public_qualifications` 及獨立 closed successor；不得重設舊 breaker、改 family key 或借用限時 epoch。記錄綁 exact predecessor identity／revision／profile、新 profile 與 reviewed evidence；同一前任 revision 只能有一個 successor，同 decision 不得重複登記。successor 日後 open 可再成為前任，所有舊 row／receipt 保留。
- Public successor 的 link 與 qualification immutable；DB 同時核對 namespace、前任 open state／revision、credential／project／endpoint／model mapping／family、新 profile／evidence，強制 base-transport、無 scoped epoch／continuity binding。registration 全部成功才 commit，失敗不留下部分資格紀錄。既有 breaker closed→open、禁止reset／delete的規則不變。
- Public selection 在查詢內綁 exact profile＋evidence，遇多義候選拒絕；有 public qualification link 時另驗其原生綁定與 closed revision 1，不任意挑同 profile 的舊紀錄。scoped legacy lookup排除public successor；一小時／單次 qualification epoch 的 scope、期限與使用次數約束不變。啟用、停用與 schema recovery 的單次操作結果由05交付紀錄承接。
- 生產 operational budget 由已批准的 runtime profile 承接；評測 US$2／36 次獨立計量，不是 public daily cap。沒有新增無限費用或取消 rate limits 的決定。初始 qualification、部署、operator control mutation、readback 及 rollback 由交付任務固定 exact source／target／evidence。
