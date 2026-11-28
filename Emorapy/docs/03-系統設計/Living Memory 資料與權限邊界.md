# 技術設計與契約｜Living Memory 資料與權限邊界

> 文件身份：草案；本設計擁有 Living Memory item、source／dependency、projection、rebuild、future-use 和 advisor／provider gate 的技術邊界。產品與共享用途回各 02 owner；本次未執行 database、model、provider 或 hosted 驗證。

## 0. 文件身份與責任

| 欄位 | 填寫 |
| --- | --- |
| 項目 | EMORAPY |
| 文件身份 | 草案；未有確認採納事件 |
| 設計類型／scope／適用基線 | Living Memory item／projection、source authority、rebuild、withdrawal、private／relationship support；runtime／hosted enablement 仍未確認 |
| 內容主源 | 本文件；擁有 atomic item、lineage、consumer authority、projection／rebuild 和 future-use boundary |
| 相關業務／產品語義 owner | [私人 Context 與偏好](../02-業務規格/業務模組/私人%20Context%20與偏好.md)、[共享關係記憶](../02-業務規格/業務模組/共享關係記憶.md)、[私人 Outcome 與同意後學習](../02-業務規格/業務模組/私人%20Outcome%20與同意後學習.md)、[私人內容分享與共同證據](../02-業務規格/業務模組/私人內容分享與共同證據.md)、[資料控制與生命週期](../02-業務規格/業務模組/資料控制與生命週期.md) |
| 維護者／Decision authority | 03 memory／data owner；正式 provider／rollout decision 待確認 |
| 來源、AC／需求 reference | MEM／DATA／AI／PRI contracts；一次 run 回 05 |
| 唯一確認事件 reference 與適用 scope／revision | default-off kernel／source baseline；runtime／hosted enablement 未確認 |
| 未決／阻塞 | `EMORAPY_LIVING_MEMORY_V1_ENABLED` 的 runtime scope、legacy／projection compatibility、source withdrawal／publication race、support advisor gate 及 persisted continuity 均未完成交接；本文件第 3 節及第 6–7 節列明目前可確定的技術邊界，不把局部 source 或歷史 evidence 當成全鏈結論。 |

## 1. 設計目標、邊界與選用章節

- Atomic item 可獨立更正；版本保存 owner／Relationship scope、source／dependency、內容身份、purpose 和 state。Personal／Relationship Model 是可重建 projection，不是獨立 consent 或無限期 authority。
- Personal Context、confirmed Private Memory、Shared Memory 保持各自 authority；projection／adapter 不複製成無條件 model permission。
- Private sources 不因 shared relation、Room access 或 provider adapter 存在而升格 shared；model candidate 不自行成為 fact、diagnosis、consent 或 commitment。
- 明確不涵蓋：產品 memory decision、完整 lifecycle／deletion、provider／hosted activation、實際 runtime enablement。

## 2. 系統、component 與資料／trust flow

| Component／external system | 技術責任 owner | 收到的資料／事件 | 輸出／副作用 | Trust boundary／principal context | 持久化／觀測責任 |
| --- | --- | --- | --- | --- | --- |
| Atomic memory item／source | memory owner | owner／Relationship、exact source／version、purpose | item／revision／dependency | owner／scope／future-use | item／source lineage |
| Deterministic projection compiler | memory／data owner | active eligible items、source authority | Personal／Relationship projection | no provider；current consumer authority required | projection／stale marker |
| Model advisor（future） | AI／provider owner | approved bounded context／task | candidate／proposal only | separate support advisor authority | run／exposure／receipt |
| Shared／Private consumer | domain／AI owner | projection／source item | model context／shared candidate／read model | consumer purpose／audience | dependency／publication |
| Withdrawal／rebuild | data／memory owner | source correction／withdrawal／epoch | invalidate descendants／rebuild | exact dependency／most restrictive bound | receipt／stale／hold |

「Model advisor（future）」是產品／provider capability 的 future boundary，不表示 current source 沒有任何候選 pipeline。目前 [private learning service](../../src/server/domain/living-memory/living-memory-learning-service.ts) 及 [shared learning service](../../src/server/domain/living-memory/living-memory-shared-learning-service.ts) 已有 bounded candidate extraction，經 `executeModelTask` 使用自有 run tables；這些 local／fake 可執行的 source 不等於 advisor authority、真實 provider、retention 或 release activation，亦不把 provider-operation graph 的 controls 自動套用到 Memory task。

## 3. 契約表示（只展開適用範圍）

| 契約種類 | Consumer／producer | 語義 owner／reference | 表示範圍及版本 | 驗證／錯誤／相容性 | 目前契約本體／交接 reference |
| --- | --- | --- | --- | --- | --- |
| Atomic item／lineage | memory／projection | 02 Memory／DATA | owner、Relationship／Case、source／version、purpose、status、dependency | exact authority／fingerprint／version；失效 source不入新 dependency | living-memory native source（待逐項核對） |
| Projection／rebuild | private／shared consumer | 03 memory owner | deterministic selection、current／stale、consumer scope、epoch | only active eligible items；no provider call；source invalidation stales projection | living-memory projection source |
| Consumer authority | Private／Relationship／advisor | corresponding 02 owner | purpose／audience／allowed use、future-use／continuity | item permission不授權 model advisor；old version不追溯擴權 | consumer service／policy |
| Withdrawal／future-use | DATA／source owner | 02 DATA＋source modules | exact source／item／version、dependent outputs／epoch | display／AI use／physical deletion separate | source-specific controls |
| Candidate／proposal | AI／Memory | 02 module | candidate text／claim／effect、source manifest、human decision | model cannot publish fact／consent；human review／policy gate | AI task／memory service |

### 契約本體（關鍵技術規則）

- 需要權限的寫入必須取得 owner／Relationship lock、expected authority／item version、exact fingerprint 及 deterministic lock order；identity、version、hash、owner、lifecycle 及 future-use 必須在同一 transaction 重新核對。
- Missing／withdrawn／expired／unknown source 不可成為新的 dependency。Infrastructure failure 與不含內容的 permission denial 是兩種不同結果。
- Projection rebuild 是 deterministic database 工作，不得呼叫 provider。它只選取對 purpose、consumer、owner 及 dependency 均有效的 active item；即使沒有舊 edge，新啟用的 item 也可能令 projection 變成 stale。
- Relationship-derived item 必須有 current bilateral membership／processing rights 及 exact item version；第一次 decision 不會擴大 shared authority，只有合資格的 bilateral decision 才能建立 joint item。
- `mayUseNow` 與 `continuityPropagation` 是兩個獨立 ceiling。`primary`、`current_segment_only`、`disposable_only`、`prohibited` propagation bounds 取所有來源中最嚴格者；可顯示不代表可供未來 model 使用或已 physical deletion。
- Future Shared-to-Private exact-reference（如另獲批准）必須綁定一個 exact Room source、預先批准的 bilateral charter／purpose／version 及 `disposable_only`；不得進入 Shared Memory、Frame、Capsule 或 Decision Core。這不是目前普通 Private capability。
- Support-envelope target 必須有 item-level consumer authority：private source 可以允許 `participant_support_advisor`；relationship source 則需要獨立的 `relationship_support_advisor`。Projection／deterministic compiler 的 permission 不會授予 advisor／provider permission。
- Event-derived learning watermark／pending intent 只可協調有界 source；claim lease 不會授予 provider attempt／run／publication。Source withdrawal 不能抹除先前 human／provider exposure 的事實。
- **Current source reconciliation（不是新產品政策）：** `projection_candidate` 的 final publication 目前透過 `privatePersonalProjectionReauthorizer` 重新讀取 projection／dependency hash，並比對已保存的 run selection；但 final transaction 只鎖 private thread，沒有在 candidate 只有 `living_memory` entries 時明確鎖住所有 Living Memory item／projection／dependency rows 至 publication commit。legacy `privateMemory` 的 `FOR SHARE` helper 在 `privateMemory` 清單為空時不取得 source lock；因此 source mutation 可能發生在 reauthorization 與 publication 之間，source inspection 不能證明撤回一定會在發布前阻塞。C3B2 source 只覆蓋 provider 期間撤回後的 reauthorization，`private-projection-source-withdraw-publication-acceptance.test.ts`／race test 只是可讀的 fictional scenario source，本次未執行，LM-05 仍是未解 implementation risk。
- **Processing-authority publication boundary（current source observation，不是 closure）：** Private processing authority 的 grant／revoke service 及 personal projection rebuild 會先鎖 owner user row；但 `projection_candidate` 的 compiler／final reauthorization 沒有對每個 candidate unconditional 地持有同一 user lock 至 Conversation publication commit。一個 immutable fictional two-pool control 曾在 final reauthorization 已返回 true 後、publication 前提交 revoke，仍觀察到 AI message 被保存；相反順序則 withheld。這是 processing-authority race，與 withdrawn source-item race 分開，不能由 source lineage filter、projection hash 或 default-off flag 互相代替。現有 writer 亦有 user→thread 與 thread→user 的可達鎖序，未經完整 audit 不得單獨加 blocking lock；test evidence 未在本次重跑，不支持自然事故、provider、hosted 或 partner exposure claim。
- **Replay／paused read boundary（current source observation，不是新產品政策）：** `living-memory-authority-service.ts` 及 shared-personalization authority service 先按同一 namespace、actor、command、idempotency key 找 receipt，先比較 request fingerprint，再讀目前 authority；`living-memory-projection-service.ts` 的 rebuild 在 fingerprint 相符後仍會經 `readProjectionUsing` 重核 target access，而 `markLegacySourceStale` 則在 receipt lookup 前先核寫入權限。現有 test source 覆蓋 exact replay／fingerprint drift；shared-personalization tests 另覆蓋 paused 後的 authority withdrawal 及 unlinked 後停止 use／保留 withdrawal。它們沒有直接覆蓋 projection read／list，或 withdrawal、paused、unlinked、access-ended、不同 target 後的 replay 順序，因此不能把 `replayed`、`duplicate_mismatch` 或 current authority readback 當成共用 replay contract 的證明。
- **Capsule-backed consumer boundary（current source observation，不是全域規則）：** `assertContextCapsuleUsing` 會先鎖 current Capsule 及其 linked structured items，再呼叫 `readContextCapsuleSourceAuthorityUsing`，要求 Capsule decision、source item current／confirmed、owner／Case／preparation version 及 dependency lineage 同時合資格，才接受 Living Memory dependency。這是 Living Memory consumer 的較完整 freshness gate；不能反向推定普通 Shared Frame、Guide 或其他 consumer 已使用同一 source-authority reader，也不能把這個局部 guard 當成全域 invalidation fan-out。
- Relationship projection 的 read gate 在 `write=false` 時只要求 actor 的 participant row 存在；`relationship.status` 和 participant `accessEndedAt` 的拒絕條件只在 rebuild／write path 生效。rebuild/write 另核 relationship 必須 `linked`、participant bilateral authority 及 processing authority，shared-personalization resolve 亦只在 `linked` 且所有 authority current 時回傳 available。這表示 paused 或 access-ended 後仍可能存在 actor-readable 的既有 projection，但不等於可作新的 model compile、provider dispatch 或其他 downstream use；目前沒有直接的 read-after-pause／access-ended test，產品若要求連歷史 projection 都不可讀，需由 02／03 owner 另行裁定。

`listForActor` 先按 actor 擁有的 personal projection，以及 actor 曾出現於 participant row 的 relationship projection 收集 ID；它沒有在列舉時另加 `relationship.status` 或 `accessEndedAt` 條件，之後逐筆經同一 `readProjectionUsing` 重核。故目前的 list／read source 可能保留 paused、unlinked 或 access-ended participant 的歷史 projection；這是現行讀取邊界的精確描述，不是授權新的 rebuild、model compile、provider dispatch 或 downstream use。若產品要求狀態改變後隱藏或撤回歷史 projection，需由 02／03 owner 明確定義 list、single-read 及既有 projection 的一致規則。

### 風險欄位追查

| 欄位／欄位組 ID | 業務含義／可改性規則 owner reference | Request/source → authoritative input | Server handling | Persisted／native 欄位 owner 與位置 | Consumer／visibility／scope／privacy | 相容／轉換限制 |
| --- | --- | --- | --- | --- | --- |
| LM-01 item／source lineage | Memory／DATA owner | source exact version／owner／purpose | validate／derive／reject | item／source table | owner／Relationship scope | FK／projection不等於 authority |
| LM-02 projection state | memory／consumer owner | active eligible set＋epoch | deterministic compile／stale | projection／dependency | consumer-specific | rebuild不呼叫 provider |
| LM-03 consumer authority | Private／Shared／advisor owner | purpose／audience／mode | allowlist／fail closed | policy／task registry | no cross-purpose use | old item不追溯擴權 |
| LM-04 propagation bound | DATA／context owner | `mayUseNow`＋continuity cap | most-restrictive derive | run／artifact metadata | future model scope | displayed ≠ reusable |
| LM-05 withdrawal／race | source owner | correction／withdrawal／epoch | invalidate／withhold／rebuild | dependency／receipt／hold | affected outputs only | no full-chain claim |

## 4. 有效設定、runtime 與外部依賴

| 設定／依賴 | 宣告來源及 owner | 生效時機／scope | 預期 default／fallback（若有） | Secret retrieval reference | 未知／故障影響 |
| --- | --- | --- | --- | --- | --- |
| `EMORAPY_LIVING_MEMORY_V1_ENABLED` | memory／product owner | kernel／consumer init | baseline `false` | N/A | no new kernel path |
| `EMORAPY_PRIVATE_LIVING_MEMORY_CONSUMER_MODE` | private context owner | model input compile | `legacy_only` baseline；`shadow`／`projection_candidate` 只可在 Living Memory kernel enabled 時使用 | invalid value 或 kernel disabled 與 non-legacy mode 不相容時 config fail closed；provider binding 另行核對 | unavailable／fail closed |
| Projection compiler | data／memory owner | rebuild／read | deterministic；no provider | N/A | stale／unavailable |
| Advisor／provider | AI／privacy owner | future approved task | separate default-off authority | secure provider secret | no dispatch／withheld |

## 5. Native artifact／欄位組 handoff

| Artifact／欄位組 | 適用 scope／基線 | Handoff 前 current normative owner／位置 | Handoff 後 native owner／repo 相對位置 | 規範結構是否已被新 owner 承接 | 仍保留語義／相容要求的 owner | source／test／handoff reference | Handoff state |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Atomic item／source authority | Private／Relationship memory | 本文件＋02 modules | `src/server/domain/living-memory/living-memory-authority-service.ts`、`living-memory-item-service.ts`、`living-memory-source-authority.ts`、`living-memory-persistence.ts`、`living-memory-request-schemas.ts`、`living-memory-service.ts`；schema `src/server/data/schema/living-memory.ts` | command、source guard、lifecycle persistence 及 facade 可回查；完整 writer／consumer、migration、撤回 race 未核 | 本文件＋02 | `tests/integration/living-memory-service.test.ts`（未執行） | 部分／待核對 |
| Projection／rebuild | Personal／Relationship model | 本文件 | `src/server/domain/living-memory/living-memory-projection-service.ts`、`living-memory-persistence.ts`、`living-memory-legacy-adapter.ts`、`living-memory-support-envelope-publication-invalidation.ts` | deterministic rebuild、legacy adapter、stale／publication invalidation source 可回查；all stale／restore／lock parity 未核 | 本文件＋DATA | `tests/integration/living-memory-service.test.ts`、`tests/integration/private-projection-source-withdraw-publication-acceptance.test.ts`、`tests/integration/private-projection-source-withdraw-publication-race.test.ts`（均未執行） | 部分／待核對 |
| Consumer／advisor policy | model／support | 本文件＋02 AI／Memory | `src/server/domain/living-memory/living-memory-support-envelope-source-reader.ts`、`src/server/domain/living-memory/living-memory-support-envelope-source-compiler.ts`、`src/server/domain/living-memory/living-memory-support-envelope-source-policy.ts`、`src/server/domain/living-memory/living-memory-support-envelope-advisor-contract.ts`、`src/server/domain/living-memory/living-memory-support-envelope-preparation-service.ts`、`src/server/domain/living-memory/living-memory-support-envelope-attempt-service.ts`、`src/server/domain/living-memory/living-memory-support-envelope-orchestration-service.ts`、`src/server/domain/living-memory/living-memory-support-envelope-publication-service.ts`、`src/server/domain/living-memory/living-memory-support-envelope-publication-invalidation.ts` | source selection、item-level authority、advisor schema、generation／attempt／publication state machine 可回查；provider／hosted enablement 未確認 | 02／AI owner | `tests/integration/living-memory-support-envelope-source-compiler.test.ts`、`tests/integration/living-memory-support-envelope-preparation-service.test.ts`、`tests/integration/living-memory-support-envelope-publication-service.test.ts`、`tests/integration/living-memory-support-envelope-orchestration-service.test.ts`、`tests/unit/server/living-memory-support-envelope-advisor-contract.test.ts`（均未執行） | 部分／待核對 |
| Continuity artifact | future persisted context | 本文件 | 沒有 current general-purpose continuity owner；`living-memory-public-response-lifecycle.ts`、`living-memory-public-response-publication-service.ts`、`living-memory-public-response-room-read-model.ts` 是 task-specific response artifact，不等同跨功能 continuity | 否；generation set、publication pointer、room read model 不可升格為通用 future context | 本文件＋04 | 未建立；沒有 handoff receipt | 未交接 |

## 6. Quality、transition 與失效處理

- Default-off kernel／fake orchestration／source presence 不證明 runtime flag、provider、hosted 或 real-user qualification。
- Legacy projection compatibility、derived source withdrawal、publication race 及 advisor authority 是獨立 gates；local compiler protection 不能概括成全局保護。
- Withdrawal／correction 必須使 exact dependent versions 及 future use 失效，但不能改寫 immutable history；provider／backup／human exposure 仍是獨立的 data-lifecycle 問題。
- Transition 需要 item inventory、consumer matrix、source／epoch／artifact invalidation、projection rebuild、provider／advisor privacy review、rollback 及 05 evidence。
- Historical `ACTIVE` records 只屬有界歷史 evidence；current status／acceptance 由 05 擁有，不由 AI memory 或檔案年齡決定。

## 7. 先自答、邊界與最低完成

- projection 是否是 consent／source fact？否；它是 deterministic view，authority remains source／consumer contract。
- compiler／adapter 是否等於 provider permission？否；必須另有 consumer／advisor allowlist 及 current purpose。
- flag default false 是否證明所有 environment disabled？否；runtime／deployment／hosted values require evidence。
- 哪些未知最影響安全？source withdrawal fan-out、projection／provider publication race、legacy compatibility、advisor scope、restore／continuity artifact、external retention；均未由本次 source inspection 解決。

**邊界：** 本文件擁有 Living Memory technical representation；02 擁有 memory／consent／shared semantics；AI／provider native owner 擁有 task／transport；DATA 擁有 lifecycle；00／05 擁有 operations／evidence。它不把 projection、fake、flag 或 historical pass 當成 current capability。

**最低完成條件：** item／lineage、projection／rebuild、consumer authority、propagation、withdrawal／race、default／runtime、native handoff 和未決責任可回查。
