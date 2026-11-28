# 技術設計與契約｜關係、個案與 Room 資料邊界

> 文件身份：草案；本設計擁有 Relationship、Case、Room、private preparation、Capsule／Claim／Frame data boundary 的技術表示。產品資格回 02；本次未執行 database、integration 或 hosted 驗證。

## 0. 文件身份與責任

| 欄位 | 填寫 |
| --- | --- |
| 項目 | EMORAPY |
| 文件身份 | 草案；未有確認採納事件 |
| 設計類型／scope／適用基線 | Domain data／schema、state transition、version／membership、Capsule／Claim／Frame source boundary；migration／runtime 結果仍未確認 |
| 內容主源 | 本文件；擁有 cross-aggregate identity、relation／Case／Room linkage、private／shared source 表示 |
| 相關業務／產品語義 owner | [關係連結與生命週期](../02-業務規格/業務模組/關係連結與生命週期.md)、[私人個案準備與結構化整理](../02-業務規格/業務模組/私人個案準備與結構化整理.md)、[共享 Room 邀請與人類對話](../02-業務規格/業務模組/共享%20Room%20邀請與人類對話.md)、[私人內容分享與共同證據](../02-業務規格/業務模組/私人內容分享與共同證據.md)、[共享關係記憶](../02-業務規格/業務模組/共享關係記憶.md) |
| 維護者／Decision authority | 03 data／domain owner；schema／migration native owner 待核對 |
| 來源、AC／需求 reference | REL／CASE／ROOM／CAPS／AI／MEM rules；一次 migration／runtime result 回 05 |
| 唯一確認事件 reference 與適用 scope／revision | schema／migration／service 只作技術候選；現場 migration 未確認 |
| 未決／阻塞 | legacy root private fields、progressive／legacy cutover、Case／participant paused command reachability、source invalidation 全鏈、aggregate version／Room version 使用尚未完成跨層核對。 |

## 1. 設計目標、邊界與選用章節

- Relationship、Case、Room 是不同身份和 aggregate；Room 綁定 Case／Relationship，但 ID／foreign key／membership 不自動授予讀寫。
- Private preparation、Capsule／source approval、Shared Claim／Frame 是不同 audience／purpose／version；private 不因 relationship 或 Room access 升格 shared。
- 版本／lock／transition 由 domain service／transaction enforcement；本文件不決定產品狀態、同意或安全 hold。
- 明確不涵蓋：完整 field inventory、migration execution、刪除／backup、API／UI、provider／release evidence。

## 2. 系統、component 與資料／trust flow

| Component／external system | 技術責任 owner | 收到的資料／事件 | 輸出／副作用 | Trust boundary／principal context | 持久化／觀測責任 |
| --- | --- | --- | --- | --- | --- |
| Relationship aggregate | relationship owner | principals、proposal、version、status | linked／paused／unlinked、resume state | participant／relationship scope | relationship table／receipt |
| Case aggregate | case owner | Relationship、participants、private preparation | Case status／version、Room binding | participant／Case scope | case／participant／version |
| Room aggregate | Room owner | Case、participants、charter／messages | Room identity／mode／event／archive preference | Room membership；personal archive separate | room／event／projection |
| Private preparation／Capsule | private owner | owner、Case、source IDs／exact text／version | private item／review／decision | owner-private；no partner access | preparation／capsule versions／consent |
| Shared Claim／Frame | shared context owner | approved Capsule version、claim／manifest | shared claim／Frame／dependency | shared audience；current source authority | claim／frame／dependency |

## 3. 契約表示（只展開適用範圍）

| 契約種類 | Consumer／producer | 語義 owner／reference | 表示範圍及版本 | 驗證／錯誤／相容性 | 目前契約本體／交接 reference |
| --- | --- | --- | --- | --- | --- |
| Relationship／Case／Room identity | services／API | 02 domain owners | IDs、namespace、foreign relation、status／version | current actor／membership／purpose；ID不授權 | schema／domain services |
| Room uniqueness／binding | Case／Room service | Room data owner | one stable Room per Case／namespace（包括 draft／closed target as applicable） | migration／unique constraints；not live proof | Room schema／migration |
| Private preparation | owner／Case services | Private Case owner | Case＋owner key、participant、private fields／version | actor-relative; legacy root compatibility explicitly bounded | `private-case-service.ts`／schema |
| Capsule／source consent | private／shared compiler | Capsule owner | Capsule ID／version、exact text／claim／audience／purpose／scope／duration／effect、source versions、approve／withdraw append | FK／unique ≠ immutable／current authorization; source recheck | capsule schema／service／authority |
| Claim／Frame manifest | Shared AI／Memory | shared evidence owner | Claim current version、Capsule exact version、authority、hash、dependency／withdrawal | source current／approved／purpose check; no shared fact upgrade | shared-ai schema／Frame read model |

### 契約本體（關鍵技術規則）

- Resume paused Relationship 會重用原有 Relationship ID；unlink→relink 會建立新的 Relationship ID。舊 Case、consent、Shared Frame 不會自動恢復。
- Resume proposal 綁定 current Relationship version；第一次 acceptance 可以只改變 proposal state 而不推進 Relationship version；實際的共同 transition 是另一個 version event。Proposal readback 不能只按 relationship version 排序。
- Lifecycle receipt 的 `targetId`／`resultingVersion` 是 command-specific：`pause`／`unlink` 及 `resume_proposal.decide` 指向 Relationship 並回報 Relationship version；`resume_proposal.create`／`withdraw` 指向 resume proposal 並回報 proposal version。Consumer 必須連同 `commandType` 解讀，不能把 receipt 欄位當成固定 aggregate identity 或 current projection。
- **初始 proposal 撤回與 resume withdrawal 必須分開：** 原版 Relationship lifecycle 曾記錄 initiator 可在尚未完成的初始 proposal 上撤回；目前 native route／service／test 只支持 initial proposal 的 `create`、`get`、`edit`、`decide`，沒有等價的 initial-withdraw command。`edit` 只 supersede 舊版本，`decline` 是 recipient 的決定，兩者都不可在技術文件中改稱撤回。相對地，current `withdraw_resume` 只屬於 resume proposal，並以 proposal creator 及 proposal version 作 scope；不得把這個 creator-only action 泛化到初始 proposal、`pause` 或 `unlink`。在 Product／Relationship／API authority 未決定前，03 只保留這個差異及其 claim ceiling，不新增 state、receipt、notification 或 route。
- **Unlink 與 closure read 的技術分界：** current `closure-service.ts` 以 Case participant、Relationship participant、Case／Relationship state 及 version 作 closure authority；Relationship 已 `unlinked` 或 actor membership 已結束時，可產生 `relationship_unlinked` 的行政 closure，並將 projection 收窄為 `minimumView`。該 view 清空 Room／Frame／Agreement／Plan／Shared Memory／consent／unresolved references，只保留中立 closure 欄位及 actor-private follow-up 入口；這是 Closure owner 的 permission-filtered administrative read，不是 Relationship-authorized shared read，也不重新開啟舊 Case／Room。current integration source 有這個有界 characterization，但本次沒有執行測試、database、browser 或 hosted verification。
- `caseStatus=paused` 或 participant `paused` 是 Room capability resolver 可讀取的限制狀態；resolver 會把 `propose_resume` 放入內部 `RoomCapabilities.availableActions`，但對外 `RoomReadModel.availableActions` 沒有這個 action，且本次 source inspection 只找到 Relationship pause／resume 的 public route，沒有找到獨立 Case pause 或 Case resume command。`tests/unit/room-capability-resolver.test.ts` 的 17 個 unit cases 只直接驗證 Relationship paused 的 `proposeResume` 及各種 denial precedence，沒有覆蓋 Case／participant paused 的 resume action；因此這個內部 action shape 不足以證明 user-facing route、owner 或可達流程，不能由狀態、action 名稱或 unit source 推定已提供 Case／participant resume。
- Shared Memory 的 current authorizer 是另一條 boundary：`shared-memory-service.ts`／`shared-memory-read-model.ts` 目前沒有以 Case 或 actor participant `paused` 作獨立拒絕 gate，只明確處理 closed、safety hold 和 Relationship 非 `linked`／access ended；Case-limited read 另在 Case 非 `room_active` 時衍生 `expired`，但 mutation action 仍依持久 item status／時間計算，durable item 也不因 paused 自動失效。這是 implementation observation，不是已確認 user-facing bug 或新產品規則；Room resolver 的 effect difference 仍需以隔離 read／write／decision／correction／withdraw cases 核對。
- 每個 namespace／Case 至多有一個穩定 Room；Room identity 不代表 partner visibility 或 chat enabled。Room message／event counters、Case compatibility version 及 aggregate versions 彼此不同。
- Participant 的 Room archive preference 是個人 discovery state；不會改變 shared Case、partner permission 或 transcript。
- `case_private_preparations` 以 owner＋Case 為 scope。Legacy `createCase` 仍可能寫入 root private intake fields，而 progressive `createRoomDraft` 會清除它們並寫入 owner preparation；這個 cutover conflict 尚未解決，也不能證明已達到 physical isolation。
- `case_private_preparations` 的 schema 以 `startedAt` 與三個私人欄位的全有或全無形狀約束內容；progressive draft 先保存全空值，`private-case-service.ts` 及現行 UI 的首次保存要求三個欄位同時非空，已開始後才可逐欄更新。這是 native implementation observation；產品上的 optional／partial preparation 仍由 02 擁有。
- `case_private_preparations.readiness`（`drafting`／`ready_for_structure`）與 `case_participant_readiness`／`case_participant_readiness_versions` 是兩條不同資料與狀態鏈。前者由 preparation PATCH 寫入 owner-private 欄位；後者由 `case-readiness-service.ts` 的 `mark_ready`／`return_to_preparation` 寫入 participant readiness version，並綁定 current preparation version 及 exact source-approved Capsule manifest。其 read route 只接受 Case `partner_preparing`／`room_ready`；兩位 participant 都 valid 時才把 Case 投影為 `room_ready`，而 `/room` activation 仍是另一個 command。`return_to_preparation` 會失效 participant readiness，不代表它同步把私人欄位改回 `drafting`。Progressive join 直接進 `room_active`，不經這條 legacy readiness projection。
- `private-case-service.ts` 的 preparation PATCH 目前在 `room_active` 也會呼叫 `invalidateParticipantReadinessUsing`；helper 對最後 action 為 `mark_ready` 的 participant 寫入 `invalidate` 並把 participant status 降為 `preparing`，但只在 Case 狀態是 `room_ready` 時更新 Case 狀態。這表示 owner-private 編輯與 participant readiness projection 在現行 code 有間接耦合；不能只因 Case 仍是 `room_active` 就推定 readiness、Room capability、read route 和私人生成資格沒有變化。這是 source observation／cutover risk，不是已批准的撤回或產品政策，也未由本文件裁定 progressive／legacy 的預期結果。
- `room-capability-resolver.ts` 的 `hasCompatibleRoomParticipation` 只處理 Room／特定 private check 的 participant compatibility：progressive Room 接受 `joined`、`preparing`、`ready`，legacy Room 只接受 `ready`；`room-service.ts` 的人類訊息寫入和 `safety-read-model.ts` 的受限讀取會使用這個分支。它不會替 `case-readiness-service.ts` 的 legacy readiness read、Outcome `ready` gate 或 model-generation authority 作全局授權。故同一個 `preparing` status 可能仍符合 progressive Room／safety 的局部資格，卻不符合 legacy readiness 或 Outcome route；這是 current source boundary，尚未以完整 progressive／legacy、Room／Safety／Outcome 端到端 matrix 驗證。
- Room 的首次及後續 read model 必須是 permission-filtered shared projection，不是 private Case export：不可帶出 raw private intake、partner-private preparation、hidden Outcome／safety detail、rejected draft、未批准 inference 或 preparation／readiness metadata；準備的開始、長度、編輯及 model use 不得由另一方推知。snapshot 讀取失敗時，空 Room 不是有效替代；private preparation 的時間與完成狀態亦不是 ordinary Room participation／human chat 的前置權限。
- Current unlink source observation：`relationship-lifecycle-service.ts` 在 `unlink` 路徑以 `invalidateMemory: true` 呼叫共同失效處理，會把同一 Relationship 的 active／`correction_pending` Shared Memory item 及 pending proposal 標為 `invalidated`；`pause` 路徑則不做這項 memory item 失效。這是 implementation observation，不是 physical deletion 或已批准的產品 retention／projection policy；與 02 的 future-use／不自動恢復邊界需分開判讀。
- Capsule current pointer 與 version tables 不足以證明目前正在使用。Owner-authored edit 會建立新 version；source list 以 exact version 綁定；consent records 追加 `source_approve`／`reject`／`withdraw`，不得當作可變更的歷史。
- Claim 儲存 source Capsule exact version／owner／claim type／effect snapshot／hash；Claim 是 source viewpoint，不是 bilateral fact。Frame manifest 綁定有序 sources／authority／hash；dependency invalidation 必須由 current source／consumer contracts 處理。
- Foreign keys／unique indexes 只證明 structural reference／duplicate limits；不能證明 migration execution、immutability、current consent、downstream invalidation 或 hosted data state。

### 風險欄位追查

| 欄位／欄位組 ID | 業務含義／可改性規則 owner reference | Request/source → authoritative input | Server handling | Persisted／native 欄位 owner 與位置 | Consumer／visibility／scope／privacy | 相容／轉換限制 |
| --- | --- | --- | --- | --- | --- | --- |
| REL-01 relationship／Case／Room IDs | REL／CASE／ROOM owner | principal＋ID＋current membership | validate／authorize／recheck | aggregate tables／FK | participant／Case／Room | ID／FK ≠ access |
| REL-02 status／version | lifecycle owner | expected version＋DB state | lock／transition／stale | aggregate version／receipt | actor-relative | proposal version ≠ relationship version |
| REL-03 private preparation | CASE／Privacy owner | owner＋Case＋version | owner-only read／write；legacy compatibility bounded | preparation／legacy root | private only | root field presence not leak proof |
| REL-04 Capsule consent | CAPS owner | exact Capsule version＋source owner | append decision／current source recheck | consent records／version FK | owner／shared downstream | FK ≠ current authority |
| REL-05 Claim／Frame dependency | shared AI owner | exact source／manifest／hash | compile／withhold／invalidate | shared claim／frame dependency | approved shared audience | visibility ≠ model use |

## 4. 有效設定、runtime 與外部依賴

| 設定／依賴 | 宣告來源及 owner | 生效時機／scope | 預期 default／fallback（若有） | Secret retrieval reference | 未知／故障影響 |
| --- | --- | --- | --- | --- | --- |
| Relationship／Case transaction | domain／data owner | lifecycle／command | lock order per domain；read may materialize expiry | secure DB binding | stale／reject／unknown |
| Room binding／unique | Room／migration owner | Case creation／migration | one stable binding target | N/A | inconsistency／migration hold |
| Capsule／Frame compiler | private／shared context owner | review／compile／readback | source current／approved required | N/A／provider binding if AI task | unavailable／withheld；no source widening |
| Legacy／progressive mode | product／runtime owner | creation／join path | profile-specific；cutover未完成 | N/A | compatibility／unknown；不自動宣稱新模式 |

## 5. Native artifact／欄位組 handoff

| Artifact／欄位組 | 適用 scope／基線 | Handoff 前 current normative owner／位置 | Handoff 後 native owner／repo 相對位置 | 規範結構是否已被新 owner 承接 | 仍保留語義／相容要求的 owner | 確認／handoff receipt reference | Handoff state |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Relationship／Case／Room schema | domain identity | 本文件＋02 modules | schema：`src/server/data/schema/relationship.ts`、`src/server/data/schema/case.ts`、`src/server/data/schema/room.ts`、`src/server/data/schema/relationship-room.ts`、`src/server/data/schema/room-event.ts`；domain：`src/server/domain/relationship/relationship-service.ts`、`src/server/domain/relationship/relationship-lifecycle-service.ts`、`src/server/domain/case/private-case-service.ts`、`src/server/domain/room/room-service.ts` | current schema／domain source 可回查；migration target、constraint deployment、all routes／mixed-version 未確認 | 本文件＋02 | `tests/integration/relationship-room-migration.test.ts`、`tests/integration/relationship-room-identity.test.ts`（未執行） | 部分／待核對 |
| Private preparation | Case owner | 本文件＋02 Case | `src/server/domain/case/private-case-service.ts`、`src/server/domain/case/private-case-request-schemas.ts`、`src/server/data/schema/case.ts` | owner／Case scope、progressive／legacy field shape source 可回查；legacy cutover、partial preparation product contract 未確認 | 02 Case／DATA | `tests/integration/private-case-service.test.ts`、`tests/unit/private-case-request-schemas.test.ts`（未執行） | 部分／待核對 |
| Capsule／consent | private source sharing | 本文件＋02 CAPS | `src/server/domain/consent/context-capsule-service.ts`、`src/server/domain/consent/context-capsule-source-authority.ts`、`src/server/domain/consent/context-capsule-request-schemas.ts`、`src/server/domain/consent/context-capsule-registry.ts`、`src/server/data/schema/capsule.ts` | exact source／version／decision source 可回查；full downstream consumer invalidation、migration、hosted state 未確認 | 02 CAPS | `tests/integration/context-capsule-service.test.ts`、`tests/unit/context-capsule-request-schemas.test.ts`（未執行） | 部分／待核對 |
| Claim／Frame dependency | Shared evidence | 本文件＋02 CAPS／AI | schema：`src/server/data/schema/shared-ai.ts`；native：`src/server/domain/room/shared-frame-service.ts`、`src/server/domain/room/shared-frame-read-model.ts`、`src/server/domain/room/shared-source-service.ts`、`src/server/domain/consent/context-capsule-source-authority.ts` | source current／approved、manifest／hash、Frame read／write source 可回查；upstream freshness、full invalidation fan-out、browser／hosted 未確認 | 02 AI／Memory | `tests/integration/shared-source-service.test.ts`、`tests/integration/shared-source-time-authority.test.ts`、`tests/unit/shared-frame-request-schemas.test.ts`（未執行） | 部分／待核對 |

## 6. Quality、transition 與失效處理

- Relationship pause／unlink／safety／Case close 需依 domain lock／version fence；外部 provider／event delivery 不因此與 DB commit 原子化。
- New Relationship ID、new Case／Room binding、source withdrawal 或 Frame invalidation 不自動恢復舊 authority；read model hidden 不證明 persisted dependent state 已刪除／invalidated。
- Legacy root private fields、progressive／legacy join、Case／Room version 命名與 migration mismatch 須於 transition 前明確決策；不能用 source coexistence 當成相容已解決。
- Migration、schema／constraint、backup／restore、cross-domain consumer、hosted runtime 回 04 decision、00 Runbook、05 verification／delivery；本文件不記錄一次 migration 結果。

## 7. 先自答、邊界與最低完成

- ID／FK 是否等於 permission？否；server 需按 actor、membership、owner、purpose、version 核權。
- Room version、Case version、event／message sequence 是否可互換？否；各有 aggregate／stream scope。
- Capsule／Claim／Frame FK 是否等於 current source authority？否；需 current version、consent／effect、purpose、lineage、withdrawal recheck。
- 哪些未知最影響安全？legacy root private data、cutover、Case／participant paused command and recovery ownership、migration execution、source invalidation／restore、cross-domain imports、hosted consistency；均未由本次 source inspection 解決。

**邊界：** 本文件擁有 cross-domain data／schema／version representation；02 擁有產品資格／效果；各 native service／migration owner 擁有 implementation；00／05 擁有操作與 evidence。它不把 structural constraint 當成 user-facing guarantee。

**最低完成條件：** aggregate identity、relationship／Case／Room binding、private／shared source、version／consent／dependency、native handoff、failure／transition 和未決責任可回查；未有 migration／runtime／hosted evidence 不聲稱 data boundary 已全面生效。
