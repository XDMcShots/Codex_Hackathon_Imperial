# 模組與功能規格｜共享 AI 授權與介入

> 文件身份：本文件擁有共享 AI 的產品語義、資格與可觀察結果，不把 source inspection、fake provider 或測試結果當成產品已啟用證據。

> ECR-001適用差異：2026-11-10用戶已確認§2D的新Shared持續歷史方向。§2C及AI-P04的逐段長歷史批准保留為舊基線／相容來源，不適用於新ECR正常AI對話；本次沒有自動解禁Human Only、撤回內容或舊「AI不會使用」承諾下的歷史，也不是Production交付證據。

## 0. 文件身份與範圍

| 欄位 | 填寫 |
| --- | --- |
| 項目 | EMORAPY |
| 文件身份 | 草案；ECR-001差異§2D已於2026-11-10確認，其餘確認範圍依各owner |
| 文件類型 | 業務模組＋功能規格 |
| 適用 scope／版本／基線 | Shared Room；Human Only、Mention Only、Guide；細節依當前 charter／Case／Relationship 版本 |
| 內容主源 | 本文件第 1–4 節；共享 Room 的加入與普通人類對話由[共享 Room 邀請與人類對話](共享%20Room%20邀請與人類對話.md)擁有 |
| 維護者 | 待確認；產品語義由產品／業務 owner 維護，技術表示由 03 層維護 |
| Decision authority | 沿用[產品骨架](../../01-產品需求/產品骨架.md)；本文件不自行批准新產品政策 |
| 上游依據與唯一確認事件 | 沿用產品骨架及適用決策；§2D記2026-11-10 ECR主線用戶確認，其餘不由此追認 |
| 所屬模組／關聯 feature／scenario／flow | Shared AI；F04；S04；[共同對話與後續流程](../業務流程/共同對話與後續流程.md) |
| 未決／阻塞 | 較長歷史的逐次選取範圍、Guide source 的文字 guard 及跨 reload／provider recovery 尚未完成交接；Guide 不提出或自動啟動 Perspective Exchange。 |

本模組只定義「何時可要求共享 AI、可用哪些來源、結果如何被看待」。它不授權模型自行批准分享、建立共同事實、訂立 Agreement、寫入 Memory、改變 Case 或取代安全決定。

## 1. 模組責任與概念

- 模組邊界：由有效 Room charter 開始，經明確 trigger、來源資格、AI 執行及結果發布，至介入結果被顯示、保留或 withheld 為止。
- 提供的業務結果：Human Only、Mention Only、Guide 三種權限模式；Direct Mention；Guide 指定訊息釐清；權限變更後的中立狀態與結果邊界。
- 不擁有的行為：Room 邀請與人類聊天由[共享 Room 邀請與人類對話](共享%20Room%20邀請與人類對話.md)擁有；私人資料分享由[私人內容分享與共同證據](私人內容分享與共同證據.md)擁有；安全 hold 由[安全關注與共享中止](安全關注與共享中止.md)擁有；task schema、provider、source-time 與 dispatch 由 03 層擁有。
- 主要 actors：兩位已加入同一 Room 的 participant；Shared Facilitator 是受限的共同服務，不是第三位決策者；provider／worker 是執行者，不是產品 authority。
- 重要依賴：Relationship、Case、Room membership、effective charter、source-time authority、適用的 Decision Core 及 safety 狀態。

## 2. 業務模型與共用規則

| 規則／狀態 ID | 業務含義 | 適用 entity／actor／scope | 觸發條件 | 允許結果／合法 transition | 不變條件與禁止效果 | Normative owner |
| --- | --- | --- | --- | --- | --- | --- |
| AI-R01 | Charter mode 只有 `listen`、`mention`、`guide`；`listen` 對應 Human Only | 同一 Room 的兩位 participant | Room 建立或 charter 版本生效 | `listen`、`mention`、`guide` 可按規則轉換 | mode 本身不等於 provider readiness；不可因文字出現而授權 | 本文件 |
| AI-R02 | Direct Mention 必須是 participant 送出的、在該次 message write 保存並帶有明確結構化 facilitator intent 的 human message | Mention／Guide Room message | 保存訊息時帶有效 facilitator intent，或按適用路徑明確請求 | 該 message 成為 exact trigger，並可進入一次有界的 shared conversation | 單純 `@Emorapy`、引用、貼上或普通訊息不單獨授權 | 本文件 |
| AI-R03 | 增權、恢復或增加 Guide trigger 須由雙方批准同一現行版本 | pending／effective charter | 一方提出 proposal，另一方對同一版本決定 | approved 後新版本生效；拒絕保留原 effective charter | 單方不可增權；舊批准不可追認新條款 | 本文件 |
| AI-R04 | 來源資格按用途、可見性、建立時 charter、作者未來使用決定及當前版本逐次核對 | Room message、Shared Frame、AI 衍生結果 | selection、dispatch、publication 各階段 | 只使用當前合資格 exact source | Room 可見、一次批准或 provider continuity 不自動取得 private history、Capsule 或 Memory | 本文件 |
| AI-R05 | 來源作者可在適用範圍撤回自己精確人類訊息的未來 shared-AI 使用 | source owner 與其 exact message | 作者撤回、刪除、到期或來源版本變更 | 受影響工作 withheld／取消；未受影響的人類聊天按其自身權限處理 | 不等於隱藏或刪除 transcript；不復活失效來源 | 本文件 |
| AI-R06 | 普通人類訊息與 AI work 分離；顯式 AI 請求另有 atomic admission 邊界 | participant、worker、provider、Room projection | message append、AI admission／dispatch、readback | 普通訊息獨立保存；structured request 以同一 transaction 綁定 admission、message 與 pending intent；commit 後各階段再有獨立 receipt／狀態 | 已保存訊息不因後續 AI 失敗消失；pre-insert 或 post-insert preparation failure 都不提交 structured request；commit 後才進入 provider／publication 的分離結果 | 本文件 |
| AI-R07 | Shared Facilitator 只能提出受來源約束的回答或候選，不作決定 | Shared Facilitator output | 合資格 task 完成且通過 schema／authority／safety | 顯示、withheld、拒絕或保持未確認 | 不建立共同事實、不作診斷、不批准 consent、不推進 Case 或 Agreement | 本文件 |
| AI-R08 | Charter decision 不一致時採較嚴格的 effective mode | pending／effective charter、兩位 participant | 一方降低、另一方未決或提出較高權限版本 | 降低可立即生效；增權及 Guide trigger 擴大只有雙方接受同一版本後生效；不一致期間維持較低權限 | 不以一方的增權、舊批准、silence 或 UI projection 追認新 trigger；降低不需另一方批准，也不終止 ordinary human chat | 本文件 |
| AI-R09 | pending Guide operation 保留原始執行者與 invocation author binding | pending Guide、兩位 participant、selected message | authenticated actor 繼續執行 pending operation | 必須同時符合 persisted operation actor 與 invocation human message author；selected message 可由任一 participant 撰寫，但不因此取得該 operation 的執行權 | expected-principal 只作 session mismatch check，不授予 authority；另一 participant、headerless legacy caller 或 mounted actor switch 不得靜默執行、呼叫 model 或發布結果 | 本文件；03 Context／API 承接技術實作 |

共用 mode、trigger、source 及結果狀態只在本文件定義；操作的欄位與 transaction 行為回[共享對話 Context 與派送](../../03-系統設計/共享對話%20Context%20與派送.md)。`listen`／`mention`／`guide` 的 code enum 是相容表示，不能反向改寫業務語義。

### 2A. 跨模組產品政策

| Policy ID／標題 | 為何跨多個業務模組 | 適用 scope／資料或能力 | Central normative owner／reference | 本模組被委派的效果 | 需核對的 local consumer |
| --- | --- | --- | --- | --- | --- |
| AI-P01 權限與安全變更的保守發布 | charter、Relationship、Case、Safety、Frame、介入均會影響結果可否顯示 | Shared capability 與所有 AI-derived output | 產品骨架的全局 quality／安全政策；正式 owner 待交接 | 權限降低或 safety signal 後 withheld、取消或保留 hold，不以舊批准發布 | [共享對話 Context 與派送](../../03-系統設計/共享對話%20Context%20與派送.md)；[安全關注與共享中止](安全關注與共享中止.md) |
| AI-P02 私人資料不因共同可見而升格 | 私人對話、Capsule、Memory、Shared Frame 和 shared conversation 共同消費來源 | private source、shared source、AI context | [私人內容分享與共同證據](私人內容分享與共同證據.md)；本模組只承接 shared-AI effect | 共享 AI 只讀當前授權且用途相符的來源；私人資料不進入 shared output | [模型任務與 Provider 邊界](../../03-系統設計/模型任務與%20Provider%20邊界.md) |
| AI-P03 服務 readiness 不等於產品 authority | Room charter、provider gate、source-time、budget、task registry 分屬不同 owner | 所有 AI task | 任何嘗試 dispatch 或 readback | 缺任一 gate 即拒絕／unavailable；測試 adapter 不代表真實 provider 啟用 | [模型任務與 Provider 邊界](../../03-系統設計/模型任務與%20Provider%20邊界.md) |
| AI-P04 長歷史與私人知情支持 default-off | 會跨越 shared conversation、Memory、Capsule、Frame、provider continuity | 額外 shared history、private-informed support | 04 只記錄 default-off 的目標架構；現行 capability 仍以 `Shared Context Only` 為基線，activation scope／事件未交接 | 不因 Mention、Guide 或 Room access 自動啟用；需另有用途、範圍、來源及雙方版本批准 | [共享對話 Context 與派送](../../03-系統設計/共享對話%20Context%20與派送.md) |

### 2B. 來源、介面及人類控制邊界

現行共享 AI 的 fail-closed 基線是 `Shared Context Only`：Shared Facilitator 只可使用當前獲准的共同 Context。04 所記錄的 D+C／private-informed support 是 default-off target，不是現行開關、provider grant、使用者同意或 release claim；在 activation gates、事件及證據未完成前，不得把目標架構寫成 current capability。

#### 私人知情共享支持（default-off target）

這是未啟用的目標邊界，不是目前產品能力：只有在獨立 activation、用途／來源／processor／保留／撤回說明及雙方各自授權均完成後，私人資訊才可影響限定的 shared support。輸入必須是兩位當前 participant 各自的完整 private envelope，加上共同 Relationship Model 的獨立 envelope；三者須以確定性、對稱方式合併成 actor-free policy，缺少任何一方資格時使用同形狀的中性值，不可只用另一方的私人資料。

Shared Semantic Plan 才擁有實質事實、證據權重、必要 safety 文字及責任邊界；private envelope 最多調整已允許的語氣、節奏或中性問題選擇。public realizer 不接收私人原文、來源身份、數量或原因，私人 sidecar 不得寫入 Room、Capsule、Agreement、Repair Plan、Shared Memory 或 safety 結論。Agreement／Plan／活動／closure 亦不消費此 sidecar；用途、provider、資料類別或契約重大變更須重新取得同意，analytics、廣告、training、research、新 provider 及新用途另行決定。

- **介面不自行授權：** Room composer 只有在使用者明確選擇 AI 並送出結構化 facilitator intent 時，才可形成 Direct Mention；單純輸入、貼上或引用 `@Emorapy` 文字不構成授權。若未選擇，應阻止該 AI 請求並允許使用者改為普通 human message；UI 不得以殘留文字替使用者作決定。
- **來源不可混用：** Direct Mention 使用該次 exact trigger 及合資格的 bounded Room conversation，一般不以 Shared Frame 為前提；Guide 才可按現行 charter 使用 selected message、Shared Frame 及適用 Decision Core。Room 可見性、一次 Mention 或有效 charter 均不自動授權 private history、Context Capsule、Shared Memory、provider continuity 或更長回溯歷史。
- **effective mode 的不一致處理：** 任一方降低 mode 或 Guide scope 可立即收窄；任何增權、由 Human Only 回到 Mention、或新增 Guide trigger 都須由雙方接受同一現行版本。若雙方決定、版本或 readback 不一致，effective mode 維持較嚴格／較低權限的一側，不以 silence、舊批准或可見按鈕推定增權；ordinary human chat 仍按獨立資格繼續。
- **可見性是解釋，不是 authority：** Trust Ledger／permission view 可呈現有效 mode、pending proposal、context 類別、期限及可用控制，但不能自行授權命令，也不應暴露 private content、private source identity 或私人項目數量；每次 action 仍由 server 按 current state 判定。
- **Perspective Exchange 不是 Guide trigger：** Exchange 由 participant 以自己的 module proposal 入口提出，經雙方對同一版本明確決定後才啟動；AI charter、Guide 或普通訊息不能提出、代替或自動開始 Exchange。這個模組邊界不因 Room 使用 `listen`、`mention` 或 `guide` 而改變。
- **人類結果與 AI 結果分離：** 沒有 AI intent 的普通 human message 可獨立保存；任何已 committed 的 human message 不因後續 model／provider failure 消失。帶 structured AI intent 的顯式請求先經 capability、charter、source-time 及 model readiness admission；現行 `sendMessage` 的 pre-insert gate，以及 insert 後仍在同一 transaction 的 preparation／manifest／pending-intent 寫入，任一步拒絕或拋錯都不留下該次 message、receipt／event 或 AI work。這是 atomic admission，不是 provider failure；只有 commit 後的 dispatch、provider exposure、publication 及 readback 才按分離結果處理。歷史 evidence 只作 bounded source，本次未重跑 test／runtime；權限降低、來源撤回、Relationship／Case／Safety 變更後，受影響工作只能 withheld／取消或保留中立狀態，不能由後來的增權追認舊工作。
- **結果不明保持不明：** `delivery_unknown` 不等於 provider 未處理，不可顯示未確認回覆或自動換 key 重派同一操作；只有未開始且仍合資格的 pending work 才可依 current contract 判斷是否首次執行。`retryable`／舊的 recoverable projection 不是恢復授權；只有 server 以 current `recoveryDisposition` 明確提供的新 operation 才可再生成，且必須重新核對 trigger、authority、source 與 exposure。若已有較新的 human trigger，不沿用舊 trigger 靜默重派。

### 2C. 作者控制及較長歷史

- 作者可在適用範圍撤回自己 exact human message 的未來 shared-AI 使用；這降低該來源的用途權限，不等於刪除 transcript、隱藏已可見內容或保證其他合法來源不再提及相似話題。
- 超出 bounded window 的歷史使用是獨立、default-off 的雙方決定：雙方須對同一版本化 charter／proposal 預覽固定的日期／sequence 範圍及合資格集合，接受時重新核對範圍、數量與 digest。回溯 grant 與之後的 shared charter 不是同一決定，兩次決定之間新增的訊息不自動納入。
- Charter 到期應以中立 `expired` 呈現並停止未派送工作；重新使用須批准新版本。較長歷史的逐次選取是否涵蓋 owner 逐項選取、指定 source 或受約束 selector，以及 current implementation 的文字 guard 是否屬產品規則，均未裁定；不把未決能力寫成 current。

### 2D. ECR-001 Shared持續歷史與跨Room資料方向

確認事件：2026-11-10，Alex在ECR-001主線提供另一Thread的討論Summary，確認不逐段批准Shared歷史，並要求保留跨Room Profile／Memory方向；主線核對後採納以下目標。此節只更新所列ECR目標，不把整份舊草案或現場部署一併宣告已確認。

- 本Room正常AI對話自然構成持續Context，由系統維護歷史、摘要及Compaction；不要求用戶逐段挑選／反覆批准，也不另加「啟用完整歷史」的長篇說明、勾選或批准流程。何時回覆（如Direct Mention）與可參考的歷史範圍分開，不因近期窗口／容量限制創造額外產品授權步驟。
- 新版房的 History permissions 用來查閱及處理特定訊息已有的權限。舊版房可依原流程提出未來歷史授權。
- Personal累積的資料可整理成Profile／長期Memory，按資料本身的持續分級、適用關係及受眾，自動產生Shared可用投影；不用每開Room重選或批准。非高度敏感、適合共享用途的了解應自然幫助AI理解參與者，是已確認的產品意圖；具體類別預設仍待D2收斂。資料來自Personal不代表永久禁止共享，也不代表可直接搬入其他Personal Room的完整原始對話。
- 尚未決定的類別預設、高度敏感分類／處理、關係專屬性，以及明確限制／撤回／更正對後續使用和衍生摘要的影響，優先由系統規則承接；不能全部轉成正常聊天中的逐項批准。主線先提出具體分類及影響，再只回問實質改變資料使用範圍的選擇，不能由工程師自行設預設。
- Human Only保留；其內容、明確撤回內容及舊不使用承諾下的歷史須另核相容處理，不因新Context機制自動解禁。既有charter模式、作者控制與fresh authority仍有各自責任；本次未批准移除它們。

2026-11-24，Alex 確認 D2 首版固定偏好。用戶可在設定頁為目前連結的對象主動設定回覆長度、提問方式及節奏。設定後自動用於同一關係的合資格 Shared 房間，可更改或撤回，建立新的房間時不用再設定。既有私人偏好繼續只供本人。此選擇只涵蓋固定表達選項，不啟用帳號級 Memory，也不開放私人原話、自由文字或其他資料類別。換連結對象須由本人為新關係重新作出選擇。 D2 工程工作包（原 EMORAPY 紀錄）

2026-11-16，Alex 確認 D3 的既有 Shared 房切換方式。沿雙方原有歷史權限保留切換前對話，供使用者查閱。新版 AI 由切換後首則合資格訊息開始維護 Context，舊約定可以在房內重提，由新訊息按現行規則納入。Human Only、來源撤回及舊用途限制仍依原權限。首次正式驗收只選一間已確認可試用的非 YC 舊房，遇異常暫停該房的新 AI 回覆。R6 正式驗收範圍（原 EMORAPY 紀錄）

同日用兩位非 YC QA 帳號建立專用房，先有舊版對話及已發布回覆，再於 Production 切換。兩位重登仍可翻閱舊內容，亦讀到同一則新版回覆。首則切換後合資格訊息是新版 Context 起點，有正式資料庫收據支持。新版 Shared 現行名單為三間非 YC QA 房。 R6 正式驗收範圍（原 EMORAPY 紀錄）

D8只處理同Room持續歷史；跨Room分級依D2及相關來源owner。Personal私人Memory的本地接線不代表Shared分級載入完成。工程依Shared工作包（原 EMORAPY 紀錄）與[目標架構D2／D8](../../03-系統設計/對話Runtime目標架構與工程基線.md#9-還需收斂的決定不交給實作者猜)推進，沿原排程，在Shared階段前完成相容來源分類；不因本次澄清直接切換Production。

## 3. 功能規格

### F04-AI-01 Charter 提案、決定與權限變更

| 欄位 | 填寫 |
| --- | --- |
| 本節承接範圍 | mode、Guide trigger、pending／effective、增權／降權與同版本批准 |
| 服務的 user goal | 讓兩位 participant 明白並共同控制 shared AI 的介入範圍 |
| 入口 | Room charter proposal／decision；不可由 AI 或 client projection 代替 |
| 本功能不承接 | Room 加入、普通人類訊息、provider readiness、private consent |

操作契約：participant 提交 canonical proposal（`mode` 及適用 `triggerIds`），server 以 current Room／effective／pending version 核對。降低權限可立即生效；增權或不可比較的 Guide trigger 集合須等待另一位 participant 對同一 proposal version 決定。proposal 被改寫、拒絕或過期時，舊批准不向新版本延伸。

| AC ID | 前提／actor／scope | 動作／事件 | 預期可觀察結果 | 必須不發生的副作用 |
| --- | --- | --- | --- | --- |
| AI-AC-01 | 已加入 Room；有效 charter 為 `guide` | 一方提出 `mention` 或 `listen` | 新 effective mode 按降權規則生效，Room readback 顯示較低權限 | 不需要另一方同意；不刪除歷史訊息 |
| AI-AC-02 | 一方提出 `guide` 或增加 trigger | 另一方批准同一 pending version | 該版本成為 effective；只允許其列明的 trigger | 不把等待中的 proposal 當成已生效；不追認舊訊息 |
| AI-AC-03 | proposal version／Room version 過期或與當前不符 | 重送同一操作 | 返回 stale／invalid 結果並保留當前 readback | 不覆寫較新 charter；不產生 AI dispatch |
| AI-AC-03A | 一方降低 mode，或雙方對同一 pending version 作出不一致／未完成決定 | 讀取 effective charter 或嘗試 dispatch | 立即採較嚴格 mode；增權不生效，直到同一版本完成雙方批准 | 不以舊批准、silence、UI action 或一方增權建立新的 AI trigger；不阻止合資格 ordinary human chat |

### F04-AI-02 Direct Mention

| 欄位 | 填寫 |
| --- | --- |
| 本節承接範圍 | Mention mode 下的一次有界 shared conversation；Guide 也可沿用該 direct trigger，但不取代指定訊息契約 |
| 服務的 user goal | 在雙方已批准的範圍內，對當前共同對話提出一次明確 AI 請求 |
| 入口 | participant 送出帶明確 facilitator intent 的 human message；該 message 在同一 write path 成為 exact trigger |
| 主要來源 | exact trigger message、合資格的 bounded Room context；一般路徑不要求 Shared Frame |
| 本功能不承接 | Guide selected-message、Shared Frame、private history、AI 對同意／責任／Case 的決定 |

操作契約：server 重讀 exact message，核對作者、Room／Case、human message type、current version、direct-address 及 facilitator intent；再核對 effective charter、pending charter、Relationship／Case／source-time／provider gates。沒有 AI intent 的普通 human message 不經 AI admission，獨立寫入；structured AI request 的 pre-insert gate 或 insert 後同 transaction preparation 失敗，都 rollback 該次 message／receipt／event／AI work；通過並 commit 後，來源選取、manifest、dispatch、provider receipt 和 Room publication 才分開處理。此 no-write-on-denial 邊界由 current source 及歷史 bounded evidence 支持，但本次未重跑 test／runtime。

| AC ID | 前提／actor／scope | 動作／事件 | 預期可觀察結果 | 必須不發生的副作用 |
| --- | --- | --- | --- | --- |
| AI-AC-04 | effective mode 為 `mention` 或 `guide`；exact human trigger 合資格 | participant 發出一次 Direct Mention | 只使用有界且當前獲准來源；結果按 task schema／policy／authority 顯示或 withheld | 不取得 private history、Capsule、Memory 或 Shared Frame 的未授權內容 |
| AI-AC-05 | 只有普通訊息、文字提及或 `listen` mode | 嘗試發起 Direct Mention | 普通訊息的保存與 AI dispatch 分開；沒有 structured intent／有效 charter 時不建立 AI work | 不呼叫 provider；不因文字提及建立 intervention |
| AI-AC-06 | provider 已派送但結果不明，或結果為 `delivery_unknown` | 讀回或重試 | 顯示中立的未確認／withheld 狀態；依當前 recovery contract 判斷 | 不把 timeout 當成未派送；不換 idempotency key 自動重派同一工作 |

### F04-AI-03 Guide 指定訊息介入

| 欄位 | 填寫 |
| --- | --- |
| 本節承接範圍 | Guide charter 下，對一則已保存、可見且合資格 human message 的釐清介入 |
| 服務的 user goal | 在雙方批准的規則下，請 AI 協助區分選定訊息的觀察與解讀 |
| 入口 | participant 送出帶 facilitator intent 的新 human message，以 exact `replyTo` ID／version 指向已保存的 selected message |
| 必要來源 | current Guide charter、選定 message、適用 Shared Frame／Decision Core；由 server 重讀，不信任 client 內容 |
| 本功能不承接 | 普通 Mention、持續掃描、Perspective Exchange 的自動開始、共同事實／診斷／Agreement 決定 |

操作契約：server 核對 selected message 屬同一 Room、由 participant 撰寫、仍可用、不是 direct AI request，並核對 current charter、Room version、Frame、persisted operation actor 及 invocation human message author。selected message 的作者可以不同於 invocation author；但 pending continuation 的 authenticated actor 必須同時等於 persisted operation actor 與 invocation author。expected-principal 只檢查 session 是否與 caller 宣稱一致，不會授予另一 participant authority。current implementation 亦要求新的 invocation message 通過 direct-address（`@Emorapy`）文字 predicate；這項文字 guard 是否屬獨立的產品規則仍未裁決，不在此自行升格。相同 source 已有 candidate 時拒絕新 invocation；已準備但未顯示的工作只可由原 operation actor 執行。Guide 結果的 `204`、unconfirmed 或 withheld 不可自行解讀為已發布或未派送。

| AC ID | 前提／actor／scope | 動作／事件 | 預期可觀察結果 | 必須不發生的副作用 |
| --- | --- | --- | --- | --- |
| AI-AC-07 | effective Guide charter；selected message 合資格 | participant 提交一個新的 selected-message invocation | server 綁定 exact source、版本、charter／Frame；同 source 僅允許一個未完成 candidate | 不接受 client 自帶的來源文字；不重複建立同一 source 的 intervention |
| AI-AC-08 | selected message 是 direct-mention 形式、已失效、非本 Room 或版本不符 | 嘗試 Guide | 拒絕且不保存新的 invocation message／intervention | 不因有效 Guide charter 放寬來源資格；不呼叫 provider |
| AI-AC-09 | Guide 介入完成或返回 no-result／`204` | 讀取 Room 或 invocation 狀態 | 只顯示已核實的結果；未核實保持 unconfirmed／withheld | 不把 no-result 當已發布、未派送或 safety hold 的唯一證據 |
| AI-AC-10 | pending Guide operation 由 participant A 建立；participant B 或已切換的 mounted session 嘗試繼續 | 送出 Guide continuation | B 得到中立 no-result／拒絕，原 operation 保持 pending，沒有 model、receipt 或 publication；A 的合法 continuation 仍可按 current authority 繼續 | 不因 Room 可讀、selected message 屬 B、expected-principal header 或舊 client response 把 operation 轉給 B | AI-R09 |

## 4. 局部品質與 transition

- 品質門檻：沿用產品骨架 Q01（權限與安全）、Q02（資料邊界）、Q03（可追溯）、Q04（結果不明）及 Q08（可理解與可退出）；本模組新增「不把 AI 建議升格為共同決定」。
- 介入顯示須說明適用 charter、來源類別、輸出不確定性與可用控制；不可顯示或暗示 hidden chain-of-thought。
- 權限降低、來源撤回、Relationship／Case／Safety 狀態變更後，受影響工作須 withheld／取消或保留 hold；普通人類聊天只按其自己的資格判斷。
- 新版 Shared 同房歷史依 §2D 自然接續。舊版長歷史授權、已具名的回溯來源及 private-informed shared support 各有用途與 transition，沿原 owner、資格及啟用證據處理。
- migration、provider cutover、rollback 及正式啟用回 00 Runbook 與 05 交付紀錄；本文件不記錄 pass/fail。

## 5. 設計／native handoff references

| 技術設計／交接條目 | 本功能使用的技術範圍／用途 | 相關業務規則 |
| --- | --- | --- |
| [Room charter policy](../../../src/server/domain/room/room-charter-policy.ts) | mode、trigger canonicalization、permission comparison | AI-R01、AI-R03 |
| [Direct Mention policy](../../../src/server/domain/room/direct-mention-policy.ts) | direct-address predicate 與 rule ID | AI-R02、AI-AC-05 |
| [Guide trigger policy](../../../src/server/domain/room/guide-trigger-policy.ts) | candidate、selected message、evidence 與 trigger 邊界 | AI-R02、AI-AC-07、AI-AC-08 |
| [Shared intervention service](../../../src/server/domain/room/shared-intervention-service.ts) | exact message admission、charter／source-time 重核、結果／replay／withheld | AI-R04、AI-R06、AI-AC-04、AI-AC-06 |
| [Shared AI source-time authority](../../../src/server/domain/room/shared-ai-source-time-authority.ts) | 建立時使用類別、作者未來使用狀態、source selection 與 receipt | AI-R04、AI-R05 |
| [Shared Frame service](../../../src/server/domain/room/shared-frame-service.ts) | Guide／Frame 使用的合資格 shared sources；不作 Direct Mention 前提 | AI-R04、AI-AC-07 |
| [共享對話 Context 與派送](../../03-系統設計/共享對話%20Context%20與派送.md) | source window、charter version、dispatch、result boundary | AI-R03–AI-R06 |
| [模型任務與 Provider 邊界](../../03-系統設計/模型任務與%20Provider%20邊界.md) | task registry、schema、provider、budget、publication gate | AI-P03、AI-R07 |
| [Direct Mention admission tests](../../../tests/integration/shared-direct-mention-admission.test.ts) | provider gate、budget、abort、race、exposure 的局部 evidence | 只作驗證入口，不是產品批准 |
| [Guide same-source precommit tests](../../../tests/integration/shared-guide-same-source-precommit.test.ts) | 同 source duplicate／race 的局部 evidence | AI-AC-07 |
| [Mention status readback tests](../../../tests/integration/shared-mention-status-readback.test.ts) | readback 狀態與 result boundary 的局部 evidence | AI-AC-06 |

Native source 只證明其當前局部行為；本次未執行 integration、browser、provider、mixed-version 或 hosted 驗證。任何 source 與業務規格不一致，先保留為差異，不以 code 自動批准產品語義。

## 6. 先自答、邊界與最低完成

- 這是模組共用規則與三個局部功能，不是 Room UI、API schema 或 provider runbook；三者只在 handoff reference 定位。
- 唯一共用 owner 是本文件：mode／trigger／source eligibility／結果語義；技術欄位與 transaction 由 03 層 owner 維護。
- actors 是兩位 participant；Shared Facilitator、provider、worker 不取得 decision authority。
- 重要成功、拒絕與失敗分支已由 AI-AC-01–09 指定可觀察結果和禁止副作用；實際 pass/fail 回 05 驗證紀錄。
- 正式產品語義是第 1–4 節；code、test、fake／fictional evidence 只屬第 5 節 handoff，不代表已啟用。
- 未決的 Guide 來源形式（包括 current candidate 對 plain leading `@Emorapy` 文字的額外排除是否屬產品規則）與較長歷史範圍已在本文件的未決欄與 2C 保留；在 authority 決定前，維持 default-off／fail-closed，不把 source observation 升格為產品規則。

**邊界：** 本文件不擁有 private source consent、Room membership、safety hold、Shared Memory promotion、Agreement／Case transition、API schema、provider readiness 或實際部署狀態；以上均回其 owner。它亦不把 `@Emorapy` 文字、charter 生效、fake test pass 或 provider receipt 單獨視為產品結果。

**最低完成條件：** mode、trigger、source、actor、authority、成功／拒絕／不明結果、跨模組政策、適用 AC、native handoff 及未決責任均已列出；待正式確認的 owner／事件仍明示為未確認，不以空白或歷史相容路由代替。

## 2026-11-06 採納增量：Direct Mention 說話者與常態可用

本節只承接 Alex 在正式啟用任務（原 EMORAPY 紀錄）確認的 Shared Direct Mention scope；不提升本文件其他 draft／未決範圍。2026-11-07該具名scope的實際部署／public啟用證據由05同一主源承接，本規格不複製一次性PASS或將其外推至Guide等能力。

- **AI-R10 說話者接續**：每筆合資格對話來源須能分辨兩位參與者與 AI，並識別當前提問者。此表示由 server 根據該 Room 的真實成員及訊息作者推導；client／訊息文字無權覆寫。不得把 AI 前文視為共同事實或另一位參與者的說法。
- **AI-R11 常態 admission**：正式啟用後，所有符合既有成員、有效 charter、用途、source-time、當前來源及 budget 條件的兩人 Room，均可使用已資格確認的 Direct Mention provider profile。不得把僅 QA Room、限時 single-use grant 或測後關閉視為公開交付。profile／qualification 不符、breaker open、來源失效或 budget denial 時保持 fail-closed；普通人類聊天獨立可用。
- 先前 profile 因失格而停止後，新的永久資格須由 operator 明確審核 evidence 並建立 successor，保留原失敗與停用紀錄；一般使用者請求、重試或改設定不得自行恢復資格。新 successor 仍受相同 Room 同意、來源、預算與發布檢查，不取得額外介入或資料使用權。
- **AI-AC-11**：A 連續兩則、B 一則、AI 回覆後由 A 或 B 再提問；輸入須保持穩定 speaker 對應，交換作者須改變 wire；回覆正確區分「我／對方／AI」，兩人可見且重載仍存在。不向 provider 傳送不必要的 participant UUID／私人資料。
- **AI-AC-12**：同一合資格 Room 可再次請求，第二個正常合資格 Room 亦可請求，且不依賴一小時測試窗口；exact replay 不新增 attempt。撤回、Human Only、非 participant、未知派送、失格 profile 仍依原 AC 拒絕或 hold。正常資格不是無限呼叫授權，既有 operational budget／rate limit 維持。
