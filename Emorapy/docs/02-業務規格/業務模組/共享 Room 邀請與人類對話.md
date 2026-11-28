# 模組與功能規格｜共享 Room 邀請與人類對話

> 文件身份：本文件擁有特定 Case 的 invitation、participant join／decline、Room 進入及普通人類對話的業務規則；不把 AI、private source、safety、Memory 或局部 test 當成已獲獨立批准。

## 0. 文件身份與範圍

| 欄位 | 內容 |
| --- | --- |
| 項目 | EMORAPY |
| 文件身份 | 草案；待 Product Owner 及 privacy／safety authority 確認後才可成為 Current |
| 文件類型 | 業務模組：Case invitation、Room participation 及 human-first conversation |
| 適用 scope／版本／基線 | `F03` Repair Room 人類 chat；progressive invitation；legacy compatibility 不等同 current product path |
| 內容主源 | 本文件第 1–4 節：invitation、participant state、Room capability 及普通訊息結果 |
| 維護者 | 未確認；文件維護不等於 AI／safety／provider decision authority |
| Decision authority | 產品層暫引用[產品骨架](../../01-產品需求/產品骨架.md)；本模組及 Room policy authority 未確認 |
| 上游依據與唯一確認事件 | `F03`、`S02`–`S03` 及基線 standalone／human-first direction 的適用 scope；本模組尚無獨立批准事件，原確認事件及後續採納仍需逐項核對 |
| 關聯 feature／scenario／flow | `F03`、`S02`、`S03`；[共同對話與後續流程](../業務流程/共同對話與後續流程.md)；上游為[關係連結與生命週期](關係連結與生命週期.md) |
| 未決／阻塞 | 產品契約要求 prototype invitation 固定七日、每個 version 最多一次 neutral reminder；現行 UI／renewal 產生七日期限，但 server direct input 仍接受較短的未來 timestamp，是否需全面拒絕短期限及其 caller scope 尚未由 03／產品 authority 裁定。reminder／外部送達、legacy participation-only 路徑及 Case pause／resume command reachability 仍未完成交接；invitation exact replay 的 current authority 依 V8-B7 是獨立政策，尚未核對 mismatch／different-target／foreign actor 的 response boundary。 |

## 1. 模組責任與概念

- **模組邊界：** 從 linked Relationship participant 建立 private Case／Room draft 開始，經 invitation version、recipient decision、participant readiness，至 human Room 可用、暫停、撤回或結案。
- **提供的業務結果：** 發起人可在不披露 private content 下送出中性 invitation；受邀者可明確 join／decline／等待；成功加入後可先進行 ordinary human conversation；各狀態及結果可被雙方按當前資格理解。
- **本模組唯一擁有：** invitation version／status、recipient decision、participant state、Case／Room 的 human-first entrance、Room capability 對 invitation／lifecycle 的局部結果及 human message 的產品語義。
- **不擁有：** Relationship 建立／解除、private preparation 的內容、AI charter／Guide／Mention 的完整政策、safety hold、Agreement／Repair Plan、Memory、資料 lifecycle、provider／deployment。
- **主要 actors：** linked Relationship 的 initiator／recipient、兩位 Case participant、系統 notification／Room；提案者或付款者不取得上級權限。
- **重要邊界：** invitation 不等於 Relationship；join 不等於 private sharing、AI consent、Agreement 或 durable memory；Room human message 與 AI invocation 是兩種不同結果。

## 2. 業務模型與共用規則

下表是業務規則，不是 invitation／room database schema、API response 或 UI page state 的副本。

| 規則／狀態 ID | 業務含義 | 適用 scope | 合法 transition／結果 | 不變條件與禁止效果 | Normative owner |
| --- | --- | --- | --- | --- | --- |
| `ROOM-R01` linked invitation authority | 只有 current linked Relationship participant 可建立、讀取或決定該 Case invitation | invitation、Case、Room | actor、case、relationship、participant access 均相符才可繼續 | paused／unlinked／access ended 時不得新增 shared authority；不透露第三人或 private reason | 本模組；Relationship owner 提供上游狀態 |
| `ROOM-R02` private draft boundary | invitation 只從 initiator 自己的 private draft 產生；send 前 draft 不通知另一方 | Case draft、send preview | server 從 current Case／Relationship 派生並對帳 neutral topic、recipient、case version 及 expiry 後才送出 | 不把 private title、incident、desired outcome、答案、safety signal 或模型推論放入 invitation；client 不可指定 recipient 或 topic | 本模組；private preparation owner 擁有內容 |
| `ROOM-R03` exact invitation version | recipient 只對目前保存且未到期的 invitation version 作 join／decline | send、decision、renewal | `sent → joined／declined／expired／withdrawn`；renewal 產生新 version | 舊決定不適用新 version；查看不等於加入；重播不得重複權限或通知 | 本模組 |
| `ROOM-R04` initial mode choice | progressive invitation 可讓 recipient 明確選 `mention` 或 `human_only`；decline 不帶 mode | join、initial charter | mention 需雙方對 bound charter 生效；human_only 只開 ordinary human chat | join 不批准 Guide、private source、Agreement、Plan 或 Memory；不預選 recipient | 本模組；AI policy owner 擁有後續 AI |
| `ROOM-R05` human-first Room | 合資格 participant 可先作普通 human message；普通 message 不以 AI 可用性為前提 | Room active、message write | 普通 message 的 saved／withheld／unknown 與 AI 結果分開判讀；帶 structured AI intent 的 message 另有 atomic admission 邊界 | 已保存的 message 不因後續 AI 失敗而消失；current explicit-AI path 在 pre-insert gate 或同 transaction preparation failure 時整體不提交，不能把「AI 失敗」概括成 message 已保存；目前不把任意 Room 訊息 edit／delete 當成 prototype 能力，來源 claim 的更正另走受控 correction path | 本模組；AI／message technical owner 承接實作 |
| `ROOM-R06` lifecycle capability | Relationship、Case／Room、participant、safety 的 state 以不同 scope 限制 action；`caseStatus=paused` 或 participant `paused` 可以是 resolver 的當前限制輸入 | read、write、AI、history、resume projection | 每次操作按最新 snapshot 判斷；部分歷史可 read-only；狀態存在不等於已有 public command | `propose_resume` 只在 current resolver 的內部 capability 結果出現，未進入對外 Room read model；paused／unlinked／closed／safety hold 不可互相解釋為同一狀態，也不自動恢復其他 permission；未確認 owner／route 前不得把它當成 Case／participant resume 流程 | 本模組定義本地效果；各 lifecycle owner 擁有來源 |
| `ROOM-R07` result and retry discipline | command、receipt、current projection、delivery 及 UI readback 是不同結果 | send、decision、message、notification | 相同 request 可按 exact idempotent replay；未知結果保持未確認 | 不以 404、單次 reload、deadline 或空 snapshot 斷言原請求未提交；不自動重發可能已生效的 command | 本模組；03／05 承接技術與 evidence |
| `ROOM-R08` equal participation | initiator、recipient、付款者及 creator 不產生 Room 上級權限 | invitation、Room、history | 兩位 participant 按各自 current permission 看同一 scope | 不代替另一方 join／decline、讀 private data 或接受 AI／Agreement | 本模組；`Q01` |
| `ROOM-R09` informed pre-join review | recipient 在決定前可理解 invitation 的中性主題、目的／自願性、加入及不加入的效果、private／shared 邊界、所選 mode 的 AI 效果、可出現的 context 類別、expiry、decline／pause／withdraw／unlink 及現時 safety／privacy 限制 | recipient read、join／decline | 被動查看不改變 participant／Room／AI authority；join 必須是明確且未預選的選擇，呈現內容須與 current capability 一致 | 不以查看推定同意；不把未顯示或未批准的 private source、Guide、module、Agreement、Plan 或 Memory 當成加入效果 | 本模組；frontend／AI／privacy owner 承接呈現 |

### 2A. 跨模組產品政策

| Policy ID／標題 | 適用 scope | Central normative owner／reference | 本地效果 |
| --- | --- | --- | --- |
| `ROOM-P01` invitation lifecycle follows relationship authority | send、read、decide、remind、withdraw、renew | 本模組；[關係／Case／Room 資料邊界](../../03-系統設計/關係、個案與%20Room%20資料邊界.md) | relationship paused 時不 join／decline／remind／renew；若 current owner projection 仍允許，initiator 只可作 capability-reducing withdrawal；unlinked 或 access ended 時停止 invitation／Room authority；re-link 不復活舊 Case |
| `ROOM-P02` mode choice is independent and reducible | initial charter、Room AI mode | 本模組；[共享 AI 授權與介入](共享%20AI%20授權與介入.md) | `mention`／`human_only` 只影響允許的 AI action；不擴大 private source、Guide、Agreement 或 Memory scope；可按規則降低 |
| `ROOM-P03` human message and AI result are separate | ordinary message、direct mention、Guide、provider output | 本模組；[對話訊息寫入與確認](../../03-系統設計/對話訊息寫入與確認.md) | 普通 message 的 save／receipt 與 AI invocation 分開；AI work 可 withheld／delivery_unknown／invalidated；explicit AI request 的 pre-insert gate、same-transaction preparation 及 rollback 邊界由 03 message owner 承接 | 不把後續 provider 失敗回寫成已保存 message 失敗，也不把 structured request 的 atomic denial 誤寫成 ordinary message 失敗 |
| `ROOM-P04` lifecycle changes fence new shared work | relationship pause／unlink、safety hold、case close，以及已觀察的 Case／participant paused state | 本模組；[資料提交與 Room 即時事件](../../03-系統設計/資料提交與%20Room%20即時事件.md) | 新 write／派送按 snapshot 拒絕或 withheld；允許的歷史可 read-only；不把歷史 read 說成新 shared authority；未確認的 paused state 不產生新的 user action claim |

### Legacy participation boundary

現行 source 同時保留兩條 recipient join 分支：progressive invitation 要求明確的 `roomMode`，可在條件成立時進入 `room_active`；legacy invitation 不帶 `roomMode`，會把 Case 置於 `partner_preparing`。後者是現行 compatibility observation，不等於產品已批准繼續新增 legacy 狀態。原版 Phase B 曾要求 cutover 後停止這類新寫入；cutover、可達入口及 mixed-version 處理尚未由有效決策和完整驗證確認，故本文件不把 legacy 分支刪除，也不把它寫成已完成的 current product path。

### Private preparation 與首次 shared snapshot 邊界

- 任一 participant 可在加入前或加入後於自己的 Private Companion 作準備；準備不是 ordinary human chat、Room entry 或直接 Mention 的前置條件。另一方不可由 shared projection 得知是否開始、draft 長度、回應時間、編輯、model use、raw answer、rejected capsule draft、safety detail、pause／delay reason 或跨 participant concurrency metadata。
- 首次 permission-filtered Room snapshot 只可提供 neutral case topic／public stage、已獲 Relationship 允許的 participant display identity、current Room state／available actions、已批准的 Capsule version／source label、適用的 shared relationship memory、consent／provenance metadata、`mention`／`human_only` mode 及 plain-language effect、shared messages、pause／leave／consent review／AI-mode controls、snapshot version／event cursor。
- snapshot 不得包含 raw private intake、partner-private profile／memory、hidden outcome、safety detail、rejected draft、未批准 inference 或會洩漏準備行為的 readiness metadata；首次 snapshot 失敗時不得以空 Room 當成有效共享內容。

## 3. 功能規格

### `ROOM-F01` 建立及發送 Case invitation

| 欄位 | 內容 |
| --- | --- |
| 本節承接的局部範圍 | private draft → send preview → invitation version 1、recipient notification、pending initial mode |
| 服務的 user goal／scenario | `S02`：兩位 participant 由 Relationship 進入特定 Case／Room |
| 內容主源 | 本節；共用規則 `ROOM-R01`–`ROOM-R03` |
| 本功能不承接 | Relationship link、private preparation content、recipient decision、AI policy 或 external delivery |

**操作契約**

- **Actor／前提：** initiator 是 Case owner、Relationship 仍 linked、本人 participant access 有效、Case 是 private draft、Room 尚未啟用。
- **輸入：** expected Case version、有效 expiry 及 idempotency key。產品契約是 prototype invitation 固定七日；現行 preview／renewal UI 由 current time 加七日產生期限。server 目前只要求 future 且不超過七日，因此 direct caller 技術上可提交較短 timestamp；這是待裁定的 enforcement boundary，不是產品已批准可任意縮短。neutral topic 和 recipient 由 server 從 current Case／Relationship 派生，並由 server 對帳 topic、participant access、expiry 及 draft revision。client 不取得指定 recipient 或 topic 的權限。
- **成功結果：** 建立 invitation version 1、recipient `invited`、Case 進入 `awaiting_partner`、產生 in-product notification；progressive 路徑可建立 pending initial charter，initiator 的同意不等於 recipient 已加入。
- **拒絕／失敗：** relationship paused／unlinked、Case version stale、保存的 topic 非 neutral、找不到 current recipient membership、invalid expiry 或 participant access 不符時 fail closed；不通知、不改變 shared authority。
- **結果不明：** send／notification delivery／owner readback 分開判讀；exact retry 只在相同 request contract 明確提供時由 actor 選擇。

**Acceptance criteria（預期，不是本次執行結果）**

| AC ID | 前提／actor／scope | 動作 | 預期結果 | 必須不發生 | 來源／規則 |
| --- | --- | --- | --- | --- | --- |
| `ROOM-INV-001` | linked participant 的 private Case draft | send invitation | 建立 version 1、recipient invited、Case awaiting partner、notification | 不把 draft private fields 或 private preparation 放入 invitation | `ROOM-R01`、`ROOM-R02` |
| `ROOM-INV-002` | Case version 或 relationship authority 已改變 | send with stale／paused input | 拒絕並回目前可見的 state | 不建立 invitation、charter、notification 或 shared access | `ROOM-R01`、`ROOM-R07` |
| `ROOM-INV-003` | progressive invitation 已保存 | owner preview／recipient read | 只顯示 neutral topic、process／privacy copy、expiry、必要 initiator／recipient label | 不顯示 private title、incident、desired outcome、safety 或 source identity | `ROOM-R02`、`ROOM-R08` |
| `ROOM-INV-004` | 相同 send command 重試 | exact replay／duplicate payload | 相同 payload 回同一 receipt／projection；不同 payload 拒絕 | 不重複 invitation、charter、notification 或 reminder | `ROOM-R03`、`ROOM-R07` |

### `ROOM-F02` 受邀者決定及參與

| 欄位 | 內容 |
| --- | --- |
| 本節承接的局部範圍 | read invitation、join／decline、initial mode、participant／Case／Room transition |
| 服務的 user goal／scenario | `S02` → `S03`：受邀者知情選擇後開始或拒絕共同對話 |
| 內容主源 | 本節；共用規則 `ROOM-R03`、`ROOM-R04`、`ROOM-R08` |
| 本功能不承接 | invitation copy 的完整 UI、AI 後續 trigger、private source sharing、safety assessment |

**操作契約**

- **Actor／入口：** 只有 intended recipient 可對 current invitation version 作一次 join／decline；查看、通知或等待不算 decision。
- **加入前審閱：** recipient 在作決定前應能看見中性主題、流程／自願性、private 與 shared 的界線、加入後 ordinary human chat 及所選 mode 的實際效果、可用 context 類別、expiry／decline／pause／withdraw／unlink 與適用 safety／privacy 限制；查看本身不產生 decision。這是業務要求，完整 copy、可達性及瀏覽器 acceptance 由 03／05 承接；目前 source 只靜態覆蓋其中一部分，仍屬 owner／05 未決範圍。
- **Join：** progressive invitation 必須明確選 `mention` 或 `human_only`；`mention` 使 bound initial charter 在雙方決定後 effective，`human_only` 以 listen／人類模式加入；不帶 mode 的 join 不合法。
- **Decline／等待：** decline 不帶 mode；等待不改變權限。拒絕、到期及撤回不推論動機、過錯或關係質素。
- **成功結果：** participant 由 `invited` 變 `joined`；progressive join 可令 Case `room_active`；現行 legacy no-mode branch 會令 Case 進入 `partner_preparing`，再按其 compatibility path 處理 preparation。這是 source observation，不代表 legacy 新寫入已獲產品批准；recipient 可有獨立 private preparation，不因加入互相可見。
- **失敗／競爭：** relationship pause、expiry、withdraw、stale version、非 intended actor 或 charter mismatch 時拒絕或返回 expired；不讓舊 decision 生效。

**Acceptance criteria（預期，不是本次執行結果）**

| AC ID | 前提／actor／scope | 動作 | 預期結果 | 必須不發生 | 來源／規則 |
| --- | --- | --- | --- | --- | --- |
| `ROOM-JOIN-001` | current unexpired progressive invitation | recipient join `mention` | participant joined；bound charter 以雙方 approval effective；Room 可按 current capability 進入 | 不自動批准 Guide、private sharing、Agreement 或 Memory | `ROOM-R03`、`ROOM-R04` |
| `ROOM-JOIN-002` | current unexpired progressive invitation | recipient join `human_only` | participant joined；Room 可作 human conversation；AI mention 不可用 | 不因 join 推定 recipient 批准 AI | `ROOM-R04`、`ROOM-R05` |
| `ROOM-JOIN-003` | current invitation | recipient decline 或不作決定 | Case／participant 保持 declined 或 invited／expired 的可判讀狀態 | 不建立 Room shared authority，不透露 recipient private reason | `ROOM-R03`、`ROOM-R08` |
| `ROOM-JOIN-004` | invitation expired／withdrawn／relationship paused | recipient decision | fail closed；available action 不含 join／decline | 不沿用舊 invitation、charter 或 notification | `ROOM-P01`、`ROOM-R07` |
| `ROOM-JOIN-005` | join committed；首次 Room snapshot 失敗 | readback／reload | 分開表示 joined 與畫面未確認，不顯示空 Room 作為加入失敗 | 不撤銷已確認 join，不自動重送 join | `ROOM-R07`、`Q08` |
| `ROOM-JOIN-006` | recipient 尚未決定 | 查看 invitation／選擇 mode | passive review 不改權限；Mention／Human Only／decline 都需明確操作且沒有預選 | 不因開頁、返回或看過通知而加入、批准 private sharing 或擴大 AI authority | `ROOM-R09`、`Q01`、`Q02` |
| `ROOM-JOIN-007` | 任一 participant 在加入前或加入後作 private preparation | 保存或查看自己的準備 | owner-private draft／readback 可保留；Room participation、ordinary human chat 及另一方可見範圍不因 preparation 自動改變 | 不向另一方透露開始、長度、時間、編輯、model use、raw answer、safety detail、pause／delay reason 或 readiness metadata；不以準備未完成阻止 ordinary human chat | `ROOM-R02`、`ROOM-R09`、`Q02`、`Q05` |
| `ROOM-JOIN-008` | join 已確認但首次 shared snapshot 未能讀回 | reload／status read | 分開保留 joined／activation receipt 與 snapshot 未確認；只返回 permission-filtered 內容 | 不以空 Room、partner-private data、hidden outcome 或 readiness metadata 填補缺口，也不自動重送 join | `ROOM-R07`、`Q02`、`Q08` |

### `ROOM-F03` Room 人類對話、提醒及退出

| 欄位 | 內容 |
| --- | --- |
| 本節承接的局部範圍 | Room capability、activate、human message、invitation reminder／withdraw／renew 及 lifecycle result |
| 服務的 user goal／scenario | `S03`：兩位 participant 先進行普通對話，並可降低、暫停或退出 |
| 內容主源 | 本節；跨模組效果引用 `ROOM-P01`–`ROOM-P04` |
| 本功能不承接 | AI invocation／provider、safety decision、Agreement／Plan、Memory、資料刪除及完整 case closure policy |

**操作契約**

- **Human message：** 無 AI intent 的普通訊息在 Room capability 允許且 participant／Case／Relationship snapshot 有效時寫入；message receipt、delivery 及後續 AI invocation 分開。帶 structured AI intent 的 current source 先作 AI admission，pre-insert gate 或 insert 後同 transaction preparation failure 都 rollback 該次 request；目前不提供任意 Room 訊息 edit／delete；來源 claim 的版本化 correction 不等於修改或刪除普通訊息。此 atomic boundary 尚未由本次 runtime／test 重跑驗證。
- **Composer／pending send：** 一次 Room message POST 的 actor、Room、exact body、reply target、facilitator intent、client message ID、idempotency key 及提交代次構成不可變原始嘗試。pending 期間的新文字、reply 或 intent 是另一個草稿代次；原嘗試的成功、拒絕或未知結果不得靜默清除或重標後者。未知結果先對原嘗試作 receipt／current readback；不自動送出新 payload 或 AI。
- **Room activation：** progressive invitation 在 bound charter、participant decision、relationship／Case version 均有效時，可在 join 的同一個 lifecycle transition 直接進入 `room_active`；legacy no-mode 路徑才可能先停在 `partner_preparing`，再依其獨立 readiness contract 進入 `room_ready`／`room_active`。已 active 的 exact replay 不重複變更。普通對話不是 AI readiness 的附屬結果。
- **Reminder：** owner 只能對 current sent invitation 做適用的 reminder；每個 invitation version 最多一個 reminder，並有自己的 pending／sent／failed_retryable 結果。此上限有原版契約、task 及 current service／test source 支持，但本次未執行；外部送達及 opt-out 未確認。
- **Expiry／通知邊界：** prototype invitation 依產品契約七日到期；expiry 是行政狀態，不是對 care、fault、avoidance 或 relationship intent 的證據。renewal 建立新 current invitation version，不沿用舊 decision。server 是否必須拒絕短於七日的 direct payload 仍由 03／產品 authority 裁定。未有 external-delivery／opt-out authority 前，notification 只可按已知的 in-product／simulated scope 描述，不可宣稱外部送達或無壓力 delivery 已完成。
- **Withdraw／renew：** owner 可在允許狀態 withdraw sent invitation；expired／withdrawn invitation 在 relationship linked 且新 expiry 合法時可 renew 成新 version；舊 recipient decision 不沿用。
- **Capability：** relationship paused／room paused（包括 source 觀察到的 Case／participant paused）／safety hold／case closed／access ended 對 history、human write、AI action 及 resume 的限制不同；不得把一個 read-only 結果泛化為所有資料已刪除或所有權限都撤回。resolver 的 `propose_resume` 只屬內部 capability 計算，未成為對外 Room action 或已確認的 Case／participant resume command。
- **Event delivery handoff：** Room event page、stream lease、enqueue／send 是 delivery steps，不會自行授予或延長 Room／Case authority；pause、unlink、safety hold、close 或 access-ended 後的新 page／read／AI work 必須按 current capability 收斂。已取得 page 在權限降低後能否繼續送出，屬 03 realtime／privacy owner 的交付時點決定；本模組不把一次 initial read、lease 或後續 resync 寫成已撤回或已安全的證明。
- **結果不明／斷線：** 以 receipt、current snapshot、cursor／event version 及 actor identity 對帳；不以空列表、單次 401／404 或舊 cache 斷言訊息不存在。Invitation exact replay 另受 V8-B7 的目前 lifecycle authority 約束；mismatch／different-target 的回應仍由 03 核對，不能把 `duplicate_mismatch` 當成權限證明。

**Acceptance criteria（預期，不是本次執行結果）**

| AC ID | 前提／actor／scope | 動作 | 預期結果 | 必須不發生 | 來源／規則 |
| --- | --- | --- | --- | --- | --- |
| `ROOM-CHAT-001` | 兩位 participant 已加入、Room active、human write allowed | 發送 ordinary message | message 有自己的 saved／receipt 結果，雙方按權限可讀 | 不因 AI provider unavailable 把已保存 human message 說成未送出 | `ROOM-R05`、`ROOM-P03` |
| `ROOM-CHAT-002` | human message 同時帶明確 AI request | 提交 message／invoke | 普通無 intent message 可獨立保存；current explicit-AI path 先作 readiness／source-time admission，pre-insert 或同 transaction preparation failure 都拒絕整個 request；通過並 commit 後 message 與 AI 可各自 pending／withheld／published | `@Emorapy` 或普通文字不自動繞過 charter／source consent；不能把 atomic admission 拒絕描述為 provider 失敗，也不能把普通訊息路徑一併阻止 | `ROOM-R04`、`ROOM-P03` |
| `ROOM-CHAT-003` | relationship／room pause、safety hold 或 case close 與 write 競爭 | 等待 lifecycle 後寫入 | 受影響 write 拒絕或 withheld；允許的歷史維持正確 read-only／restricted | 不以已開始生成為由顯示失效 output，不假裝新 write 成功 | `ROOM-R06`、`ROOM-P04` |
| `ROOM-CHAT-004` | owner reminder／withdraw／renew current version | command 及 replay | receipt 與 invitation projection 一致；renew 只建立新 version | 不重複 reminder、通知或沿用舊 decision | `ROOM-R03`、`ROOM-R07` |
| `ROOM-CHAT-005` | actor、付款者、creator 或 participant 角色互換 | 讀／寫／退出 | 兩位 participant 的實質 authority 對等 | 不產生上級、第三票或代決定權 | `ROOM-R08`、`Q01` |
| `ROOM-CHAT-006` | 第一個 human POST 仍 pending，participant 編輯文字、reply 或 intent | 收到成功、已知 pre-commit rejection 或未知結果 | 原始嘗試與後續草稿保持分離；只有與提交代次相同且 receipt／target 相符時才清除該代草稿；未知結果要求明確查詢、exact retry 或 discard，後續送出使用新 key／client ID | 不產生 synthetic saved message、不由缺少的 Room read 推定未提交、不自動送出第二個 payload 或 AI | `ROOM-R07`、03 訊息／UI owner |

## 4. 局部品質與 transition

- **`Q01` Equal principal／agency：** initiator、recipient、付款者及 Room creator 不取得上級 invitation／Room 權限；join、decline、withdraw、pause 的 actor scope 明確。
- **`Q02` Private／shared isolation：** invitation、Room、notification、message 及 receipt 不顯示未批准 private content、private preparation、source identity、safety detail、hidden outcome 或 readiness metadata；首次 snapshot 只返回 permission-filtered shared content。
- **`Q03` Visible and reducible AI authority：** `mention`／`human_only` 的 trigger、可見結果及降低路徑可理解；ordinary human chat 不被不必要阻止。
- **`Q04` Correction、withdrawal、disagreement：** invitation version、decline、pause、withdraw、message unknown 和不同 participant choice 保留差異，不偽造雙方同意。
- **`Q05` Human-first resilience：** AI／provider／optional module 失敗時，合資格 ordinary human conversation 仍可繼續或如實顯示不可用。
- **`Q08` Claim／evidence discipline：** code／test source 只支持現況觀察；notification delivery、hosted、provider、real-user 或 full-flow claim 回 05 evidence。
- **Transition：** private draft → invitation sent → recipient decision → participant／Room active → human conversation → verified lifecycle command 或 authoritative paused state → withdraw／close；每次 handoff 以 actor、version、state、receipt、可見範圍及未確認結果對帳。

## 5. 設計／native handoff references

以下入口只定位 technical owner；API、schema、transaction lock、event／cursor、AI provider 及測試結果不在本文件另存一份。

| 技術設計／交接條目 | 用途 | 業務規則 reference |
| --- | --- | --- |
| [Invitation service](../../../src/server/domain/invitation/invitation-service.ts) | send、decide、expiry、remind、withdraw、renew、receipt 及 invitation projection 的現況 | `ROOM-F01`–`ROOM-F03` |
| [Invitation participation tests](../../../tests/integration/invitation-participation-service.test.ts) | join／decline、progressive mode、expiry、withdraw、renew 的 test source | 只作 traceability，不代表本次已執行 |
| [Invitation service tests](../../../tests/integration/invitation-service.test.ts) | invitation command、version、replay 及 reminder 的 test source | `ROOM-R03`、`ROOM-R07` |
| [Room capability resolver](../../../src/server/domain/room/room-capability-resolver.ts) | relationship／case／participant／safety state 對 history、human write、AI action 的 capability decision | `ROOM-R06`、`ROOM-P04` |
| [Room service](../../../src/server/domain/room/room-service.ts) | Room snapshot、activation、human message、charter interaction 及 receipt 的現況 | `ROOM-F03` |
| [Private Case service](../../../src/server/domain/case/private-case-service.ts) | private draft、neutral topic、case version、discard／readiness 的現況 | `ROOM-R02`、`ROOM-F01` |
| [Invitation technical boundary](../../03-系統設計/邀請發送與決定.md) | request、version、lock、error、notification 及 retry handoff | `ROOM-R01`–`ROOM-R04` |
| [Recipient review UI](../../../src/features/invitation/invitation-response.tsx) | passive review、private boundary、mode choice、confirmation copy 的現況；完整 informed-review coverage 尚未由 browser／a11y 驗證 | `ROOM-R09`、`ROOM-JOIN-006` |
| [Message write boundary](../../03-系統設計/對話訊息寫入與確認.md) | human message、receipt、AI invocation 及 unknown result handoff | `ROOM-R05`、`ROOM-R07` |
| [Room event boundary](../../03-系統設計/資料提交與%20Room%20即時事件.md) | event／cursor、snapshot、stale read 及 lifecycle race handoff | `ROOM-P04` |
| [Invitation E2E uncertainty](../../../tests/e2e/invitation-initial-send-uncertainty-boundaries.spec.ts) | send 結果不明、readback 及 exact retry 的 test source | `ROOM-INV-004`、`ROOM-R07` |
| [Room human message E2E](../../../tests/e2e/ux009o-room-messages.spec.ts) | ordinary human message、actor／Room presentation 的 E2E source | `ROOM-CHAT-001`、`ROOM-CHAT-005` |

現行 code／文件存在的 expiry policy、reminder、legacy participation、Case pause／resume command reachability 及 invitation mismatch／target replay boundary 仍未決；V8-B7 的 exact replay／lifecycle policy 已可作受限 source，不等於 current target runtime proof。任何 test case ID 或 fictional evidence 都不是本文件的批准或本次執行結果。相應 authority 未決前，保留中立結果並禁止把 invitation／Room path 寫成外部送達、hosted 或完整 lifecycle proof。

來源身份與 claim ceiling：歷史 session／retry、reminder 延後及 bounded reminder 材料只作 provenance；它們不代表本次重跑、目前外部投遞、hosted 或完整 lifecycle 已通過。

## 6. 先自答、邊界與最低完成

- **這是甚麼？** Case invitation、participant decision、Room human conversation 的業務模型、操作契約、跨步效果及 AC；不是 AI、provider、message schema 或 E2E report。
- **唯一 owner 是誰？** 本文件暫作 invitation／Room human-first 業務 owner；Relationship、AI、safety、private data、support 及 technical owner 仍須按各自 scope 確認。
- **成功及失敗是否可觀察？** 是：invitation version／status、participant／Case／Room state、mode、receipt、message result、history／write capability 及未確認結果必須分開判讀。
- **哪些內容仍 unknown？** server 是否對所有 caller 強制七日而非只限制最長七日、reminder／external delivery、Case／participant paused 的 public command／resume owner、legacy migration、AI downstream consent、all consumer lifecycle coverage；未知不阻塞已由產品來源支持的七日 invitation 邊界，但不應被寫成可用操作。
- **下一層交接：** 流程文件擁有跨步 handoff；03 擁有 API／schema／lock／event／provider；其他 02 模組擁有 AI、safety、data、Agreement、Memory；05 擁有某次驗證／交付結果。

**邊界：** 本文件擁有 `ROOM-R01`–`ROOM-R08`、`ROOM-P01`–`ROOM-P04`、`ROOM-F01`–`ROOM-F03` 的業務語義及 AC；不重寫 Relationship、identity、private preparation、AI／safety／Memory 的完整規則，也不把 code 或 test pass 當成 current approval。

**最低完成條件：** scope、actor、invitation／participant／Room model、成功／拒絕／失敗結果、human／AI 分界、lifecycle effects、跨模組 handoff、未決 authority 及 claim ceiling 均已列明；正式採用前仍須完成相應 decision、technical reconciliation 及 05 evidence。
