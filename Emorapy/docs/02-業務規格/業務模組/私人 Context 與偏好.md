# 模組與功能規格｜私人 Context 與偏好

> 文件身份：本文件擁有 owner-private Personal Context（C1）偏好及其 future-use 語義，不把設定存在、AI output 或局部畫面當成已啟用或全鏈驗證。

## 0. 文件身份與範圍

| 欄位 | 填寫 |
| --- | --- |
| 項目 | EMORAPY |
| 文件身份 | 草案；未有確認採納事件 |
| 文件類型 | 業務模組＋功能規格 |
| 適用 scope／版本／基線 | owner-private Companion；C1 五類低敏呈現偏好；C2 Interview 仍 default-off／未定案 |
| 內容主源 | 本文件第 1–4 節；private AI source／dispatch 由[私人對話與 AI 協助](私人對話與%20AI%20協助.md)及 03 層擁有 |
| 維護者 | 待確認；owner 控制自己的偏好 |
| Decision authority | owner 明確建立／修改／撤回／重新啟用；AI 不代決 |
| 上游依據與唯一確認事件 | 產品骨架、C1 決策及適用 privacy policy；正式事件未交接 |
| 所屬模組／關聯 feature／scenario／flow | Personal Context；F02；S01；S01 由本模組直接承接；future-use／data request 只作必要時的[資料控制與人工請求流程](../業務流程/資料控制與人工請求流程.md) handoff |
| 未決／阻塞 | effect disclosure、C2 Interview、mounted concurrency、Personal Context query 是否拒絕或忽略 caller-controlled 參數，以及 replay 權限檢查先後仍未裁定；跨 reload recovery 亦未完成交接。 |

## 1. 模組責任與概念

- 模組邊界：由 owner 讀取五類 C1 偏好開始，經 create／update／withdraw／re-enable，至 future private response compile 或 data-control handoff。
- 提供的業務結果：回覆長度、直接程度、節奏、提問風格、支援順序五類 owner-selected presentation preference。
- 不擁有的行為：私人 message／AI source 由[私人對話與 AI 協助](私人對話與%20AI%20協助.md)擁有；Learning／memory 由[私人 Outcome 與同意後學習](私人%20Outcome%20與同意後學習.md)擁有；shared Room 沒有 C1 自動使用權。
- Actors：preference owner；AI 可按當前權限讀取呈現設定；partner／Room／provider 不得讀取 owner preference。
- 重要依賴：current principal、owner、category／value、item version、future-use authority、private model task。

## 2. 業務模型與共用規則

| 規則／狀態 ID | 業務含義 | 適用 entity／actor／scope | 觸發條件 | 允許結果／合法 transition | 不變條件與禁止效果 | Normative owner |
| --- | --- | --- | --- | --- | --- | --- |
| PREF-R01 | C1 只有五類低敏呈現偏好 | owner、category | create／update | 每 owner 每 category 一項 active／withdrawn | 不接受自由文字理由或伴侶主張作自動偏好 | 本文件 |
| PREF-R02 | 偏好只改變指定 private response presentation | private AI output | compile／use | 當前偏好可限制適用 presentation | 不改結論、權限、safety、source、shared AI 或責任 | 本文件 |
| PREF-R03 | active／withdrawn／version 是不同狀態 | preference item | save／withdraw／re-enable | 新版本按 owner 決定生效 | 舊版本不回流；時間流逝不自動到期 | 本文件 |
| PREF-R04 | 未設定不等於推斷偏好 | owner、task | read／compile | 無偏好時使用產品中性 default | 不以缺值、沉默、使用習慣推斷心理資料 | 本文件 |
| PREF-R05 | future-use withdrawal 限制後續 compile，不等於 delete | preference、derived output | owner withdraw／data request | 新 task 不使用舊 version；已顯示歷史按各自規則 | 不宣稱 database／backup／provider copy 已刪除 | 本文件 |
| PREF-R06 | preference read／write 的 receipt 與 current state 分開 | command、readback | stale／unknown／retry | 中立 unknown／stale；explicit recovery | 不覆寫另一 owner；單一 category 的 unknown／race 只 hold 該 item，不擴散改動其他 category；不以舊 receipt 授權新 use | 本文件 |
| PREF-R07 | Personal Context list 是 caller 的 owner-scoped current set，不是 caller 自選 projection | owner、C1 item、private task | GET／compile | 只返回該 owner／namespace 的固定欄位；缺值在 compile 時使用中性 default | 不接受 query／client 欄位擴大 owner、category 或用途範圍；invalid query 的 reject／ignore 方式回 03 | 本文件＋03 API |

### 2A. 跨模組產品政策

| Policy ID／標題 | 為何跨多個業務模組 | 適用 scope／資料或能力 | Central normative owner／reference | 本模組被委派的效果 | 需核對的 local consumer |
| --- | --- | --- | --- | --- | --- |
| PREF-P01 私人 metadata 隔離 | Private Conversation、Learning、analytics 可能接觸偏好 | preference existence／value／use | 資料控制與 privacy policy | 只向 owner／適用 private task 提供 | [可觀察性、稽核與隱私](../../03-系統設計/可觀察性、稽核與隱私.md) |
| PREF-P02 presentation 不擴 authority | AI、Room、Safety、Plan 不應把 style 當 policy | output rendering | 產品骨架 Q02 | 只改表達，不改語義／權限 | [私人對話 Context 與執行](../../03-系統設計/私人對話%20Context%20與執行.md) |

### 2A-1. C1 value set（目前產品範圍）

| Category | 允許值 |
| --- | --- |
| `response_length` | `concise`、`balanced`、`detailed` |
| `directness` | `gentle`、`balanced`、`direct` |
| `pacing` | `one_step_at_a_time`、`standard`、`space_before_suggestions` |
| `question_style` | `exploratory`、`practical`、`mixed` |
| `support_mode` | `listen_first`、`clarify_first`、`options_first` |

這些值只限制 Private Companion 的 response presentation；缺少某類時使用中性 default，不把值或缺值解讀成心理、責任、安全或關係資料。

### 2B. 延後 Interview 與推斷限制

- C1 偏好、`/memory` registry metadata 或 owner 曾查看設定，均不自動授權模型讀取、提取或建立 durable memory；Learning／memory 另由其 owner 控制。
- C2 若日後獲批准，只可由 server 設定每次目的，一次一題、最多六題／六個獨立 proposal，且每個 objective 最多一項；提供提問原因，並允許 owner 跳過、暫停、停止或改用手動輸入。只有 owner 明確選擇 review 的結果才可形成 provisional proposal；未 review 前沒有持久個人化或 shared effect。
- 提取只可使用當前有效且由 owner 撰寫的 Interview message 作證據；AI 問題可作 context 但不是 source。每個 objective 最多一項 proposal，任一來源或輸出不合規時整批 withheld。文化、教育、語言或家庭背景即使日後獲准作 owner-private personalization，也不可直接推斷意圖、性格、責任、安全狀態或關係行為。

## 3. 功能規格

### F02-PREF-01 C1 建立／更新

操作契約：owner 選擇 category／value，先看 effect／purpose／duration，再明確 Save and use；server 綁定 owner、category、version，不接受 caller 指定其他 owner／purpose。

| AC ID | 前提／actor／scope | 動作／事件 | 預期可觀察結果 | 必須不發生的副作用 |
| --- | --- | --- | --- | --- |
| PREF-AC-01 | owner authenticated；value 屬合法 category | create／update | current preference readback 只向 owner 返回 | 不觸發 AI、Room event、partner notification 或 shared consent |
| PREF-AC-02 | category／value／owner／version invalid | save | schema／forbidden／stale；current state 保持 | 不建立重複 item、不跨 category 覆寫 |

### F02-PREF-02 Withdraw／re-enable 與 future use

操作契約：owner 可 withdraw active，或對 withdrawn item 明確 re-enable；下一次 private compile 重新核對 current version。撤回不刪歷史，不自動改變 private thread／memory／Room。

當前 native boundary：`personal-context-service` 的 `withdraw` 會把 item 的 `currentStatus` 改為 `withdrawn`，但不增加 `currentVersion`；`correct`／`reactivate` 才建立下一個 version。故產品及 consumer 必須分開核對 status、version、receipt 與 future eligibility，不能以 version 沒有增加推定撤回未生效，也不能只以 receipt 推定目前可用。

若首次 compile 讀取失敗，普通 Private Conversation 使用固定的 neutral delivery policy，不因失敗擴大來源或自動重派；若已使用的 preference 在 dispatch／publish 前失去 current authority，結果 withheld，必須重新核權。

| AC ID | 前提／actor／scope | 動作／事件 | 預期可觀察結果 | 必須不發生的副作用 |
| --- | --- | --- | --- | --- |
| PREF-AC-03 | active preference | withdraw | future eligibility 移除，歷史狀態可按權限讀取 | 不宣稱已刪 provider／backup copy |
| PREF-AC-04 | withdrawn item；owner 明確 re-enable | re-enable | 建立新 effective version；按新決定使用 | 不復活舊版本依賴、不擴大用途 |
| PREF-AC-05 | preference change 與 AI run race | publish | 失去 authority 的 output withheld／重新核權 | 不把事後撤回改稱從未使用 |

### F02-PREF-03 C2 Interview（條件式）

目前不把 C2 當 current capability。若日後批准，必須 voluntary、可跳過／暫停／停止、一次一題、最多六題、由 owner review exact proposals；未經 owner confirm 不得產生 future effect 或 shared use。

| AC ID | 前提／actor／scope | 動作／事件 | 預期可觀察結果 | 必須不發生的副作用 |
| --- | --- | --- | --- | --- |
| PREF-AC-06 | C2 未啟用或 owner 未選擇 review | 嘗試 interview／extract | unavailable／不建立 proposal | 不因 C1 或 private chat 自動抽取 |

## 4. 局部品質與 transition

- 品質門檻：沿用產品骨架 Q01（owner isolation）、Q02（用途限定）、Q03（version trace）、Q04（unknown）及 Q08（可退出）。
- preference → private compile 是 future-use transition；不等於 memory、Room consent 或 shared AI authority。
- C2 Interview、effect disclosure、query contract、replay 權限次序及跨 reload recovery 仍未決。query 與 replay 是不同問題：current GET 不採用 caller-controlled `include`／`owner` projection；至於無效 query 應 reject 還是 ignore、以及 replay 應先核 current item authority 還是先比對同 actor 的 receipt fingerprint，均未由本文件自行裁定；任何選擇都必須保留 owner scope、neutral mismatch 及 fail-closed 邊界。

## 5. 設計／native handoff references

| 技術設計／交接條目 | 用途 | 業務規則 |
| --- | --- | --- |
| [Personal Context contract](../../../src/shared/contracts/personal-context.ts) | category／value schema | PREF-R01、PREF-R02 |
| [Personal Context route](../../../src/app/api/private/context/route.ts) | owner read／write boundary | PREF-R03、PREF-R06 |
| [Personal Context service](../../../src/server/domain/personal-context/personal-context-service.ts) | version／withdraw／re-enable | PREF-R03–R06 |
| [Private Context 與執行](../../03-系統設計/私人對話%20Context%20與執行.md) | compile／future-use／source recheck | PREF-R02、PREF-R05 |
| [Personal Context tests](../../../tests/integration/personal-context-service.test.ts) | owner／category／version 局部 evidence | PREF-AC-01–05 |
| [Personal Context conversation tests](../../../tests/integration/personal-context-conversation.test.ts) | neutral fallback、New Conversation、memory lane failure 及 withdrawal race 的局部 evidence | PREF-R02、PREF-R05、PREF-AC-03–05 |

Native source 只證明局部當前行為；本次未執行 browser、provider、mixed-version 或 hosted 驗證。

## 6. 先自答、邊界與最低完成

- 這是 C1 private presentation preference 模組；不是 private message、Learning、shared AI 或 C2 Interview 的 current owner。
- 唯一共用 owner 是 category、value、owner、version、future-use 語義；技術 schema 回 03。
- actor 是 owner；AI、partner、provider 不代決。
- PREF-AC-01–06 覆蓋建立、版本、撤回、重啟、race 及 C2 boundary；pass/fail 回 05。

**邊界：** preference 只改呈現；沒有偏好不代表心理狀態；withdraw 不等於 delete；C1 不授權 shared use。

**最低完成條件：** category／value、owner、用途、version、future-use、privacy、unknown、native source 與未決責任均已列出。
