# 模組與功能規格｜私人 Outcome 與同意後學習

> 文件身份：本文件擁有 owner-private completion report、Outcome、Private Learning proposal 及私人記憶決定語義，不把 activity completion、AI output 或局部 evidence 當成關係改善或共享已生效。

## 0. 文件身份與範圍

| 欄位 | 填寫 |
| --- | --- |
| 項目 | EMORAPY |
| 文件身份 | 草案；未有確認採納事件 |
| 文件類型 | 業務模組＋功能規格 |
| 適用 scope／版本／基線 | 每位 participant 的私人 follow-up；Outcome、skip、completion report、Learning proposal |
| 內容主源 | 本文件第 1–4 節；shared memory 提升由[共享關係記憶](共享關係記憶.md)擁有 |
| 維護者 | 待確認；owner 只決定自己的私人內容／proposal |
| Decision authority | owner 決定 Outcome 及 private learning；partner、AI、Plan 不代決 |
| 上游依據與唯一確認事件 | 產品骨架及適用 Plan／Outcome 決策；正式事件未交接 |
| 所屬模組／關聯 feature／scenario／flow | Outcome／Learning；F07；S06；[私人後續與共享記憶流程](../業務流程/私人後續與共享記憶流程.md) |
| 未決／阻塞 | Progressive participant eligibility、Case／participant paused 對私人 follow-up 的 route semantics、Outcome-derived shared memory、提醒／期限及跨 Case lineage 尚未裁定；本文件只固定 owner-private、source／version 及不自動共享的邊界。 |

## 1. 模組責任與概念

- 模組邊界：由 owner 取得 follow-up 入口開始，經 completion report、Outcome draft／submit／skip、Learning proposal、private memory decision，至撤回／失效／資料控制 handoff。
- 提供的業務結果：每人獨立的 Outcome、可不適用／不願回答／skip／unknown、owner-private Learning proposal；Outcome 是可選的，不是私人支持或中立結案的必要條件；不判定安全、責任、信任或關係修復。
- 不擁有的行為：Plan／Agreement 由[協議與修復計劃](協議與修復計劃.md)擁有；shared memory 由[共享關係記憶](共享關係記憶.md)擁有；safety 由[安全關注與共享中止](安全關注與共享中止.md)擁有。
- Actors：Outcome owner；AI 可草擬 private Learning；partner 不讀取原文、答案、分類或安全原因。
- 重要依賴：current Plan／Case、owner／version、completion report、source Outcome、private memory authority。

## 2. 業務模型與共用規則

| 規則／狀態 ID | 業務含義 | 適用 entity／actor／scope | 觸發條件 | 允許結果／合法 transition | 不變條件與禁止效果 | Normative owner |
| --- | --- | --- | --- | --- | --- | --- |
| OUT-R01 | Outcome、report、skip、Learning proposal 是不同私人物件 | owner、Case | follow-up／save／submit | 各自有版本／status／receipt | 一方不等待另一方；不改 shared Plan | 本文件 |
| OUT-R02 | owner 可不回答、標 unknown／not applicable 或 skip | Outcome | 表單決定 | draft／submitted／skipped／unknown | 不把不回答解讀為冷漠、逃避或關係結果 | 本文件 |
| OUT-R03 | Learning 只由 owner 明確要求且綁定 exact current Outcome | private Learning | generate／review | proposal → owner approved private memory | 普通 conversation／positive score／Plan completion 不自動生成 | 本文件 |
| OUT-R04 | AI proposal、private owner approval、Shared proposal source approval、target decision 分開 | proposal／memory | generate／approve／promote | 各 target 依自身決定生效 | AI 不批准、不讀 partner Outcome、不建立 shared effect；private approval 不代替 Shared source approval | 本文件 |
| OUT-R05 | save／submit／skip／receipt／current readback 分開 | Outcome／Learning | write／read／retry | unknown／stale／failed 可獨立呈現 | 不用舊 receipt 冒充 current state；保留原 actor、source、version、key 與內容，不自動重派未知操作 | 本文件 |
| OUT-R06 | source、owner、Case、version、current authority 每次使用重核 | outcome／proposal／memory | generate／use／withdraw | eligible／withheld／invalidated | 來源改變或撤回不沿用舊批准 | 本文件 |
| OUT-R07 | 私人 Outcome 不進 shared AI、Room 或 partner projection | owner-private content | read／compile／notify | 只向 owner 顯示 | 不因 `/memory`、通知、共同 Plan 或 AI 生成洩漏 | 本文件 |
| OUT-R08 | 已獲准且仍合資格的 owner-private Outcome／Learning follow-up 與 shared authority reduction 分開 | private follow-up、Relationship／Case lifecycle | Relationship pause／unlink、safety hold 或 Case closure | 私人 read／write 仍按自身 owner、用途、source／version、safety gate 判定 | 不因 shared access 被拒而刪除或封鎖私人 follow-up；不由此恢復 Room、Shared Memory 或 partner access；Case／participant paused 的 route semantics 仍須另核 | 本文件；DEC／evidence scope |
| OUT-R09 | Private Memory Registry 是 owner-relative 的 metadata 導航，不是歷史原文、撤回命令或 current-status 證明 | private memory／proposal、Registry、source review | owner 開啟 Registry、查看項目、進入可用的 exact source review | 可列出較舊項目的安全 metadata；只有 exact source、lineage、owner／Case 與 current reviewability 均可核對時才給 detail link | 較新 Outcome 不得冒充較舊項目的 source；`source_unverified`／source unavailable 不得顯示 raw text、撤回按鈕或「已停止」；receipt 不等於 current status，亦不等於 provider／backup deletion | 本文件；[API 請求與回應邊界](../../03-系統設計/API%20請求與回應邊界.md) |

### 2A. 跨模組產品政策

| Policy ID／標題 | 為何跨多個業務模組 | 適用 scope／資料或能力 | Central normative owner／reference | 本模組被委派的效果 | 需核對的 local consumer |
| --- | --- | --- | --- | --- | --- |
| OUT-P01 私人結果不等於共享結果 | Plan、Memory、Capsule、Safety 都可能被誤讀為共同 outcome | report／Outcome／Learning | 資料控制與 shared boundary | 只在 owner-private scope 使用；共享提升另需決定 | [共享關係記憶](共享關係記憶.md) |
| OUT-P02 exact source／version authority | Outcome、Learning、Capsule、Memory consumer 依賴不同來源 | source／lineage | [私人內容分享與共同證據](私人內容分享與共同證據.md) | source 改變即重新核對／失效 | [模型任務與 Provider 邊界](../../03-系統設計/模型任務與%20Provider%20邊界.md) |
| OUT-P03 safety signal 不自動建立 hold | Outcome、Learning、Safety 分屬不同結果 | signal／check／hold | [安全關注與共享中止](安全關注與共享中止.md) | withheld／private route；不把 error 當 hold | Safety consumer |
| OUT-P04 私人 follow-up 不隨 shared authority 一併消失 | Relationship pause／unlink、safety hold、closure 會降低 shared capability | already-permitted owner-private Outcome／Learning | [產品品質要求](../../01-產品需求/產品骨架.md#6-產品品質要求)及有界 evidence | 保留私人 owner gate；Shared Memory 仍獨立 fail closed | [資料控制與生命週期](資料控制與生命週期.md)、[共享關係記憶](共享關係記憶.md) |

### 2B. Follow-up 觸發與版本轉換

- Follow-up 不是結案必然副作用；只有適用的 activity／Plan 觸發和 current owner qualification 才建立或開放入口，否則如實顯示 `unavailable`。基線的有界路徑是 activity round 進入 `no_plan`／`cancelled` 後可 `available`；已有 `plan_active` 時，owner 先提交自己的 completion report 才可保存／提交 Outcome。Report 可選已完成、未完成、不確定或不願回答，不能要求聲稱 Plan 已完成。
- Completion report 與 Outcome 是不同的私人版本物件；Plan 取消只把仍等待 report 的相關 Outcome 轉為 `available`，不重開已 `skip` 或已 submitted 的記錄。co-design replacement 同樣只重置仍等待 report 的舊記錄，新 Plan 另建各自的 owner follow-up。
- 對已 submitted Outcome 再次 save（即使答案未改）會建立下一個 version 並回到 `draft`，清除當前提交時間／分類；相符 replay 不另建版本。Learning Generate 必須以當前 `submitted` Outcome 為 source，不能只靠舊提交或相同 version number。
- 現行 `private_outcome_v1` 的 owner-private 欄位範圍是 `feltHeard`、`accurateRepresentation`、`agreementRealistic`、`activityEffect`、`communicationBehavior`，另有可選 `privateReflection`、`shareableInsightDraft` 及 `privateSupportRequested`；這是 schema／範圍，不把任何答案解讀成共同事實、安全結論或自動 learning 授權。

**Progressive 資格的 current-source 邊界：** Outcome read／write／skip／completion report 目前共用 `readPrivateOutcomeUsing` 的 participant gate，要求 Case participant status 為 `ready`；但 progressive Room 的 Activity start／preference／confirmation 先經 Room authorization，而該 authorization 接受 `joined`、`preparing`、`ready`，並在 no-plan 或 Plan activation 時為兩位 participant 建立各自的 Outcome row。因此「activity 已建立 Outcome」與「owner 已可讀寫 Outcome」是兩個不同 claim；closure projection 已顯示入口也不能繞過 read model，非 `ready` 時 current route 會返回 `not_found`。這是實作與 progressive 業務方向的待裁定差異，不是本文件把 `ready` 提升為產品必要條件；在產品／權限 owner 及最小端到端 evidence 裁定前，不宣稱 progressive Outcome route 已完成。

**Case closure × completion report 的 current-source 邊界：** `readPrivateOutcomeUsing` 的 Case status 清單包含 `closed`、`declined`、`expired` 及 `withdrawn`；`reportCompletion` 在通過同一個 `ready` participant gate 後，另核對指定 Plan／round 仍為 `active` 及各自版本，但沒有獨立的 `Case = closed` 拒絕條件。因此現行 source 只支持「結案後仍可嘗試私人 read／report，實際結果取決於 participant、Plan／round 及 version checks」，不支持「結案必然凍結 completion report」或「結案必然保留 report」任何一方的產品結論。closure 的 `open_private_follow_up` 只是 navigation hint；是否允許、凍結或分流結案後 completion report，須由 Outcome／Closure owner 裁定並以 closed × ready × active-plan 的隔離 read／write／receipt matrix 驗證；本次未執行該 matrix。

**Private Learning 的 current route 邊界：** `GET /learning` 及 generate／edit／decision／withdraw routes 目前以 authenticated owner、Case、proposal／memory lineage 及 exact source／version 工作，不重用 Outcome read model 的 `caseParticipants.status = ready` gate；generate transaction 會鎖 Case／owner outcomes，再重核 exact `expectedOutcomeId`、version、`submitted`、insight 及 private task gates，read model 則按 owner／Case 的 current Outcome 對應 proposal／memory。這只是 implementation observation，不是「任何 owner 在任何 Case lifecycle 都可用」的產品政策；現有 evidence 未覆蓋非 participant、Case／participant `paused`、Relationship access ended 或 closure 後各 Learning route 的完整 read／write matrix。

**`latestRun` 的 source identity 邊界（implementation observation）：** `readPrivateLearningUsing` 目前只按 namespace／owner／Case，以 `createdAt DESC`、`id DESC` 選一筆 `privateLearningRuns`，沒有以 current Outcome ID／version 限定；回應欄位亦只保留 run ID、status、failureKind 及 retryable。`private-learning-latest-run-source-characterization.test.ts` 的 source 明確刻畫 Outcome A 產生 run 後，較新的 Outcome B（可有相同 version、不同 ID）的 `/learning` projection 仍可帶回 A 的 run；同一時間戳的多次 run 則按 UUID 排序，不代表 transaction commit 先後。因此 `latestRun` 只能作 owner／Case 範圍內的可回查 run metadata，不能作 current Outcome source、當前 safety state，或 A／B 歷史項目的 review／withdraw 證明；若未來要顯示 source-bound status，必須額外核對 exact source identity。這是 bounded source／test observation（本次未執行測試），不是已批准的產品語義或已證實事故。

### 2C. Learning 目標與 owner 控制

- `private memory` 只可由 owner 對 exact Learning proposal 作明確批准，並限於已說明的用途；owner 可以編輯、拒絕、延後、保留私人或離開。普通對話、正面答案、活動／Plan completion、沉默或 AI confidence 不自動建立 proposal、memory、badge、通知或共享效果。
- `case_limited_perspective`、`durable_shared_perspective`、`durable_shared_fact` 及 `durable_shared_agreement` 是不同 target；各自需要自己的 exact source、受眾、期限及人類決定。partner 沒有回應或單獨拒絕不建立 durable item；`dispute_and_store` 只保留帶爭議標籤的觀點，不是共同事實、接受或修復。
- Outcome-derived Learning 只可先產生 owner-private Shared draft，再由[共享關係記憶](共享關係記憶.md)處理 Shared source approval 及 target-specific decision。若私人文字本身要成為 shared evidence、實質前提、引用、爭議陳述或雙方決定，改走[私人內容分享與共同證據](私人內容分享與共同證據.md)的 Capsule 或中立替代，不以 Learning path 取代。
- Outcome source 改寫、撤回或失去資格時，相關 proposal、private memory 及 shared draft 必須按 exact dependency 重新核對或失效；一個 source receipt 不等於所有下游已完成失效，也不代表 provider／backup 已清除。
- 在已提交的 Outcome 上再次 save／submit，即使 source write 已確認，也不能用自動 downstream refresh 覆蓋未保存的 Learning／Shared wording。mounted view 保留草稿，dependent tools 維持 hidden／inert，明示 reload 可能遺失未保存內容；首次正常提交不因此新增 dependent reload hold。
- current source observation：Outcome 改寫在存在公開 shared proposal／item 時，可能觸發 shared-memory invalidation 及不含私人內容的 Room change event；payload 中性不等於沒有 timing side-channel。不得把 event 當作 partner 可得的私人操作證據；是否需抑制、延遲或另行去識別，仍由 privacy／Room owner 裁定。

### 2D. Outcome 可選性與私人支持入口

- 產品邊界上，Outcome 可選；私人支持及準確結案不應以提交 Outcome 作為必要條件。
- generic private support 與 Outcome follow-up 是不同入口：current closure read model 一直提供 `continue_privately`，但只在 owner 已有 Outcome 時提供 `open_private_follow_up`；Outcome read model 在沒有 Outcome 時返回 `unavailable`，且沒有 `request_private_support` action。
- 目前 read model 雖可在已有 Outcome 時列出 `request_private_support`，source 沒有同名 route 或獨立 command；`private-outcome.tsx` 只把 `privateSupportRequested` boolean 隨 Outcome `save／submit` 保存，checkbox 文案明確說這是私人偏好，不作 shared 或 safety finding。它不是 operator receipt、ticket、notification、SLA 或已履行的支持服務。故不能把「Outcome 可選」寫成 current 已提供完整的 Outcome-less support route，也不能把該 action label 當成交付證明；是否由 `continue_privately` 承接，或另設中立 support entry，仍須由產品／權限 owner 裁定並由 03／測試核對。

### 2E. Private Memory Registry 與歷史項目的撤回邊界

- Registry 只作 owner-relative、metadata-only 的 bounded read；它可顯示項目的安全 label、狀態、用途、受眾、期限及 source reference，不顯示 exact Outcome／Learning wording，也不提供 central mutation、export、deletion 或 model-input authority。
- 若較舊 Outcome A 已產生私人記憶，而最新 Outcome B 已取代 source，Registry 可保留 A 的 metadata，但不得把 B 的頁面或內容當成 A。只有 exact source、lineage、owner／Case、current authority 及 reviewability 全部通過時才提供 source review link；否則使用中性 `source_unverified`／`source review unavailable`，不能以空頁、B 的內容或推測補位。
- 現行 Learning projection 以 owner／Case 的最新 Outcome 組合 proposal／memory；因此 Registry 顯示 A 不代表 `/learning` 仍能重建 A，也不代表存在一個可由 UI 直接到達的 A-specific review／withdraw route。若未來需要該路徑，必須另定 exact historical source identity、權限、回讀與 cross-layer owner，不能由 Registry 自行發明。
- 私人撤回 command 必須凍結 exact owner、Case、memory item／version、source Outcome／version 及 idempotency key；成功 receipt 只證明該 command 已記錄。current readback 若返回 B、缺少 A、版本不符或無法核對，狀態保持 `unknown`／`recorded_unverified`，不得顯示「未來使用已停止」或自動改送另一個 item；withdraw 亦不等於帳戶刪除、provider cleanup 或 backup erasure。

來源身份與 claim ceiling：歷史私人 follow-up／completion report 的 bounded baseline，曾揭示跨 Case／下游權限、更新後 owner protection、重複派送與 Outcome identity／source switch 的限制。這些限制已在本文件相應規則及未知處承接；它們不是本次重跑或 hosted／provider 全鏈證據。

## 3. 功能規格

### F07-OUT-01 Completion report 與 Outcome

操作契約：owner 在適用 follow-up 入口可保存 report，之後按當前 Plan／Case／owner authority 建立或讀取自己的 Outcome；可 submit、skip、保留 draft 或不回答。保存不改 shared Plan。

**實作邊界：** save／submit request 目前只帶 `expectedOutcomeVersion`、prompt schema 和答案，沒有 Outcome ID；service 按 owner／Case 的最新 Outcome 再核版本。資料層對同一 namespace 的 `Plan／owner` 及 no-plan `round／owner` 有 partial unique constraint，因此同一來源通常只有一筆 Outcome；但同一 Case 仍可保留不同 Plan／round lineage，不能把這項 constraint 當成跨 lineage 的 exact identity。這不等於一般 write 已被 request 綁定到 client 當時讀到的 exact item；在多 lineage 或同版不同 source 的情況，需由 owner 裁定 exact ID contract 或 cardinality，再做 stale／replay／readback verification；不得把局部 mounted readback 當成 server transaction 已解決。

**Completion report 的另一個 identity boundary：** report request 只帶 `expectedOutcomeVersion`、`expectedPlanVersion`、`expectedReportVersion` 及 completion value；service 以 owner／Case／`sourcePlanId` 找 Outcome，receipt 的 `targetId` 則是 report ID，成功回傳的是 Outcome projection。現行 mounted page 以 generic `completion` command 處理回應，沒有像 save／submit 一樣凍結並核對 report／Outcome 的 receipt target、command type 與 resulting version，之後的 no-store readback 亦只核對一般 Outcome projection。這不是已證實寫錯對象，而是 report、Outcome 與回讀訊息的精確連續性仍為 `PARTIAL`；若同一 Case 發生不同 Plan／同版 Outcome replacement，須先由 owner 裁定 exact identity，再以隔離情境驗證。

| AC ID | 前提／actor／scope | 動作／事件 | 預期可觀察結果 | 必須不發生的副作用 |
| --- | --- | --- | --- | --- |
| OUT-AC-01 | owner 有 current follow-up qualification | save／submit／skip Outcome | 只向 owner 返回 current version／status | partner 不見答案、分類、時間或安全原因 |
| OUT-AC-02 | owner 未回答、skip、negative 或 unknown | 讀取 follow-up | 狀態如實保留；按產品目標不阻止適用私人支持或結案 | 不推斷逃避、責任、關係修復或完成度；不把 Outcome-less 專用入口當作 current 已驗證能力 |
| OUT-AC-03 | Case／participant／Outcome version 過時 | save／submit | stale／forbidden；owner 重讀後 explicit retry | 不覆寫另一筆同版本 item、不提交隱藏答案 |

### F07-OUT-02 Private Learning proposal

操作契約：owner 明確要求 Generate，server 要求 exact current Outcome ID／version、狀態與 insight 及 private task gates；AI 只產生可審閱 proposal，owner 可 edit／reject／approve、保留私人或離開。proposal 至少要讓 owner 能辨認 source、用途、預期 future effect、受眾／期限及撤回邊界。

| AC ID | 前提／actor／scope | 動作／事件 | 預期可觀察結果 | 必須不發生的副作用 |
| --- | --- | --- | --- | --- |
| OUT-AC-04 | exact Outcome submitted、source／owner／version current | Generate | private proposal 綁定 source／purpose／future effect | 普通聊天、正面答案或 Plan completion 不自動生成 |
| OUT-AC-05 | AI failure、invalid output、budget／safety block | 讀取 proposal | failure／withheld；Outcome 保留 | 不以 partial output 建 proposal、不擴 context、不啟動 shared hold |
| OUT-AC-06 | owner review proposal | edit／reject／approve | 只有 owner approved exact version 才可作 private memory | 不把 AI confidence 或 partner data 當批准 |

### F07-OUT-03 私人使用、撤回與 shared promotion handoff

操作契約：private memory 每次使用重核 owner、用途、source／version、期限及 current authority；已獲准的 owner-private Outcome／Learning follow-up 在 Relationship pause／unlink、safety hold 或 Case closure 下仍與 shared authority 分開判定，前提是其自身 owner／用途／source／safety gate 仍合資格。這不恢復 Room、Shared Memory 或 partner access。若需 shared target，owner 明確要求一個 exact current Learning proposal 後，轉交[共享關係記憶](共享關係記憶.md)建立 owner-private Shared draft；Shared source approval 與 target-specific human decision 另行核對。現行 service／read model 允許 private Learning `draft` 或 `approved` 作為該 draft source，但這個 runtime 形狀不等於產品已裁定 promotion 前是否必須先完成 private approval。若私人內容本身要成為 shared evidence、實質前提、引用、爭議陳述或雙方決定，則改走[私人內容分享與共同證據](私人內容分享與共同證據.md)的 Capsule 或中立替代，不把 raw Outcome 當作共享來源。

| AC ID | 前提／actor／scope | 動作／事件 | 預期可觀察結果 | 必須不發生的副作用 |
| --- | --- | --- | --- | --- |
| OUT-AC-07 | private Outcome／Learning approved 且 current；Relationship pause／unlink、safety hold 或 Case closure 降低 shared authority | owner-private read／write | 只要私人自身 gate 仍合資格，follow-up 維持 owner-private；shared section 可獨立 unavailable／withheld | 不因 shared denial 刪除或封鎖私人 follow-up；不恢復 Room／Shared AI／Shared Memory 或 partner access |
| OUT-AC-08 | source／Outcome version、owner 或 authority 失效 | read／use／withdraw | invalidated／withheld；需新 proposal／決定 | 不用舊 receipt 或相似文字恢復 |
| OUT-AC-09 | owner 明確要求 shared promotion，且 Learning proposal exact version current | 建立 shared proposal | 只建立指向 exact Learning source／target 的 owner-private Shared draft，等待 Shared source approval 及相關 target decision | 不以 private approval 或 Shared draft 代替 partner／target 決定；不暴露 raw Outcome，不自動建立 Capsule 或 substantive evidence |
| OUT-AC-10 | Case／participant `paused` 狀態存在但其 public command／owner 未確認 | read／write follow-up | 保留 `unknown`／needs verification；不得從 Relationship pause 的既有結果推論同一私人效果 | 不把 fixture／resolver state 當成已批准路徑，也不因未知而宣稱已刪除私人資料 |

### F07-OUT-04 Registry 導航與歷史項目回讀

操作契約：owner 可在 Registry 查看安全 metadata；進入 source review 前，client 只能使用 server 提供的 exact `detailHref`，不得自行由 item ID 組 URL。撤回操作回到 private Learning 的 exact item／version contract；Registry 本身沒有 command authority。

| AC ID | 前提／actor／scope | 動作／事件 | 預期可觀察結果 | 必須不發生的副作用 |
| --- | --- | --- | --- | --- |
| OUT-AC-11 | owner 讀取 Registry；較舊 source A 與較新 source B 並存 | 讀取／翻頁／開啟 row | row 只顯示 A 的 metadata；若 A 不能 exact review，顯示 source unavailable 且無 detail link | 不把 B 顯示成 A、不返回 raw text、不因 unavailable 當成集合為空或已刪除 |
| OUT-AC-12 | owner 對 exact current memory item 發出撤回；receipt／readback 可能遺失或指向較新 projection | submit／retry／readback | 僅 exact receipt 加 exact item／source／version readback 才可顯示成功；否則 `unknown`／`recorded_unverified`，retry 使用同一 frozen request | 不自動改撤另一個 item、不把 receipt 當永久權限、不聲稱 provider／backup 已清除 |

## 4. 局部品質與 transition

- 品質門檻：沿用產品骨架 Q01（owner isolation）、Q02（private boundary）、Q03（lineage）、Q04（unknown／retry）及 Q08（可不回答／退出）。
- Outcome → Learning proposal → private memory（若 owner approve）及／或 owner-private Shared proposal → Shared source approval → optional target-specific Shared Memory decision 是分開 transition；不把活動完成或 AI output 當成自動提升，也不把 Shared Memory promotion 當成私人內容本身的 Capsule 替代。
- 已獲准的 owner-private follow-up 與 Relationship pause／unlink、safety hold、closure 分離是產品邊界；Case／participant paused 的 route semantics、reminders、due time、cross-case lineage、progressive qualification 與跨頁恢復仍未決。未決不改變 Outcome 不向 partner／Room／shared AI 自動暴露的 boundary。
- API、provider、migration、rollback 與 pass/fail 回 03／05；本文件不記錄實際測試結果。

## 5. 設計／native handoff references

| 技術設計／交接條目 | 用途 | 業務規則 |
| --- | --- | --- |
| [Outcome service](../../../src/server/domain/outcomes/outcome-service.ts) | Outcome save／submit／skip／version | OUT-R01、OUT-R02、OUT-R05 |
| [Outcome follow-up](../../../src/server/domain/outcomes/outcome-follow-up.ts) | follow-up／completion report qualification | OUT-R01 |
| [Private Learning service](../../../src/server/domain/memory/private-learning-service.ts) | exact Outcome source、proposal、withdraw／receipt | OUT-R03–R06 |
| [Private Outcome／Learning API boundary](../../03-系統設計/API%20請求與回應邊界.md#route-family-contract-摘要) | request、version、recovery、actor | OUT-R05、OUT-AC-01–09 |
| [API-17 Context Registry／Private Memory historical review](../../03-系統設計/API%20請求與回應邊界.md) | Registry metadata、exact detailHref、historical source／withdraw readback | OUT-R09、OUT-AC-11–12 |
| [Outcome integration tests](../../../tests/integration/outcome-service.test.ts) | owner／version／skip 局部 evidence | OUT-AC-01–03 |
| [Private Learning tests](../../../tests/integration/private-learning-service.test.ts) | exact source、proposal、withdraw／race 局部 evidence | OUT-AC-04–09 |
| [共享關係記憶](共享關係記憶.md) | shared promotion target／decision handoff | OUT-AC-09 |

Native source 只證明局部當前行為；本次未執行 provider、browser、mixed-version 或 hosted 全鏈驗證。

## 6. 先自答、邊界與最低完成

- 這是 owner-private Outcome／Learning 模組，含 report／Outcome、proposal、private use／promotion handoff；不是 Plan completion、shared memory 或 safety hold。
- 唯一共用 owner 是 owner isolation、exact source／version、private decision 與 future-use 語義；技術 request 回 03。
- actor 是 owner；AI、partner、Plan、provider 不代替私人決定。
- OUT-AC-01–12 覆蓋 private save、skip、Learning、lifecycle independence、failure、withdraw、promotion、Registry 歷史回讀與禁止副作用；pass/fail 回 05。
- 正式語義是第 1–4 節；source／test 僅作 handoff；未決已集中記錄。

**邊界：** Outcome 不證明關係結果；Learning proposal 不等於 memory；private approval 不等於 shared consent；shared authority reduction 不等於 private follow-up deletion；safety signal 不等於 hold。

**最低完成條件：** owner、follow-up、Outcome／Learning transition、source／version、privacy、unknown recovery、promotion handoff、native source 與未決責任均已列出。
