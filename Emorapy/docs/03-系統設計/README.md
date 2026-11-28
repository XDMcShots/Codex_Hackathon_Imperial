# 03 系統設計

本層承接技術架構、API／event、資料／UI 表示、身份／權限 enforcement、模型／provider、runtime、可觀察性及 recovery 邊界；不承接產品含義、業務資格或一次工作的結果。

## Personal Agent 技術入口

本複本承接固定版本的 OpenClaw conversation core，由應用的 Personal adapter 接入。應用保存對話原文並決定帳戶擁有權、來源使用範圍和回覆發布。Runtime 由合資格的 checkpoint 和近期訊息組裝 Context，管理 Compaction、歷史讀取工具與模型回合。私人 Memory 的使用資格及撤回由應用控制。

| 要查的內容 | 主要文件 |
| --- | --- |
| Personal 路由、身分、輸入、錯誤和回應 | [API 清單與請求回應契約](API%20請求與回應邊界.md#personal-api-現有路由) |
| 共用 Harness、原文存取、模型請求組裝及儲存責任 | [Runtime 架構](對話Runtime目標架構與工程基線.md) |
| 回合與停止狀態、權限、發布及恢復 | [Runtime 契約](對話Runtime契約與狀態機.md) |
| Context、Compaction、私人 Memory 與 Personal 接駁 | [分層 Context 設計](對話Context、Compaction與分層Memory方案.md) · [私人對話執行](私人對話%20Context%20與執行.md) · [Memory 資料與權限](Living%20Memory%20資料與權限邊界.md) |
| 技術來源與設定 | [Personal Runtime host](../../src/server/domain/private/private-runtime-turn-host.ts) · [上游來源紀錄](../../src/server/ai/conversation-runtime/upstream-v2/provenance.json) · [設定、依賴與可用性](設定、依賴與可用性.md) |

下列原有設計與工作包名稱提供 EMORAPY 的歷史脈絡。Shared、舊介面和舊產品政策的適用範圍由新產品規格決定。現有實作以路由、Runtime source、schema 和測試核對。

## 目錄邊界

- [系統設計草稿](系統設計草稿.md)是 framework 固定入口及本層技術 owner map；不複製各設計文件的完整契約。
- 本層具名文件按技術責任拆分；同一 scope／baseline 的精確表示只設一個主要 owner。
- 已由 native source 承接的欄位或 schema 只保留有用途的 handoff、相容性和語義入口；source 存在不等於契約已交接、部署或驗證。

## 來源與未決邊界

本層以 02 的業務／產品語義、決策、code／schema／tests 及有日期 evidence 作技術分析輸入；任何一方都可能過時、出錯或只覆蓋局部 scope。文件只把已能判斷的技術 boundary 寫成結論；route、native handoff、runtime、provider、hosted 或 mixed-version 證據不足時，保留 `unknown`／`pending` 並記錄對應的技術來源，不用文件存在或 code 一致性代替確認。

## 技術責任入口

下表按責任導向既有 owner，只作入口，不複製各文件的第二份契約。

| 技術機制範圍 | 主要 owner | 現況邊界 |
| --- | --- | --- |
| Notifications、action delivery、safe transitions | 02 [入口、導覽與通知](../02-業務規格/業務模組/入口、導覽與通知.md)；03 [邀請發送與決定](邀請發送與決定.md)、[資料提交與 Room 即時事件](資料提交與%20Room%20即時事件.md)、[前端呈現與互動契約](前端呈現與互動契約.md) | in-product／neutral path 有界；external delivery、scheduler、hosted 未證明 |
| Error、empty、unavailable、stale、partial、recovery presentation | [API 請求與回應邊界](API%20請求與回應邊界.md)＋[前端呈現與互動契約](前端呈現與互動契約.md) | envelope、狀態優先序及 `delivery_unknown` 邊界已整理；所有 route mapping 未逐條核驗 |
| Disclosure、terminology、help、support、recourse | 01 [產品術語與介面名稱](../01-產品需求/產品術語與介面名稱.md)；02 [說明、求助與技術回饋](../02-業務規格/業務模組/說明、求助與技術回饋.md)；03 Frontend | external contact 不等於 ticket／fulfilment；法律、safety、support result 未宣稱完成 |
| Locale、time、content variants | 01 產品 owner；03 [前端呈現與互動契約](前端呈現與互動契約.md)、[設定、依賴與可用性](設定、依賴與可用性.md) | current product locale／多語能力未啟用；authority time 與 viewer time 分開 |
| Attachments、media、export | 01 [產品骨架](../01-產品需求/產品骨架.md) non-goals；02 [資料控制與生命週期](../02-業務規格/業務模組/資料控制與生命週期.md)；03 [資料履行的技術邊界](資料履行的技術邊界.md) | 首版不承諾上載／語音／圖片／文件／廣泛 export；future activation 需另有 lifecycle、storage、provider、驗證 gate |
| Reference data、cache、freshness、feature flags | [設定、依賴與可用性](設定、依賴與可用性.md)；具體 domain freshness 回各資料 owner | cache 不創造 consent／safety／AI authority；現場設定及完整 catalog 未核驗 |
| Brand、assets、accessibility、responsive、frontend composition | [前端呈現與互動契約](前端呈現與互動契約.md)；產品方向回 01 | native source 及局部 evidence 可查；跨畫面、browser、device、hosted 未完成 |
| Policy、consent、Decision Core、shared compiler | 02 私人內容／Shared AI／Shared Memory owners；03 [共享記憶提案與決定](共享記憶提案與決定.md)、Context owners | exact source／version／actor gate 已分層；不把 proposal、compiler 或 flag 當成 activation |
| Safety isolation、hold、escalation boundary | 02 [安全關注與共享中止](../02-業務規格/業務模組/安全關注與共享中止.md)；03 API／[系統結構與信任邊界](系統結構與信任邊界.md)／Settings | product safety boundary 已定；provider、operator、emergency、hosted 行為未證明 |
| Data lifecycle、retention、deletion、backup、export | 02 [資料控制與生命週期](../02-業務規格/業務模組/資料控制與生命週期.md)；03 [資料履行的技術邊界](資料履行的技術邊界.md)、[可觀察性、稽核與隱私](可觀察性、稽核與隱私.md) | source-specific control 已整理；account-wide、provider／backup、legal fulfilment 未交接 |
| State writes、concurrency、idempotency、realtime、background delivery | [資料提交與 Room 即時事件](資料提交與%20Room%20即時事件.md)；API／domain owners | transaction／receipt／event／unknown 規則已集中；不宣稱 exactly-once、全 worker recovery 或 mixed-version safety |
| Model、provider、external service、credential、continuity | [模型任務與 Provider 邊界](模型任務與%20Provider%20邊界.md)、[私人對話 Context 與執行](私人對話%20Context%20與執行.md)、[共享對話 Context 與派送](共享對話%20Context%20與派送.md)、Settings | provider input／output、source-time、recovery 分開；現場 credential、hosted、長期 continuity 未驗證 |
| Domain data、schema、state transition、API／command／event | [關係、個案與 Room 資料邊界](關係、個案與%20Room%20資料邊界.md)、[API 請求與回應邊界](API%20請求與回應邊界.md)及各 native owner | schema／source 存在不等於 migration、runtime 或 current product contract 已完成 |

## 閱讀及回寫順序

產品資格及規則由新項目的[業務規格](../02-業務規格/README.md)定義。技術實作或介面改動回寫相關設計文件。

本層文件中的「基線」「source inspection」「未執行」只限制其 claim scope，不是 dated evidence 的主源。若 code、契約、tests、hosted 或 provider 狀態互相衝突，保留適用基線、推論和未知；驗證結果應附上實際來源、環境及涵蓋範圍。
