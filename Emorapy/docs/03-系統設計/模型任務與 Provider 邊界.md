# 技術設計與契約｜模型任務與 Provider 邊界

> 文件身份：草案；本設計擁有 task、schema、provider、budget、failure 和 publication 的技術邊界，不把 fake provider、source inspection 或 schema pass 當成產品啟用證據。

## 0. 文件身份與責任

| 欄位 | 填寫 |
| --- | --- |
| 項目 | EMORAPY |
| 文件身份 | 草案；未有確認採納事件 |
| 設計類型／scope／適用基線 | AI task registry、模型／provider、輸出驗證、budget、retry、publication；provider／profile／hosted 結果仍未確認 |
| 內容主源 | 本文件；擁有 task／provider 技術邊界、輸入輸出 gate、exposure、failure 和 fallback 限制 |
| 相關業務／產品語義 owner | [共享 AI 授權與介入](../02-業務規格/業務模組/共享%20AI%20授權與介入.md)、[私人對話與 AI 協助](../02-業務規格/業務模組/私人對話與%20AI%20協助.md)、[私人內容分享與共同證據](../02-業務規格/業務模組/私人內容分享與共同證據.md)、[私人 Outcome 與同意後學習](../02-業務規格/業務模組/私人%20Outcome%20與同意後學習.md)、[共享關係記憶](../02-業務規格/業務模組/共享關係記憶.md)；本文件不創造 consent、共同事實、Agreement、Memory 或 safety decision |
| 維護者／Decision authority | 03 technical owner 維護表示；provider／release authority 待確認 |
| 來源、AC／需求 reference | 各 AI-R、AI-P、F、AC；一次執行與 provider 結果回 05 |
| 唯一確認事件 reference 與適用 scope／revision | 尚未完成 task-by-task native handoff；profile／hosted 實值不由本文件推定 |
| 未決／阻塞 | hosted credential／retention、全 task 的 mixed-version／recovery、provider activation、部分 schema 差異尚未完成逐 task handoff；registry／fake adapter 不等於 provider readiness。 |

## 1. 設計目標、邊界與選用章節

- 要支援的產品能力／契約：server 依具體 task 編譯當前獲准來源與 manifest，經 schema／policy／authority／safety gate 後才可發布。
- 技術設計目標與限制：Browser 不直接呼叫 provider、不選 model／source；adapter 不自行授予 consent、讀 repository 或代替人類決定。
- 明確不涵蓋：業務資格、private／shared source semantic、產品 UI 文案、provider contract／法律 retention、hosted readiness、一次 run 的 pass／fail。
- 外部依賴與 failure boundary：task registry、output schema、OpenAI／fake adapter、budget、queue、provider response、observability、source-time／authority。
- 適用小節：架構、API／task、runtime／config、共用錯誤／一致性、native handoff；data／privacy 只交接其相關部分。

## 2. 系統、component 與資料／trust flow

| Component／external system | 技術責任 owner | 收到的資料／事件 | 輸出／副作用 | Trust boundary／principal context | 持久化／觀測責任 |
| --- | --- | --- | --- | --- | --- |
| Browser／client | frontend owner | user intent、operation reference | request、status readback | 不可信；不提供 authoritative source content／consent | UI status，不保存 server secret |
| Task registry／execution profile | AI platform owner | task ID、purpose、allowed source／action | prompt、schema、limits、failure policy | task scope 是 allowlist，不是 generic chat | registry／config source |
| Context／manifest compiler | 02 source owner＋03 pipeline | exact source、version、authority、charter／Case／purpose | immutable manifest、hash、source IDs | server recompute；client 內容不可信 | manifest／receipt scope |
| Model adapter | provider owner | task request、approved context、budget | provider attempt、raw transport result | server-held credential；provider 非 product authority | attempt／usage／exposure receipt |
| Provider Files lifecycle control | provider／runtime owner | exact provider-file attempt、lifecycle profile、artifact metadata、content／inventory observation | resource registration、content evidence、deletion confirmed／unknown、inventory receipt | 只接受同一 fixture namespace、operation graph、profile digest 的 bound attempt；不擴成 account-wide deletion 或 provider cleanup | provider exposure、`provider_file_resources`、lifecycle events、inventory receipts；內容只保留 digest／counts |
| Output policy／publisher | 03 pipeline＋02 domain owner | parsed output、manifest、current authority | published、withheld、unavailable、error | schema pass 不代表 semantic／consent pass | result／readback／audit |
| Fake／test provider | test owner | controlled test request | deterministic fixture result | 不代表 real provider／hosted readiness | test evidence only |

主要資料／控制流：`business trigger → task admission → context/manifest → budget reservation → provider attempt → transport parse → schema/policy/authority/safety recheck → publish or withheld → readback/receipt`。每一段都有獨立狀態；provider completed 不等於產品 published，timeout／abort 不等於 provider 未處理。

## 3. 契約表示（只展開適用範圍）

| 契約種類 | Consumer／producer | 語義 owner／reference | 表示範圍及版本 | 驗證／錯誤／相容性 | 目前契約本體／交接 reference |
| --- | --- | --- | --- | --- | --- |
| Task registry／profile | pipeline；registry producer | 本文件＋各業務模組 | task ID、purpose、source／action allowlist、prompt、schema、model、token、timeout、retry | 未登記 task／profile 不可 dispatch；registry 存在不等於 enabled | [task registry](../../src/server/ai/contracts/task-registry.ts) |
| Context／manifest | adapter／publisher；compiler producer | source owner＋本文件 | exact source IDs／version／hash、audience、purpose、authority、expiry | current authority／manifest 不符即 reject／withheld | 各 private／shared design；native handoff 部分 |
| Product output | domain service／UI；adapter producer | 02 product owner＋output policy | task-specific strict schema、schema version、allowed effect、source IDs、uncertainty | parse → schema → policy → authority／safety；未知欄位不自動修補 | [output policy](../../src/server/ai/pipeline/output-policy.ts) |
| Provider transport／usage | budget／audit；adapter producer | provider boundary | provider request ID、model、usage、transport status、attempt | credential／model／endpoint／usage 不符即 failure；`store:false` 不代表 zero retention | [OpenAI adapter](../../src/server/ai/openai/openai-model-adapter.ts) |
| Provider Files lifecycle evidence | provider／runtime；files lifecycle producer | provider file resource、exact operation attempt、profile digest | `content_ingested`、`deletion_confirmed`／`deletion_unknown`、`reconciled_absent`／`rejected_inventory_drift` | attempt 未綁定 exact profile、provider／validation 未達要求或 pagination 不完整時拒絕／保留 unknown；不代表 live provider 或所有副本已清理 | [lifecycle profile](../../src/server/ai/provider-control/provider-files-lifecycle-profile.ts)、[lifecycle service](../../src/server/runtime/provider-file-lifecycle-service.ts) |
| Budget／retry／exposure | runtime／recovery；pipeline producer | 03 共用 owner 待正式交接 | reservation、attempt、dispatch truth、retry window、idempotency | retryable 不自動授權新 call；delivery_unknown 需 task-specific recovery | [budgeted adapter](../../src/server/runtime-budget/budgeted-model-adapter.ts) |

### 契約本體（已交接與未交接分開）

- Task ID 是定位目的的 key，不是 capability、provider 或 release 啟用清單。當前 registry 包括：
  - 私人（Private）：`AI-PRI-CONVERSE-001`、`AI-PRI-REFLECT-001`、`AI-PRI-CAPSULE-001`、`AI-PRI-LEARNING-001`。
  - Shared：`AI-SHR-CONVERSE-001`、`AI-SHR-INTERVENE-001`、`AI-SHR-FRAME-001`、`AI-SHR-AGREEMENT-001`、`AI-SHR-ACTIVITY-001`（部分路徑不選用）。
  - Memory：`AI-PRI-MEMORY-001`、`AI-SHR-MEMORY-001`（登記不等於啟用或 promotion authority）。
- **Registry 與 provider-operation graph 不是同一個 scope：** 私人／共享 Memory 目前分別由 [私人 Learning service](../../src/server/domain/living-memory/living-memory-learning-service.ts)／[共享 Learning service](../../src/server/domain/living-memory/living-memory-shared-learning-service.ts) 經 `executeModelTask` 保存到自己的 run tables；[`provider_operation_graphs` schema](../../src/server/data/schema/provider-operation.ts) 的 task check 目前沒有 `AI-SHR-MEMORY-001`，而 [model-execution schema](../../src/server/data/schema/model-execution.ts) 另有該 task。這是 current implementation boundary，不把 graph 的 budget／recovery／exposure controls 自動宣稱涵蓋所有 registry task；是否為最終架構仍未裁定，需由 AI／Memory／provider owner 定義 run、receipt、exposure、recovery 及 lifecycle contract。
- Private／Shared Conversation 的基線產品輸出是 strict object；各自的 `userVisibleText` 上限為 1–1,500 Unicode code points（不是 UTF-16 code units，也不是 grapheme clusters），由 `private-task-outputs.ts`／`shared-task-outputs.ts` 的 Zod schema 表示。現有 unit evidence 接受 1,500 個 supplementary emoji（可佔 3,000 UTF-16 units），並拒絕第 1,501 個 code point；provider JSON Schema 的 `maxLength: 1500`、UI／資料庫及 provider 實際 enforcement 仍未獨立確認。輸入上下文的 24,000／16,000 等 budget 仍按 UTF-16 code units 計算。Private Conversation 的 task-level action 上限已按 registry 分類為零或一項，但 current common schema／policy 尚未 enforce cardinality／duplicate，未執行相關 UI readback。
- 新生成的普通 Private／Shared Conversation 若 `userVisibleText` 只有 ECMAScript／Unicode `White_Space`，在既有 schema、provenance、authority 與 safety gate 之後以 `invalid_output_schema`／`invalid_model_output` withheld，不保存或發布空白 AI 訊息；有意義文字兩端的空白保留。若同一輸出帶 `safetyCheckRequested`，則保留既有 safety routing，不把空白 guard 取代 safety 結果。這是 current local pipeline contract，不能外推為 provider、hosted 或歷史資料的 retroactive cleanup。
- Shared Conversation intervention 的 `incomplete/max_output_tokens` 是「模型未完成」而非「輸出 schema 不合格」：current service 將它保存為 `failureKind=max_output_tokens`，對首次回應及相同 idempotency key replay 映射為 `model_unavailable`（503），不發布 partial reply、不自動 retry，也不改變 dispatch／authority。`invalid_model_output` 只保留給 schema／policy 類 withheld；Agreement 的 `model_output_limit` 是另一個 task-specific contract，不能由此泛化。這是 current local／fake-path classification，未證明 real provider、hosted 或其他 Shared task 的同一映射。
- Recovery disposition 是 operation-specific：provider-exposed `delivery_unknown` 的 attempt 只可作 receipt replay／對帳，不能自動 redispatch；若獲 current contract 明確授權 `new_generation_same_trigger`，必須建立新 operation／receipt，並確認原 trigger 仍是最新 human trigger、沒有已發布回覆、authority／availability／budget 仍有效。若已有較新 trigger，需新 trigger 或其他明確授權，不可沿用舊 operation。current local Shared Direct Mention 的 fake p1 mitigation 只把非 provider adapter timeout 收斂為 `withheld/delivery_unknown`，歷史 `withheld/timeout` 以 unknown 解讀、不改寫，same-source 的新 key 保持 hold；provider-capable normalization 另行處理。這不等於完整 provider recovery、live activation 或 mixed-version 安全。
- Shared Frame 的 output schema v2 及 material-source／neutral-question 規則由 output policy 承接；舊 v1 無來源文字不可自動升格為 current Frame。Shared Direct Mention 的 `replyToSourceId` 及 evidence `sourceIds` 必須屬當次合資格 manifest。
- Provider transport 的 optional／nullable mapping 只作表示轉換，不批准產品輸出；normalize 後仍須通過產品 schema、authority、policy 和 safety。

### 風險欄位追查

| 欄位／欄位組 ID | 業務含義／可改性規則 owner reference | Request/source → authoritative input | Server handling | Persisted／native 欄位 owner 與位置 | Consumer／visibility／scope／privacy | 相容／轉換限制 |
| --- | --- | --- | --- | --- | --- | --- |
| AI-F-01 sourceIds／manifest | 各 02 source owner | server source selector／exact version | derive、hash、recheck；不信任 client | 各 task／manifest native owner | 只可向適用 consumer 顯示 | source visible 不等於 AI-use eligible |
| AI-F-02 output effect／actions | 02 module | task request allowlist | validate／ignore／reject；模型不可擴權 | output policy／domain service | private／shared scope 分開 | schema pass 不創造 consent／decision |
| AI-F-03 provider model／endpoint | provider boundary | server profile／credential | pin、verify、reject ambient override | adapter／runtime config | 不向 user 暴露 secrets／不必要 metadata | `store:false` 不等於 zero retention |
| AI-F-04 usage／budget | runtime budget owner | reservation＋provider usage | reserve、settle、retain on unknown；不得當零成本 | budget／attempt receipts | 只顯示中性 error；不披露伴侶／scope／額度細節 | profile 存在不證明現場選用 |

## 4. 有效設定、runtime 與外部依賴

| 設定／依賴 | 宣告來源及 owner | 生效時機／scope | 預期 default／fallback（若有） | Secret retrieval reference | 未知／故障影響 |
| --- | --- | --- | --- | --- | --- |
| Task／execution profile | registry／runtime owner | task admission | 未登記／profile mismatch → unavailable | N/A | 不 dispatch |
| OpenAI adapter | provider config／server secret | provider call | explicit endpoint／model／headers；拒絕 ambient override | secure binding only | provider unavailable／credential mismatch；不 fallback 擴權 |
| Fake adapter | test／local profile | controlled test only | deterministic result | N/A | 不可當 real capability |
| Budget profile | runtime budget owner | before provider call | conservative reservation；unknown 不當零成本 | N/A | reject／hold；不可換 key 重派 |
| Source／provider flags | runtime／product owner | dispatch／readback | default-off 路徑按各設計；本文件不宣稱實值 | secure config reference | flag／charter 單獨不足以證明 readiness |

OpenAI hardened boundary 在 content-bearing handoff 前應核對 hostile SDK environment、origin／redirect、logging、request ID、returned model、usage、credential、schema、cost 及 provider availability；本次未呼叫 provider、未讀 hosted config，不能據此授權 live call。

## 5. Native artifact／欄位組 handoff

| Artifact／欄位組 | 適用 scope／基線 | Handoff 前 current normative owner／位置 | Handoff 後 native owner／repo 相對位置 | 規範結構是否已被新 owner 承接 | 仍保留語義／相容要求的 owner | 確認／handoff receipt reference | Handoff state |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Task registry | all registered tasks | 本文件／02 task scope | `src/server/ai/contracts/task-registry.ts`、`src/server/ai/contracts/model-task-request.ts`、`src/server/ai/contracts/model-task-failure.ts`、`src/server/ai/contracts/model-input-vnext-task-profiles.ts` | registry／request／failure／profile source 可回查；完整 task-by-task product handoff、mixed-version、enabled state 未確認 | 本文件＋各 02 module | `tests/unit/server/model-input-vnext-execution-admission.test.ts`（未執行） | 部分／待核對 |
| Product output policy | task-specific output | 本文件／02 owner | `src/server/ai/pipeline/output-policy.ts`、`src/server/ai/contracts/output/common-output.ts`、`src/server/ai/contracts/output/private-task-outputs.ts`、`src/server/ai/contracts/output/shared-task-outputs.ts` | native schema／policy 存在；語義／authority 仍由 02 保留，cardinality／duplicate enforcement 未全核 | 02 module | `tests/unit/private-learning-output-policy.test.ts`、`tests/unit/intervention-output-policy.test.ts`（未執行） | 部分／待核對 |
| OpenAI transport boundary | provider transport | 本文件 | `src/server/ai/openai/openai-model-adapter.ts`、`src/server/ai/openai/hardened-openai-responses-boundary.ts`、`src/server/ai/openai/openai-provider-identity-binding.ts`、`src/server/config/openai-environment.ts` | local adapter／hostile-environment／identity binding source 可回查；hosted credential、retention、live endpoint 未確認 | 本文件 | `tests/unit/server/openai-model-adapter.test.ts`、`tests/unit/server/hardened-openai-responses-boundary.test.ts`、`tests/unit/server/openai-provider-identity-binding.test.ts`（未執行） | 部分／待核對 |
| Provider Files lifecycle control | provider file attempt／resource／inventory | 本文件＋資料履行技術 owner | `src/server/ai/provider-control/provider-files-lifecycle-profile.ts`、`src/server/runtime/provider-file-lifecycle-service.ts`、`src/server/data/schema/provider-operation.ts` | profile digest、endpoint fence、digest／count evidence 及 inventory decision 的 local contract 存在；fictional fake integration source 存在，live provider／hosted 未確認 | 本文件＋資料履行技術 owner | 未確認 | 部分／有界 native contract |
| Budget／attempt | reservation／usage／exposure | 本文件 | `src/server/runtime-budget/budgeted-model-adapter.ts`、`src/server/runtime/model-execution-repository.ts`、`src/server/ai/runtime/model-execution-receipt.ts`、`src/server/data/schema/runtime-budget.ts`、`src/server/data/schema/model-execution.ts` | reservation／execution receipt／schema source 可回查；全 task coverage、recovery、provider settlement／unknown parity 未確認 | 本文件＋05 evidence owner | `tests/integration/runtime-budget.test.ts`、`tests/integration/model-execution-receipt.test.ts`、`tests/unit/server/budget-denial-evidence.test.ts`（未執行） | 部分／待核對 |

## 6. Quality、transition 與失效處理

- Reliability／consistency：一次 operation 的 reservation、dispatch truth、transport result、schema／policy、publication、readback 分開；SDK 無自動 retry 不等於業務路徑可任意重試。
- `delivery_unknown`、timeout、abort、provider completed、schema invalid、safety signal、withheld 和 published 各是不同狀態；不可用換 idempotency key、fake output 或新模型掩蓋不明結果。
- Budget exhaustion 與 provider failure／invalid output 分開；私人內容保持私人；shared error 不暴露 scope、金額、伴侶活動或內部 secrets。
- 原版有 task-specific 例外（例如 Agreement 的受限第二 attempt）時，只在同一 operation、manifest、authority、window 和 evidence 條件下適用；不能泛化到其他 task。
- 禁止 fallback 將 private 內容轉 shared、提高介入模式、擴大 context、弱化 schema、使用未評估模型或 live mode 以 fake output 冒充結果。
- 現有 Conversation 的 `800` output-token、`1,500` code-point、source window 與 timeout 是已查得的 implementation boundary，不是已證明適合性的產品選擇；完整性、grounding、latency、cost 與 failure interaction 尚未以凍結 profile／fictional baseline 衡量，沒有選定替代值。日後調整必須先分開量度各 task 的 source、budget、schema、timeout 與 recovery，不能只改單一數字。
- Transition 前提：provider contract、credential／retention、task contract、schema version、source-time、budget、retry／recovery、hosted／release evidence、rollback 均須獨立確認；本文件不記錄單次結果。

## 7. 先自答、邊界與最低完成

- 哪份來源定業務含義？各 02 module；本文件只定 task／provider technical contract。
- schema pass 是否等於可發布？否；還要通過 exact manifest、authority、policy、safety、current readback。
- fake／registry／adapter 是否等於已啟用？否；只證明局部 source 或 test path 存在。
- 哪些資料不可進 provider？未經當前用途、scope、source-time、actor／charter 及 task allowlist 批准的來源；private 不因 shared access 自動升格。
- 哪些未知最影響安全？provider retention、in-flight exposure、unknown delivery、budget settlement、mixed-version、hosted readiness 和 publication race；均保持明示未確認。

**邊界：** 本文件擁有 task／provider／schema／budget／failure 的技術表示；02 擁有產品語義和資格；00 擁有工程 binding／Runbook；05 擁有實際 run／verification／release evidence。它不批准模型作人類保留的決定，也不把 code／test 自動升格為產品政策。

**最低完成條件：** task purpose、source／manifest、輸出 schema、provider boundary、budget／retry、failure／unknown、native handoff 及未決責任均可回查；hosted、live、real-user、provider retention 或 full-chain safety claim 未有獨立 evidence 時不得聲稱已完成。
