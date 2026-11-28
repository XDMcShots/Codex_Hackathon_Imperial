# 技術設計與契約｜資料提交與 Room 即時事件

> 文件身份：草案；本設計擁有 transaction／receipt／event／SSE／background delivery 的技術邊界。Room、Agreement、Safety、Closure、Invitation 的業務語義回 02；本次未做 live、mixed-version、完整 browser 或 hosted 驗證。

## 0. 文件身份與責任

| 欄位 | 填寫 |
| --- | --- |
| 項目 | EMORAPY |
| 文件身份 | 草案；未有確認採納事件 |
| 設計類型／scope／適用基線 | State writes、transaction／lock、idempotency、Room event／SSE、background delivery；route／consumer／hosted 一致性仍未確認 |
| 內容主源 | 本文件；擁有提交／receipt／event／lease／recovery 的共用技術規則 |
| 相關業務／產品語義 owner | [共享 Room 邀請與人類對話](../02-業務規格/業務模組/共享%20Room%20邀請與人類對話.md)、[關係連結與生命週期](../02-業務規格/業務模組/關係連結與生命週期.md)、[協議與修復計劃](../02-業務規格/業務模組/協議與修復計劃.md)、[個案結束與後續](../02-業務規格/業務模組/個案結束與後續.md)、[入口、導覽與通知](../02-業務規格/業務模組/入口、導覽與通知.md)、[安全關注與共享中止](../02-業務規格/業務模組/安全關注與共享中止.md) |
| 維護者／Decision authority | 03 transaction／realtime owner；各 domain service 仍擁有 native command |
| 來源、AC／需求 reference | domain AC、API／event／recovery contracts；一次結果回 05 |
| 唯一確認事件 reference 與適用 scope／revision | 尚未完成唯一採納事件；所有 route／consumer／hosted 一致性未確認 |
| 未決／阻塞 | replay 權限先後、Agreement source expiry、event-page permission change、cross reload、background recovery 尚未完成逐 route／race／environment 核對。 |

## 1. 設計目標、邊界與選用章節

- 要支援的能力：domain state、version、receipt、event、SSE projection、background delivery 在清楚的 transaction／lease／retry boundary 下運作。
- 技術限制：receipt 只支持 replay／對帳，不授權新效果；event／UI 不替代 PostgreSQL authority；provider delivery 不與 domain commit 假定為原子。
- 明確不涵蓋：domain 業務資格、API body 詳細 schema、provider contract、完整 outbox／exactly-once、一次 run 結果。
- 外部依賴：PostgreSQL locks／constraints／triggers、Room service、event cursor／stream、notification／provider、worker／scheduler。

## 2. 系統、component 與資料／trust flow

| Component／external system | 技術責任 owner | 收到的資料／事件 | 輸出／副作用 | Trust boundary／principal context | 持久化／觀測責任 |
| --- | --- | --- | --- | --- | --- |
| Domain command service | domain owner | principal、target、expected version、idempotency／fingerprint | transaction state、receipt、version | lock 不代表 authority；service recheck | DB／receipt |
| Relationship／Case／Room transaction | domain／data owner | aggregate rows、child state、event source | commit／rollback、source invalidation | lock order／fence | transaction／version |
| Event trigger／service | realtime owner | committed state／event payload | event sequence、SSE payload | event content filtered；not authority | event table／sequence |
| SSE stream／cursor | Room／auth owner | signed cursor、actor／Room scope | event page／resync／hold | session／Room／lease | stream／cursor／disconnect |
| Background worker／provider callback | operations／provider owner | receipt／pending state、minimal input | delivery／notification／retry | no widened scope／purpose | job／attempt／delivery receipt |

## 3. 契約表示（只展開適用範圍）

| 契約種類 | Consumer／producer | 語義 owner／reference | 表示範圍及版本 | 驗證／錯誤／相容性 | 目前契約本體／交接 reference |
| --- | --- | --- | --- | --- | --- |
| Domain command／receipt | client／recovery；service producer | domain owner | actor、target、key、fingerprint、expected version、resulting version／state | authorize → lock／recheck → commit；replay current auth | domain service＋API envelope |
| Relationship／Case lock order | domain transaction | Relationship／Case owner | relationship → Case／invitation → child aggregate／version as applicable | lock not authority；state／version recheck in transaction | relationship／Room services |
| Room event | client／SSE；DB trigger/service producer | realtime owner | Room／Case version、message／event sequence、event identity／payload；包含 bounded shared-memory invalidation signal | committed state；sequence／cursor continuity；event 不等於完整 consumer fan-out | `room-event-service.ts`／cursor；`room_shared_memory.changed` native source |
| Cursor／stream lease | Room client；stream producer | realtime／auth owner | signed v2 cursor、actor、Room、stream kind、event seq、boundary ID、issued-at | current access／expiry／gap→resync；not snapshot authority | cursor／stream source |
| Background delivery | notification／provider；worker producer | operations／domain owner | pending／attempt／delivered／unknown、minimal input、retry／cancel | execution-time recheck、idempotency、lease | invitation／notification service |

### 契約本體（關鍵技術規則）

- Effect-bearing command 以 actor、target、idempotency key、fingerprint、expected version 定位；同 key 不同 payload → mismatch；receipt replay 不授權新 effect。
- Replay 的安全目標是：在回傳 matched receipt／current readback 前按 current read permission／resource scope 重核，並避免用 fingerprint mismatch 暴露側信道；但這不是已被所有 route 實現的共通順序。Relationship lifecycle baseline 的 `replayUsing` 先比較 fingerprint，再讀 lifecycle，屬 route-specific divergence（source inspection，尚未重新執行）；各 domain replay order 必須逐 route 核對。
- Relationship／Case transaction 按既定 lock order；lock 後再核 status／version／purpose。pause／unlink 已提交後，依賴舊權限的 command 必須讀新狀態並拒絕；不留部分寫入。
- Room `messageSequence` 與 event `eventSequence` 分開；事件 payload 的 `caseVersion` 可是 Room version，不能當 Case aggregate version 或 event sequence。Cursor 只表示位置，需 current authorization／snapshot read。
- Charter event 的 subject identity 不能由 event type 自行推定。Current progressive `human_only` invitation branch 會把原 pending `mention` row 設為 `superseded`、另建 effective `listen` row，卻以原 pending row ID 寫入 `room_charter.changed`；public `room-event-service.ts` 目前只輸出 `room.snapshot_changed`，不暴露該 ID。故 Room read 的 effective mode 與 raw event subject 是兩個不同 claim；目前沒有 source／test contract 證明 event ID 應指向被替換 row 或 effective row，也沒有找到現行 public consumer 依該 ID 重建 charter。這是待由 realtime／Room owner 定義的 implementation identity boundary，不是本文件自行修正的產品規則。
- Activity 的 private ballot 與 shared event 必須分開解讀：`activity-service.ts` 先按 participant 保存各自的 preference，未有另一方決定前，read model 不返回 partner choice；兩方都有 current preference 後才計算中性的 matched candidate／`no_plan`，更新 round version 並寫入 `room_activity.changed`。Room event 只投影為 snapshot change，`occurredAt` 是共同 Room event 的時間，不是任一 participant 的提交時間，payload 不應帶 preference、actor 或個別時間。這個表示仍可能讓已知自己提交時間的 actor 從 event／readback timing 推算對方的回應窗口；current source 沒有證明已採用 padding、延遲或其他去識別處理，因此這是 privacy／event timing 的待驗證邊界，不是已確認的洩漏。
- Cursor v2 綁 actor、Room、stream kind、event sequence、boundary event ID、issued-at；gap／expired／forged／other actor cursor → reject／resync。Snapshot 不是跨來源 atomic snapshot。
- Event-stream lease 只限制 runtime budget／concurrency 及其 TTL；`acquire`、`renew`、`release` 不授予、延長或重新建立 Room／Case authority。每次初始 page 及後續 poll 仍須由 session／Room event service 重新判斷 current access；lease 存在不等於可繼續收取事件。
- SSE connection loss／offline／resync／version gap 可保留 human composer，但 pause derived AI／Work／Context；解除 hold 需 new authenticated connection generation、head floor、support-complete read。不得自動送出 draft／呼叫模型。
- Room event delivery 不等於 state commit；request abort 應停止 send、清 listener、開始 idempotent lease release；遲來結果不可再次 publish。底層 read／renew 是否取消是另一個 unknown。
- Event page／stream 必須把「取得時已授權」與「enqueue／send 時仍可交付」分開；若 pause、unlink、safety hold 或 access-ended 在 page 取得後發生，既有 page 是否仍可送出要由 realtime／privacy policy 明確裁定。現行 route 是先讀 `initialPage`、再取得 lease、再建立 stream；stream enqueue 前只核 abort／captured token expiry，下一次 poll 才透過 `readNext` 重核 session／Room，未由本次 inspection 證實 enqueue 前會再次核 Room 狀態。Lifecycle pause／unlink 亦未見同步 Room domain event，後續 read 的 resync 不能證明已取得 page 被撤回；因此只可記為 implementation boundary，不可宣稱已證明洩漏或已安全。
- Current `room-event-service.ts` 的 `readEventsUsing` 在 cursor／event-row query 前做一次 Room authorization；之後才讀 exact Context links、current Frame 及 intervention projection，沒有把這些步驟包成跨資料來源的 atomic authorization snapshot。Route 再把已取得的 page 交給 lease／stream；因此「查詢前已授權」、「投影時的資料 freshness」及「enqueue 時仍可交付」是三個不同 claim，不能由一次成功的 `readEventsUsing` 互相代替。這是 source observation，不是已重現的資料洩漏或 permission bug。
- Current shared-memory invalidation path 在同一 transaction scope 內更新 bounded 的 Frame／Agreement／Room version，並寫入 `room_shared_memory.changed`（只帶 `invalidationOperationId`、Room version 等技術欄位，不帶私人內容）；`room-event-service.ts` 再投影為 `room.snapshot_changed`／`shared_memory_changed`，mounted Room 進入 Memory hold。這是變更提示與 recovery trigger，不是 permission、partner-visible private operation evidence 或所有 downstream 已完成失效的證明；中性 payload 仍可能有 timing side-channel，是否抑制、延遲或去識別回 02 privacy／Room owner。事件 scope、fan-out、跨 reload、browser／hosted readback 未由本次 inspection 證實。
- 兩條 public route 共用同一 `room-event-service`、`room-event-stream`、signed cursor、lease 和 recovery contract：Case route 只以 `caseId` 解析 Room，Room route 只以 `roomId` 解析 Case；兩者都先認證 session／stream deadline，再讀 `initialPage`，只有非-resync page 才 acquire lease，之後以同一 captured authentication expiry 建立 stream。poll 時兩者都重新核 `assertStreamSession` 及對應的 Case／Room read；因此 route identifier 的差異不應被理解成不同的 permission、cursor 或 resync 語義。現有 session-authority tests 只部分覆蓋兩路 parity，仍未覆蓋 permission reduction 位於 initial read、lease admission 與 first enqueue 之間的 race。
- Agreement／Frame source invalidation 應同一提交 invalidated pending dependent state（若 owner contract 要求）；read model hidden 不證明 DB pending 已清除，直接 command 仍須在 accept、reject、request_revision 前重核 current source。現行 `agreement-service` 只在 accept 重核，reject／request_revision 的 cutover 或修正尚未完成；這是現況差異，需由產品與工程 owner 另行處理。
- Background job 在 enqueue／callback 前後分開核對 Relationship／source／pending state；停止 scheduler 不等於禁止有權 manual command，retry 不得擴大資料／用途或重派失權工作。

### 風險欄位追查

| 欄位／欄位組 ID | 業務含義／可改性規則 owner reference | Request/source → authoritative input | Server handling | Persisted／native 欄位 owner 與位置 | Consumer／visibility／scope／privacy | 相容／轉換限制 |
| --- | --- | --- | --- | --- | --- | --- |
| EVT-01 idempotency／fingerprint | domain owner | canonical body＋actor／target | replay／mismatch／conflict | receipt／service | no side-channel | key 不創造 authority |
| EVT-02 lock／version | Relationship／Case／Room | DB current state | lock／recheck／commit | aggregate／version | scope-specific | lock 不等於 permission |
| EVT-03 event／cursor sequence | realtime owner | DB event／stream | validate continuity／resync | event／cursor | authorized Room only | message seq ≠ event seq |
| EVT-04 stream lease／expiry | auth／realtime | verified token／session／connection generation | expire／abort／release | stream lease | no global revoke claim |
| EVT-05 delivery／callback | operations／provider | pending receipt＋minimal input | execution-time recheck／retry／unknown | job／notification receipt | no private content in status | external acceptance ≠ domain commit |
| EVT-06 replay authorization order | domain／API owner | actor、target、key、fingerprint、current permission | route-specific replay／mismatch／readback | receipt／service | no side-channel；scope-specific | lifecycle baseline fingerprint-first 未等於共通安全順序 |
| EVT-07 event-page authority fence | realtime／privacy owner | actor、Room、page／event cursor、current access／hold state | page read、lease、enqueue／send 各自核對適用 authority；失效時 withhold／resync 或按正式 policy 收斂 | event page／stream | authorized Room only；不把已取得 page 當永久授權 | enqueue 前 recheck 及 permission-change race 未由本次 source inspection 證實 |

## 4. 有效設定、runtime 與外部依賴

| 設定／依賴 | 宣告來源及 owner | 生效時機／scope | 預期 default／fallback（若有） | Secret retrieval reference | 未知／故障影響 |
| --- | --- | --- | --- | --- | --- |
| DB transaction／lock | data／domain owner | command／event commit | domain-specific lock order | secure DB binding | rollback／stale／reject |
| SSE／proxy buffering | realtime／ingress owner | stream connect | buffering disabled for Room event route | deployment binding | delayed／gap→resync |
| Cursor／stream TTL | realtime／auth owner | connect／read | signed v2／expiry | N/A | reject／reconnect |
| Worker／scheduler | ops／domain owner | enqueue／callback | explicit retry／cooldown／cancel | secure provider binding | unknown／hold；no scope widening |

## 5. Native artifact／欄位組 handoff

| Artifact／欄位組 | 適用 scope／基線 | Handoff 前 current normative owner／位置 | Handoff 後 native owner／repo 相對位置 | 規範結構是否已被新 owner 承接 | 仍保留語義／相容要求的 owner | 確認／handoff receipt reference | Handoff state |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Room／domain transaction | commands／versions | 本文件＋02 module | `src/server/domain/relationship/relationship-service.ts`、`src/server/domain/room/room-service.ts`、`src/server/domain/case/private-case-service.ts`、`src/server/domain/invitation/invitation-service.ts`；各 route／schema 由其專屬設計承接 | local source；all route／mixed-version未確認 | 02＋本文件 | 未確認 | 部分／待核對 |
| Room event／cursor／stream | SSE／realtime | 本文件 | `src/server/domain/room/room-event-service.ts`、`src/server/domain/room/room-event-cursor.ts`、`src/server/domain/room/room-event-stream.ts`、`src/server/runtime-budget/event-stream-leases.ts`；public routes 及測試 source 仍須逐項核對 | local source；page 取得後的 permission-change race、hosted／all gap paths未確認 | 本文件＋auth／Room／privacy | 未確認 | 部分／待核對 |
| Background delivery | invitations／notifications／AI | 本文件＋domain owner | `src/server/domain/invitation/invitation-service.ts`、`src/app/api/notifications/route.ts` 及各 domain service；共用 worker／scheduler native owner 未確認 | local examples；all jobs／crash recovery未確認 | domain／05 | 未確認 | 待核對 |
| Outbox／exactly-once | cross-system | 本文件 | 未確認／未建立共用 owner | 否 | 本文件＋各 domain | 未建立 | 未交接 |

## 6. Quality、transition 與失效處理

- Transaction rollback 只能約束 DB／domain；不可撤回已送外部 provider 的內容，也不能從 HTTP response loss 推定 commit 未發生。
- Event gap／stale cursor／permission change／stream expiry → authorized snapshot＋resync；事件與 UI 不直接 mutate authority。
- Background failure／unknown 要保留 pending／partial／unknown；不以 timeout、`retryable`、停 scheduler 或 delivery callback 缺失推定未發生。
- source invalidation、safety hold、relationship reduction 的 transaction／event／projection 需各自核對；不可將一個 consumer 的 local fix 擴成全鏈證明。
- Transition、event schema／migration、worker drain／rollback、hosted／mixed-version 回 00／04／05；本文件不記錄一次 run。

## 7. 先自答、邊界與最低完成

- receipt 是否等於 durable state？只在其 scope 證明 command 記錄；current projection 要另讀。
- event／SSE 是否等於 authority？否；PostgreSQL／domain current state 才是 source of truth。
- stream reconnect 是否等於 retry／resend？否；需 new auth／generation、snapshot、cursor continuity 和 user-visible recovery。
- 哪些未知最影響 safety？external delivery window、event-page permission change、read path writes、worker crash／retry、source invalidation、mixed-version／hosted；未由本次 source inspection 解決。

**邊界：** 本文件擁有 transaction／event／SSE／background technical contract；02 擁有業務資格；API／auth／provider 子設計擁有各自 contract；00／05 擁有操作與 evidence。它不創造 exactly-once 或撤回已交付內容的 claim。

**最低完成條件：** command／receipt、lock／version、event／cursor、stream／lease、background／retry、failure／unknown、native handoff 及未決責任可回查；未有端到端 evidence 不宣稱全鏈原子或 hosted 安全。
