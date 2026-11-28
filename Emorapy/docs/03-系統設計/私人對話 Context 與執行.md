# 技術設計與契約｜私人對話 Context 與執行

> 文件身份：草案；本設計擁有私人 thread、exact source selection、AI run、future-use、continuity、retry 和 publication 的技術邊界。產品規則由[私人對話與 AI 協助](../02-業務規格/業務模組/私人對話與%20AI%20協助.md)擁有；current-turn withheld具名修復的2026-11-07 Production驗證回05專項（原 EMORAPY 紀錄），不代表本設計其他history／lifecycle／continuity範圍均已完成。

## 0. 文件身份與責任

| 欄位 | 填寫 |
| --- | --- |
| 項目 | EMORAPY |
| 文件身份 | 草案；未有確認採納事件 |
| 設計類型／scope／適用基線 | Private conversation、Context、AI execution、lifecycle、future-use、continuity；current-turn修復交付回05，其他flags／profile／hosted範圍分開核實 |
| 內容主源 | 本文件；擁有 private message／run 分界、source selector、fence、result／retry／continuity 技術邊界 |
| 相關業務／產品語義 owner | 02 私人對話、私人 Context、Case、Outcome、Safety modules |
| 維護者／Decision authority | 03 private runtime owner；產品資格回 02；正式 native handoff 待確認 |
| 來源、AC／需求 reference | PRI-R01–R07、PRI-AC-01–09、PREF／CASE 相關規則；結果回 05 |
| 唯一確認事件 reference 與適用 scope／revision | 尚未完成唯一採納事件；flags／profile／hosted values 未由本文件確認 |
| 未決／阻塞 | legacy memory／projection、in-flight withdrawal、mixed worker、persisted continuity 及 Shared-to-Private future design 尚未完成跨層交接；本設計只固定 source fence、fail-closed、task boundary 及 claim ceiling。 |

## 1. 設計目標、邊界與選用章節

- 要支援的產品能力／契約：將 thread／message 保存、pending execution、provider attempt、result publication、future-use 與 lifecycle controls 分開。
- 技術設計目標與限制：server 以 owner、thread、version、segment／epoch、future-use 和 exact source 重核；`delivery_unknown` 不以換 key 自動重派。
- 明確不涵蓋：私人業務語義、Case／Outcome／Context owner 資格、provider retention、完整資料刪除、hosted／release readiness。
- 外部依賴與 failure boundary：private conversation service、exact-source authority、lifecycle flag／runtime、memory／Context compiler、model task／provider、readback／UI。
- 適用小節：架構、API／data、runtime／config、共用錯誤／一致性、future continuity handoff。

## 2. 系統、component 與資料／trust flow

| Component／external system | 技術責任 owner | 收到的資料／事件 | 輸出／副作用 | Trust boundary／principal context | 持久化／觀測責任 |
| --- | --- | --- | --- | --- | --- |
| Thread／message service | private domain | authenticated owner、thread、human content、client message ID | committed human message、thread state | owner／active thread；client content untrusted until server validation | message／thread／version |
| Run intent／execution service | private AI runtime | message／trigger、task、source authority、budget | `pending_execution`、attempt、result／error | run 不等於 provider received | run／attempt／receipt |
| Exact source selector | private context owner | current source、thread、segment／epoch、memory／Context policy | bounded manifest、source fence | owner／future-use／current segment | source IDs／hash／dependency |
| Model provider／adapter | provider owner | task、approved private context、budget | provider attempt、usage、output／unknown | server credential；provider 非產品 authority | provider／exposure／usage |
| Private readback／UI | frontend／private domain | saved messages、run status、result | neutral status、visible reply、retry affordance | authenticated owner only | readback；不派送 |

主要資料／控制流：`human append → thread／run intent → (explicit run command) exact source compile → budget／provider attempt → output schema／authority／safety → publish or withheld → owner readback`。message append route 只提交 human message 及可恢復的 pending intent，不直接派送 provider；run route 才開始該次 execution。Current mounted Private UI 在 message command 收到已確認 receipt 後自動發出該個 run command，但 server 仍把兩個 command、receipt、failure／unknown 分開處理；run 失敗不回滾已提交 human message，結果不明也不自動換 key 重派。New Conversation、Archive／Reopen、Reset 和 message future-use withdrawal 是獨立 lifecycle operations，不由普通 message send 隱式完成。

## 3. 契約表示（只展開適用範圍）

| 契約種類 | Consumer／producer | 語義 owner／reference | 表示範圍及版本 | 驗證／錯誤／相容性 | 目前契約本體／交接 reference |
| --- | --- | --- | --- | --- | --- |
| Message append／run intent | private route；owner producer | 02 Private Conversation | owner、thread、content、client ID、trigger、pending state | append transaction 只保存 message＋`pending_execution` intent；另一次 run command 才 compile／dispatch；transaction／replay／conflict；intent 不證明 provider received | `private-conversation-service.ts`／`messages/route.ts`／`runs/route.ts` |
| Exact source manifest | model task／publisher；selector producer | 02 Private／Context owner | human source IDs／version、segment／epoch、future-use、memory／Context policy、hash | current authority／fence 不符 → reject／withheld | `private-conversation-exact-source-authority.ts` |
| Private output | owner readback；adapter producer | 02 Private Conversation＋output policy | `userVisibleText`、task schema、exact current anchor、source IDs、uncertainty／action；私人對話文字上限 1,500 | schema／source／policy／safety gate；invalid anchor → `private_source_anchor_invalid` | output policy／private task output schema |
| Retry／recovery | private service；owner command | 03 recovery＋02 task | operation／attempt／trigger／continuity epoch、status | only task-specific terminal failure; unknown／reserved barrier | service／recovery contract |
| Future-use／lifecycle | private service；owner command | DATA／PRI／PREF modules | source／version／effect／dependency closure、flag／epoch | owner／version／state check; no implicit deletion | [withdrawal service](../../src/server/domain/private/private-message-future-use-withdrawal-service.ts) |

### 契約本體（關鍵技術規則）

- Thread、message、run intent、provider attempt、published reply 和 owner 首次看到輸出是不同事件；任何一項存在不能推定其餘成功。
- 普通 `AI-PRI-CONVERSE-001` exact selector 只選同 owner／thread、active segment／continuity epoch、已提交、future-use 合資格且不晚於 current source 的 human messages；最多 24 則、24,000 JavaScript UTF-16 code units。current source 本身超限即拒絕；若整個候選窗超出上限，只移除較舊候選，不截斷或替換 current source。
- Owner-approved memory 最多 8 項、8,000 code units；transcript＋memory 最多 32,000 code units。Personal Context／delivery policy 是獨立 source class，不與 transcript 混作同一 authority。
- 已顯示的私人 AI 訊息在相容政策完成前不自動再入模型 source；private memory 只能作 owner 批准的 continuity，不提升為事實、診斷、指令或 shared evidence。
- Source fence 綁 message identity、version、sequence、segment／epoch、content hash 及 future-use；provider 前後重核，不符時不得把舊結果當有效回覆。
- Private output 的共用 schema 對 `proposedActions` 容許最多 8 項；但標示為 Active registry 的 `AI Task and Schema Registry v1.16`（2026-10-26）對 `AI-PRI-CONVERSE-001` 定義為零或一項 optional next-step action，且只能使用 task allowlist。當前 private task request 只 allow `continue_without_ai`，但 `output-policy` 只逐項檢查 allowlist，沒有 cardinality 或 duplicate rejection；這是當前 implementation gap，不能由共用 schema 上限掩蓋。Conversation service 寫入 private message 的是 `userVisibleText`，現有 readback path 未把 action 當成可執行 UI contract；本次未執行多項／重複 action 的 test 或 model evaluation。若要宣稱 task-level contract 已強制落實，須補 cardinality／duplicate rejection 與 UI readback evidence。
- lifecycle flag `CTX_PRIVATE_LIFECYCLE_V1_ENABLED` parser 只接受精確 `false`／`true`；缺值才 default false，其他值報設定錯誤。flag／route 存在不等於環境已啟用或 release 已批准。
- `Current Conversation Only`、legacy memory、`projection_candidate`、`shadow` 和普通 bounded exact 是不同路徑；candidate compiler 失敗可 fail closed 為 `model_unavailable`，不自動切換至較寬來源。現行 runtime 未提供 mode 時採 `legacy_only`；`projection_candidate` 先停用 legacy private-memory selection，再以 current personal projection 編譯 task input；`shadow` 在 legacy execution 完成後比較 projection，shadow observer 的錯誤不能改變 legacy execution。這些是 source 分支，不是 hosted 實值或產品啟用決定。
- `projection_candidate` 的 publication transaction 先以 savepoint 取得 owner `FOR SHARE NOWAIT`，再由 `lockPrivatePersonalProjectionSourcesUsing` 鎖定該次 projection 的來源，重核 projection authority 及 run selection match；鎖不可取得或檢查不可完成時不得發布。這與普通 legacy memory lane 的 `private_memory_items FOR SHARE` 分開，不能再以「只比對 hash、未有 candidate source locks」描述目前 source。存在這些防線不等於所有依賴種類、mixed-version 及競態皆已驗證；實際範圍回 Chat AI 架構研究（原 EMORAPY 紀錄）及其引用的隔離驗證紀錄。
- Retry 需確認 thread active、原 human source 仍最新且 future-use 合資格、同 continuity epoch／trigger 尚無可見回覆，並通過 unknown claim barrier；`delivery_unknown`、provider error、timeout、reserved barrier 不能以新 key 繞過。
- 撤回後的 dependency closure 需逐項處理；相符 replay 重新核對 current target 及依賴，若仍有合資格 output 返回 conflict。counts 是當時查得的直接依賴，不是完整 immutable graph。
- `mayUseNow` 與 `continuityPropagation` 分離。source 一旦失去 future-use，攜帶它的 AI 後代／provider continuity head 亦須排除或失效；仍可顯示不代表可再供模型使用或已物理刪除。
- Future-use withdrawal 的邊界：source 進入 `withdrawn` 後，不得再被新 model run 選用；在撤回前已 committed 的 private AI output 不由 withdrawal 自動刪除，仍是 owner-scoped record。現有 withdrawal-ordering integration source assertion 顯示 completion-first 時 owner readback 仍可讀到該 output；這是 source evidence，尚未重新執行。output 已留存、readback 可見、owner 已經看過，以及撤回後首次呈現是四個不同事件。

### 3A. Lifecycle transition 與 acknowledgment contract

2026-11-06 Personal withheld 修復（原 EMORAPY 紀錄）採納 `private_current_turn_v1` 的 additive provider metadata。`executeModelTask` 以既有 server-side `privateConversationCurrentSource` 核對 selected manifest 的 `owner_private`、唯一 content 與 version，再產生 `privateTurnContext.currentSourceId/sourceVersion`；不靠 source 排序、不接受 client 自報。若已有 metadata 與可信 anchor 不符，派送前拒絕。legacy／shadow／Personal support request 均在同一執行邊界套用，輸出與 safety gate 不放寬。

Private p1／p2 prompt 及 provider output schema 描述明確要求普通回覆引用 current source，包括 acknowledgment、問題及 draft；引用代表 current-turn binding，不替虛構建議創造事實權威。缺引用仍 withheld，memory／未知來源／撤回仍拒絕，沒有自動補引用、付費重試或回放舊 withheld。此為 request 的版本化 additive 欄位，保留 task `3.0.0`／output schema `1` 與歷史收據；新 wire 由當次實際序列化及 budget binding 處理。部署與實際發布狀態留日期化任務，不由本設計宣稱完成。

| Command | transaction 內的 authority 變更 | current projection 應可觀察的結果 | 不可推定的效果 |
| --- | --- | --- | --- |
| `new_conversation` | archive 舊 thread；建立新 thread | 新 thread `version=1`、`continuityEpoch=1`、ordinary mode；舊 thread 保留 readback | 不代表舊 thread 的 opaque continuity 被匯入 |
| `archive` | status → `archived`；thread version／eligibility epoch +1 | receipt target 與 archived projection 同一 thread、resulting version 相符 | 不代表 transcript、memory 或 provider copy 已刪除 |
| `reopen` | status → `active`；建立新 segment；thread／continuity／eligibility epoch +1；保留 context mode | current segment ID 改變、同一 thread active、receipt 與 version／epoch 相符 | 不把舊 segment 重新列為 current eligible source；不取代另一個 active 同 purpose thread |
| `reset_continuity` | active thread 建立新 segment；thread／continuity／eligibility epoch +1；保留 mode | current segment ID 改變、transcript 仍可 readback、receipt 綁定新 version | 不退出 `current_segment_only`，不撤回 confirmed memory 或宣稱 provider erasure |
| `enter_current_segment_only` | 建立新 segment；thread／continuity／eligibility／mode version +1；mode → `current_segment_only` | current mode、segment、epoch、receipt 全部前進且互相一致 | 不只是單次 reply switch；不自動啟用較寬 continuity |

Lifecycle service 與 UI 都把 receipt 和 current projection 分開處理。UI 只接受 command／target／resulting version、status、segment、epoch、mode 完全相符的 response；timeout、abort、非預期 status、malformed body 或 post-commit response loss 進入 mounted `unknown` hold，保留 draft、停止相關寫入與自動 retry。這是當前 local source／E2E contract，不是已完成 hosted 或 cross-reload recovery 保證；受控 `403` 的 state unchanged／可取消錯誤另行處理。

**Lifecycle replay 的 command-specific 順序：** `private-conversation-lifecycle-transition-service.ts` 及 `private-conversation-lifecycle-service.ts` 的 `archive`／`reopen`／`reset`／`new_conversation` replay 先按 namespace、owner、command、idempotency key 找 receipt、比較 fingerprint，匹配後直接以 receipt target 組回結果，沒有在該 replay helper 內先重核 current thread status／authority；外層 service 之後再讀 owner-scoped thread projection。`enter_current_segment_only` 的 replay 則在 fingerprint 後再按 receipt target 讀 current authority，若 mode 已不是 `current_segment_only` 會返回 conflict。這些 command 不能被文件合併成一個 universal replay contract；UI 的 strict projection acknowledgment 可把較新或不相符狀態置為 `unknown`，但不等於 server replay 本身已完成 current-authority-before-fingerprint。現有 source／tests 沒有完整覆蓋同 actor 不同 thread、原 thread 失權、archived／reopened、different target／namespace 及 receipt 後狀態改變的 response／side-effect matrix，故維持 `PARTIAL`，不把它寫成已證實越權或事故。

### 3B. Personal Context 編譯與 provider projection

| 階段 | 技術邊界 | 不可推定的效果 |
| --- | --- | --- |
| 讀取／編譯 | server 只取同一 `fixtureNamespace`、authenticated owner、`currentStatus=active` 的 current version，按五個固定 C1 kind 排序；kind、value、purpose、delivery-policy version 及 SHA-256 content hash 不合規即 fail closed | 缺少某一 kind 不代表模型可推斷該偏好；不把 withdrawn／舊 version 或其他 owner 帶入 |
| provider projection | `deliveryPolicy` 是固定 shape：`policyVersion` 加五個 presentation 欄位；Personal Context item ID、item version、owner ID／label、status、purpose、dependency metadata 不進 C1 policy projection | policy 只改 private response presentation，不改 source、結論、authority、safety、shared scope 或可執行權限 |
| internal dependency ledger | 每個實際使用的 item 另存 `runId`、owner、item ID／version、ordinal、purpose、policy version、content hash；ordinal 由 schema 限於 `0..4`，與五類 taxonomy 對齊 | ledger 是 server-side reauthorization evidence，不是 provider 可讀的產品內容，也不是完整刪除／provider retention 證明 |
| Personal Context replay | current `personal-context-service` 以 namespace／actor／command／idempotency key 找 replay receipt，先比較 request fingerprint；fingerprint 相符後才以 owner／item scope 讀 current item | 同 actor 的 receipt lookup 不自動等於逐 item current authority 已先核實；原版共用 state-write 次序與 current service 的先後仍是未決 implementation／policy boundary，不把此差異寫成已發生越權 |
| withdrawal／correction／reactivate race | withdraw 令 current item 不再 eligible；correct／reactivate 產生新 version。provider 後若重新編譯的 exact dependency sequence／version／hash 不同，run withheld，不發布舊 projection | 不把已提交或已顯示的歷史回覆改稱從未使用；不以新 key 自動繞過 authority fence |
| fallback／scope reduction | 普通 path 初次 compile 失敗使用 neutral constant policy、無 dependency，不擴大來源或自動重派；`current_segment_only` 永遠排除 Personal Context；memory lane 失敗不吞掉仍有效的 Personal Context | neutral fallback 不等於偏好不存在，也不等於 hosted/provider 已驗證；這些是目前 local source／integration test 邊界 |

現行 `personal-context` compiler、`private-conversation-service` 及 integration tests 證明上述 local shape、fallback、New Conversation 後獨立使用和撤回後 reauthorization 的局部行為；本次未重跑測試，未證明 provider 真實傳輸、hosted runtime、跨 worker 或 cross-reload recovery。

### 風險欄位追查

| 欄位／欄位組 ID | 業務含義／可改性規則 owner reference | Request/source → authoritative input | Server handling | Persisted／native 欄位 owner 與位置 | Consumer／visibility／scope／privacy | 相容／轉換限制 |
| --- | --- | --- | --- | --- | --- | --- |
| PRI-01 current anchor | PRI-R02；02 Private | current submitted human message | exact validate／reject | private conversation service／source authority | owner private only | invalid anchor 不以舊 source fallback |
| PRI-02 future-use／epoch | PRI-R03、DATA-R03 | owner command＋source state | derive／recheck／withhold | message／lifecycle service | owner／task-specific | withdrawal 不等於 deletion |
| PRI-03 memory／Context | PREF／MEM owner | approved proposal／policy／lineage | select bounded／fail closed | memory／personal context compiler | owner private；不進 shared | current source 仍必要 |
| PRI-04 retry／delivery | PRI-R06、R07 | run status＋receipt | replay／reject／hold | run／attempt／provider receipt | neutral error；不洩漏 secrets | timeout 不等於未派送 |
| PRI-05 continuity propagation | future design | `mayUseNow`＋propagation cap | most restrictive bound；exclude invalid descendants | native persisted head 未完成 | owner／future task only | default-off；非目前普通 path |
| PRI-06 proposed action cardinality | PRI-R07；02 Private Conversation | task output schema、request allowlist、產品 action policy | Active registry v1.16 對 `AI-PRI-CONVERSE-001` 要求零／一項；current common schema 仍最多 8 項，policy 只核 allowlist，未拒絕 duplicate／多項 | `private-task-outputs.ts`、`output-policy.ts`、conversation readback | owner-private；未把 action 當成可執行權限 | 規格已按 task registry 分類；implementation cardinality gap／UI effect 仍未測試，不能以 common schema 上限取代 task contract |

## 4. 有效設定、runtime 與外部依賴

| 設定／依賴 | 宣告來源及 owner | 生效時機／scope | 預期 default／fallback（若有） | Secret retrieval reference | 未知／故障影響 |
| --- | --- | --- | --- | --- | --- |
| `CTX_PRIVATE_LIFECYCLE_V1_ENABLED` | private lifecycle config | runtime service creation | missing → false；非 true／false → config error | secure config binding | controls unavailable／startup error |
| `EMORAPY_PRIVATE_LIVING_MEMORY_CONSUMER_MODE` | private context owner | source compilation | `legacy_only` baseline；profile-specific candidate／shadow | N/A | candidate unavailable；不擴來源 |
| Provider／budget profile | runtime／provider owner | before model call | task profile；unknown／budget fail closed | secure provider binding | unavailable／withheld；不自動 fallback |
| Continuity／restore | 03 recovery owner | future enabled path | default-off；restore artifact 先隔離 | secure operations binding | no reauthorization；unknown／hold |

## 5. Native artifact／欄位組 handoff

| Artifact／欄位組 | 適用 scope／基線 | Handoff 前 current normative owner／位置 | Handoff 後 native owner／repo 相對位置 | 規範結構是否已被新 owner 承接 | 仍保留語義／相容要求的 owner | 確認／handoff receipt reference | Handoff state |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Exact source authority | private conversation | 本文件／02 Private | `src/server/domain/private/private-conversation-exact-source-authority.ts` | local source 存在；全 withdrawal／publish race 未確認 | 本文件＋02 | 未確認 | 部分／待核對 |
| Personal Context compiler／dependency fence | C1 presentation preference → private delivery policy | 本文件／02 Personal Context | `src/server/domain/personal-context/private-personal-context-compiler.ts`、`src/server/domain/personal-context/personal-context-policy.ts`、`src/server/domain/private/private-conversation-service.ts` | fixed-shape policy、owner／version／hash dependency、neutral fallback 及 local reauthorization source 存在；provider／hosted／跨 worker 未確認 | 本文件＋02 Personal Context＋05 evidence | 未建立 | 部分／待核對 |
| Personal projection compiler／candidate | private personal support mode | 本文件／02 Private／Living Memory | `src/server/domain/private/private-personal-projection-compiler.ts`、`private-personal-projection-candidate.ts`、`private-personal-projection-run-selection.ts`、`private-conversation-service.ts` | `projection_candidate` 有 current authority／dependency／budget／provider-exposure guards；default `legacy_only`，全撤權／發布競態及 hosted 行為未確認 | 本文件＋02 Private／Living Memory | 未確認 | 部分／待核對 |
| Personal projection shadow observer | shadow-only comparison | 本文件／02 Private | `private-personal-projection-shadow.ts`、`private-conversation-runtime.ts`、`private-conversation-service.ts` | shadow event 有 digest、comparison／reason classes 並 provider-inert；observer failure 不改 legacy execution；不等於 candidate 已採用或已驗證安全 | 本文件＋02 Private／05 evidence | 未確認 | 部分／待核對 |
| Conversation service／runtime | message／run／lifecycle | 本文件／02 Private | `src/server/domain/private/private-conversation-service.ts`、`src/server/domain/private/private-conversation-runtime.ts`、`src/app/private/page.tsx`、`src/features/private-conversation/private-chat.tsx` | local source 存在；hosted／mixed worker 未確認 | 本文件＋02 | 未確認 | 待核對 |
| Lifecycle transition／acknowledgment | archive／reopen／reset／current-only 的 authority rotation 與 UI confirmation | 本文件／02 Private | `src/server/domain/private/private-conversation-lifecycle-transition-service.ts`、`src/server/domain/private/private-context-mode-transition-service.ts`、`src/features/private-conversation/private-chat.tsx` | local transition 與 acknowledgement guard 存在；mounted／hosted／cross-reload 行為未完整驗證 | 本文件＋02 | 未確認 | 部分／待核對 |
| Lifecycle replay authority order | receipt replay、current thread／mode authority、不同 command family 的順序 | 本文件／02 Private | `private-conversation-lifecycle-service.ts`、`private-conversation-lifecycle-transition-service.ts`、`private-context-mode-transition-service.ts` | command-specific：lifecycle replay 先 fingerprint 後 receipt target；current-only 另讀 current mode；不同 target／失權／狀態改變矩陣未驗證 | 本文件＋02＋05 | 未建立 | 部分／待核對 |
| Lifecycle flag／withdrawal | lifecycle controls | 本文件／02 Private／DATA | `src/server/config/private-lifecycle-environment.ts`、`src/server/domain/private/private-conversation-lifecycle-service.ts`、`src/server/domain/private/private-message-future-use-withdrawal-service.ts`、`src/app/api/private/messages/[messageId]/future-use-withdrawals/route.ts` | flag、lifecycle、withdrawal route／service source 存在；所有 consumer、撤回／發布競態及 cross-reload 未確認 | 02 DATA／PRI | 未確認 | 部分／待核對 |
| Private output schema／policy | model result validation | 本文件／02 Private | `src/server/ai/contracts/output/private-task-outputs.ts`、`src/server/ai/pipeline/output-policy.ts`、`src/server/domain/private/private-conversation-service.ts` | schema／allowlist 有 local source；task registry 的 zero／one cardinality 尚未由 native policy enforce；product display 未確認 | 本文件＋02 | 未確認 | 部分／待核對 |
| Persisted continuity head | future design | 本文件 | 未建立／未啟用 | 否 | 本文件＋04 decision | 未建立 | 未交接 |

## 6. Quality、transition 與失效處理

- Private human message 保存權與 AI run 分離；AI failure 不刪除 human message；provider completed 不等於 private reply published。
- `private_source_anchor_invalid`、`delivery_unknown`、`model_budget_exhausted`、`provider_error`、`timeout`、`model_invocation_already_reserved` 及 safety signal 不能互換；各自回有界 status／withheld／recovery。
- In-flight withdrawal、memory／Context dependency 失效及首次呈現 race 必須 fail closed 或保留 hold；不能事後移除 source 來假裝未使用。已 committed output 的 owner readback retention 與撤回後首次呈現政策仍分開；後者尚未由現有 evidence 決定。
- Persisted continuity、provider artifact、queue、cache、worker payload、restore snapshot 如日後啟用，須受 lifecycle epoch、隔離及 ledger 約束；目前不是已實作能力。
- Transition／rollback、provider activation、mixed-version drain 和 hosted／real-user evidence 回 00 Runbook、04 decision、05 records；本文件不記錄一次測試結果。

## 7. 先自答、邊界與最低完成

- 哪份來源定業務含義？02 Private Conversation／Context／Case／Outcome／Safety；本文件定 source／run／runtime。
- Current source、memory、provider result 是否可互相替代？否；各有 owner、用途、version、future-use 和 visibility。
- lifecycle flag 是否代表已啟用？否；parser／source default、local profile、hosted runtime 和 release evidence 必須分開。
- 哪些未知最影響安全？in-flight exposure、withdrawal dependency closure、candidate publication race、mixed worker、restore reauthorization、provider retention；均未由本次 source inspection 解決。

**邊界：** 本文件擁有 Private Context／execution technical contract；02 擁有產品資格與人類結果；provider owner 擁有 transport／retention；00 擁有操作方法；05 擁有 run／verification／delivery evidence。它不批准 AI 代替 owner、診斷、安全或 shared decision。

**最低完成條件：** message／run 分界、exact source、version／epoch／future-use、schema／provider、retry／unknown、lifecycle／continuity、native handoff 及未決責任均可回查；未有獨立 evidence 不聲稱普通 path、persisted continuity、provider 或 hosted 已完成。
