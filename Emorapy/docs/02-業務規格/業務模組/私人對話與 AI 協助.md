# 模組與功能規格｜私人對話與 AI 協助

> Current-turn引用／withheld具名修復的採納與2026-11-07 Production證據回05專項主源（原 EMORAPY 紀錄）。本規格不複製run結果，也不將該交付當成Personal歷史選取、所有lifecycle或完整Agent能力已完成。

> 文件身份：本文件擁有 owner-private thread、human message、私人 AI 回覆及 conversation controls 的產品語義，不把 fake／局部 test 或 source inspection 當成已部署證據。

## 0. 文件身份與範圍

| 欄位 | 填寫 |
| --- | --- |
| 項目 | EMORAPY |
| 文件身份 | 草案；未有確認採納事件 |
| 文件類型 | 業務模組＋功能規格 |
| 適用 scope／版本／基線 | 已認證 owner 的私人 thread；不要求 Relationship 或 Case |
| 內容主源 | 本文件第 1–4 節；Case 私人準備由[私人個案準備與結構化整理](私人個案準備與結構化整理.md)擁有 |
| 維護者 | 待確認；產品／業務 owner 擁有私人對話語義 |
| Decision authority | owner 決定自己的訊息、continuity 與 future-use；產品政策沿用[產品骨架](../../01-產品需求/產品骨架.md) |
| 上游依據與唯一確認事件 | 產品骨架及適用私人對話決策；本次未完成正式事件交接 |
| 所屬模組／關聯 feature／scenario／flow | Private Companion；F02；S01；S01 由本模組直接承接；若 owner-private 準備明確進入 Case，後續才接[共同對話與後續流程](../業務流程/共同對話與後續流程.md) |
| 未決／阻塞 | lifecycle flags、較長 continuity、撤回後首次呈現及 mounted recovery 範圍尚未完成交接；本文件仍固定 Continue／New／Current Conversation Only／Reset／Archive／Reopen／withdraw／Delete 的不同效果。 |

## 1. 模組責任與概念

- 模組邊界：由 owner 取得私人 thread 開始，經 human message 保存、可分開確認的普通 AI conversation run、明確的 Reflection task、結果讀回與 owner controls，至 archive／reset／future-use 限制或 delete handoff。
- 提供的業務結果：owner-only thread、普通 human conversation、明確 AI 回覆、受限 context mode、可理解的 failure／unknown 狀態。
- 不擁有的行為：Case-specific preparation 由[私人個案準備與結構化整理](私人個案準備與結構化整理.md)擁有；私人 memory／preference 由[私人 Context 與偏好](私人%20Context%20與偏好.md)擁有；分享／刪除由相關模組擁有。
- Actors：thread owner；AI 是受限服務；partner、Room、provider 不取得 owner-private authority。
- 重要依賴：current principal/session、thread owner、message／thread version、source-time、model task／budget／safety。

## 2. 業務模型與共用規則

| 規則／狀態 ID | 業務含義 | 適用 entity／actor／scope | 觸發條件 | 允許結果／合法 transition | 不變條件與禁止效果 | Normative owner |
| --- | --- | --- | --- | --- | --- | --- |
| PRI-R01 | 私人 thread、message、AI result 只屬 owner 當前 scope | owner、thread、message | authenticated read／write | owner 可讀寫自己的資料 | Relationship、Case ID、URL、client user ID 不授權另一人 | 本文件 |
| PRI-R02 | human message 保存、AI dispatch、provider result、display 是不同結果 | message、model run、reply | send 或 AI request | 各階段可成功、failed、withheld、unknown | AI 失敗不刪 human message；保存不表示 AI 已完成 | 本文件 |
| PRI-R03 | 普通 conversation 與明確 Reflection／structured task 分開 | human message、task | human send 建立普通 conversation run intent；owner 另行明確選擇 Reflection | 各自使用其目的、來源與 schema | 普通 send 不自動建立長期記憶、分享或 Reflection；保存、run、回覆仍分開確認 | 本文件 |
| PRI-R04 | 每個 AI task 只使用當前獲准 owner-private source | private message、memory、context | source selection／dispatch／publication | exact source、purpose、scope、版本可追溯 | Room、partner-private、shared source 不因可見而自動可用 | 本文件 |
| PRI-R05 | `delivery_unknown` 不表示未派送；不能自動以新 key 重派 | model run、receipt | timeout／transport ambiguous | 中立未確認／受限恢復 | 不因換 key、reload 或 timeout 推定 provider 未處理 | 本文件 |
| PRI-R06 | continuity controls 不等於 delete | thread、segment、epoch | new／archive／reset／reopen | 新 segment／epoch 或 archived readback | reset／archive 不刪 transcript、不撤回獨立 memory、不擴大授權 | 本文件 |
| PRI-R07 | AI 可協助但不能診斷、裁判、強迫披露或代 owner 決定 | AI output | output validation | owner 可閱讀、忽略、更正或不採用 | 不把推測的伴侶意圖、信心或重述升格為事實 | 本文件 |
| PRI-R08 | future-use withdrawal 只停止日後模型使用；已 committed output 與首次呈現是不同事件 | source、AI result、owner readback | owner request withdrawal | source 進入 `withdrawn`；已 committed output 不因撤回自動物理刪除；撤回後首次呈現仍需明確展示政策 | 不把 output 留存、可讀與 owner 已看過混作一件事 | 本文件 |
| PRI-R09 | 普通 AI 回覆必須綁定本次 owner 的確切人類訊息 | current source、model request／reply | acknowledge／clarify／explore／draft | server 提供 exact current source／version，模型在 `sourceIds` 引用它，再經原有發布 gate | 不以歷史末項猜當前訊息；不替任意 output 補引用；草稿引用只表示回應請求，不將建議變成事實。Safety 仍走原有例外及權限檢查 | 本文件 |

共用 owner／source／result 語義只在本文件定義；session、message transaction、model input、provider 與 readback 回[私人對話 Context 與執行](../../03-系統設計/私人對話%20Context%20與執行.md)、[對話訊息寫入與確認](../../03-系統設計/對話訊息寫入與確認.md)。

### 2A. 跨模組產品政策

| Policy ID／標題 | 為何跨多個業務模組 | 適用 scope／資料或能力 | Central normative owner／reference | 本模組被委派的效果 | 需核對的 local consumer |
| --- | --- | --- | --- | --- | --- |
| PRI-P01 私人資料最小使用 | 私人對話、Reflection、Context、Learning 可能重用 owner data | owner-private source | 資料控制政策；正式 owner 待交接 | 只在明確 task purpose／source authority 下使用 | [資料控制與生命週期](資料控制與生命週期.md) |
| PRI-P02 結果不明與恢復 | message、AI、lifecycle command 均可能部分提交 | write／dispatch／readback | 全局 Q03/Q04 | receipt、current state、draft 分開；recovery 必須 explicit | [API 請求與回應邊界](../../03-系統設計/API%20請求與回應邊界.md) |
| PRI-P03 私人 AI 不建立共享 authority | Case、Capsule、Room、Memory 可能被 AI 結果誤用 | AI output | Shared boundary policy | output 只供 owner，不能自動分享或改 shared state | [共享 AI 授權與介入](共享%20AI%20授權與介入.md) |

### 2B. 來源透明與身份切換

- 私人 AI 回覆應讓 owner 知道所用的具名來源類別；若實際使用 owner 已批准的 confirmed private memory，可在該 owner 的回覆提供可展開的 `Used remembered context`，只列精確文字與 claim type，不展示 hidden chain-of-thought，也不得投影到 partner、Room、notification 或 shared artifact。未使用時不製造空泛的記憶提示。
- Session 到期、身份切換或 current principal 不符時，停止未授權的 read／write／publish；前一 owner 的 draft、cache、thread 或 private source 不得交給新 owner。這是每次 request 的 authority boundary，不以一次本地 readback 宣稱所有 mixed-version 或跨 reload 情況均已保護。
- 歷史私人訊息與 request-time identity 的局部檢查，只作 source identity；本文件不把未重跑的 source inspection 寫成跨 reload、mixed-version 或 hosted proof。

### 2C. Conversation lifecycle 的精確效果

- `Continue` 只延續當前 thread／context mode；`New Conversation` 建立新的 active thread 並 archive 原 thread，不帶入舊 thread 的 opaque continuity，但 owner 已批准且目的合資格的 confirmed memory／Personal Context 仍可按獨立 source policy 重新編譯。`Archive` 停止新訊息／自動模型使用但不等於 delete；`Reopen` 產生新的 segment／continuity epoch，不把舊 segment 重新變成 current eligible source。
- `Current Conversation Only` 是 exact-only segment：排除過往 segment transcript、confirmed memory、Personal Context、shared references 及 opaque continuity；`Reset Continuity` 只開始新的 epoch，若仍在 exact-only mode 不會退出該限制。跨 segment 或由 exact-only 擴大到較長 continuity，必須另有 source-specific、可預覽及明確確認，不能由普通 Continue／reset 推定授權。
- 任何 context restriction 只收窄可選的歷史、記憶或 shared source；不移除 current identity、policy、permission 或 safety checks，亦不降低每次 request 的 owner／source／用途核對。
- 指定 message 的 future-use withdrawal 只限制該 exact source 的未來模型用途及適用依賴，不隱藏／刪除原文、不撤回全部 memory，也不保證已送達 provider 或已看見的內容消失；撤回前已 committed 但尚未證明首次呈現的 output，首次顯示如何處理仍以適用 policy／差異記錄為準。
- lifecycle capability flag 預設關閉不等於私人對話一律不能開始；空白頁建立首個 daily thread、明確 New command、Archive／Reopen／Reset 及 withdrawal 是不同能力，需按實際 environment／source 核實。自然語言意圖 detector 不是明確 structured control，未獲批准時不自動執行 reset、撤回或 delete。

### 2D. Lifecycle receipt 與目前狀態的確認邊界

- server 在同一 transaction 寫入 lifecycle state 與 operation receipt；回應的 `data` 是另一次讀取的 current projection。receipt 只證明歷史 command，不單獨證明目前 thread／mode 仍相同。
- `New Conversation` archive 舊 active thread，建立新的 active thread（初始 `version=1`、`continuityEpoch=1`、ordinary mode）；舊 thread 仍可 readback。`Archive` 只改 status／thread version／eligibility epoch；`Reopen` 在沒有同 purpose active thread 時重新啟用同一 thread，thread version、eligibility epoch、continuity epoch 各前進一格，建立新 segment 並保留原 context mode；舊 transcript 可見，但舊 segment 不再是目前 eligible source。`Reset Continuity` 亦建立新 segment 並前進 continuity／eligibility epoch，但保留 active status 與 context mode。
- `Current Conversation Only` 是另一個 versioned transition：建立新 segment、前進 thread／continuity／eligibility version，並把 mode 轉為 `current_segment_only`；該 mode 下 model input 不帶入 confirmed memory、Personal Context 或 shared reference。Reset／Reopen 不會把 restrictive mode 靜默改回 ordinary；New Conversation 才建立獨立 ordinary thread。
- client 只有在 receipt 的 command／target／resulting version 與 current projection 的 identity、status、epoch、segment、mode 完全相符時才接受成功。timeout、transport abort、非預期 status、malformed response 或 post-commit readback 不完整均是 `unknown`：保留 unsent draft、鎖住相關 controls、不自動重試，待明確 reload／readback；受控 `403` 則是未提交的可操作拒絕，不應誤報為 unknown。

## 3. 功能規格

### F02-PRI-01 私人 human conversation

操作契約：authenticated owner 發送 human message；server 綁定 thread／owner／message identity，保存與後續 AI 工作分開。首次 thread 建立、保存、讀回及未送草稿的結果不混同。

| AC ID | 前提／actor／scope | 動作／事件 | 預期可觀察結果 | 必須不發生的副作用 |
| --- | --- | --- | --- | --- |
| PRI-AC-01 | owner 有當前 session；thread 屬 owner | send human message | message 只在 owner-private projection 出現 | 不建立 shared message、不披露 partner/private source |
| PRI-AC-02 | thread／message version 過時或身份不符 | send／read | stale／forbidden／unauthenticated；保留 current state | 不用 client ID 或舊 snapshot 代替 authority |
| PRI-AC-03 | 保存結果不明或 readback 失敗 | reload／retry | 原操作與後續草稿分開；未確認不冒稱成功或失敗 | 不自動重發、不把歷史列表空白當成沒有 thread |

### F02-PRI-02 私人 AI 回覆與明確 Reflection

操作契約：human send 先保存訊息並建立可獨立確認的普通 `AI-PRI-CONVERSE-001` run intent；message append transaction 只寫入 `withheld`／`pending_execution` intent，不直接呼叫 provider。current mounted UI 在收到 message receipt 後會自動另送一次 run command；這是 client orchestration，不是 message／AI 的 atomic commit，也不代表 provider 已收到。owner／client 亦可按 recovery contract 以明確 run command 重試；run failure／unknown 不回滾已保存 human message。owner 若選擇 Reflection，才另送 `AI-PRI-REFLECT-001`。server 只使用 current eligible private sources，驗證 task schema、source provenance、budget、safety 與 result publication；普通 send 不會自動改成 Reflection。

Action 邊界：標示為 Active registry 的 `AI Task and Schema Registry v1.16`（2026-10-26）明定 `AI-PRI-CONVERSE-001` 只可有零或一項 optional next-step action，且必須來自 task allowlist。本模組採納這項 task-level 規格，不把共用 schema 的 `max 8` 當成私人對話的產品要求。當前 code 的私人 task request 只 allow `continue_without_ai`；但共用 output schema 仍容許最多八項，`output-policy` 只檢查每項是否在 allowlist，未檢查 cardinality 或 duplicate。這是實作缺口，不是規格仍然未知；私人對話目前的保存／readback 只寫入 `userVisibleText`，未見 action 被當成可執行 UI contract。尚未取得測試重跑證據；若要宣稱 task contract 已強制落實，須先補 cardinality／duplicate test 及 UI readback evidence。

| AC ID | 前提／actor／scope | 動作／事件 | 預期可觀察結果 | 必須不發生的副作用 |
| --- | --- | --- | --- | --- |
| PRI-AC-04 | current human source 合資格；task／provider gates 通過 | request private AI | output 只向 owner 顯示；附可理解的 source／uncertainty disclosure | 不讀 Room／partner-private；不建立分享、memory 或 Case transition |
| PRI-AC-05 | source 無效、schema invalid、budget／provider／safety failure | 執行 task | withheld／failure；已保存 human message 保留 | 不以 partial output 當成功，不自動擴 context 或 fallback 到 shared |
| PRI-AC-06 | AI output 產生提案或 next step | owner 讀取 | owner 可忽略、更正或另外決定；提案不是批准 | 不把 AI 信心、診斷或推測當成事實 |

### F02-PRI-03 Conversation controls

操作契約：owner 可在適用能力下 Continue、New Conversation、Current Conversation Only、Reset Continuity、Archive／Reopen 或 request future-use withdrawal；每個 command 有自己的 version／receipt／scope。Delete 回資料控制模組，不由 reset／archive 代替。

| AC ID | 前提／actor／scope | 動作／事件 | 預期可觀察結果 | 必須不發生的副作用 |
| --- | --- | --- | --- | --- |
| PRI-AC-07 | active thread；owner 明確選擇 New／Reset／Archive | 執行 control | 新 segment／epoch 或 archived readback 清楚顯示 | 不悄悄匯入舊 continuity、不刪 transcript、不撤回獨立 memory |
| PRI-AC-08 | Current Conversation Only | Continue／new message | 只使用 exact permitted scope | 不因 reset／reopen 靜默擴權；跨 segment 需新 authorization |
| PRI-AC-09 | source owner withdrawal 或身份／權限改變 | future AI request | 受影響 source 不再使用；未確認或在途結果按 recovery contract 處理 | 不把撤回稱為物理刪除；不將舊 owner 內容交給新身份 |
| PRI-AC-10 | AI output 在 withdrawal 前已 committed；owner request future-use withdrawal | withdraw／readback | source 不再是新模型的 eligible source；output 保留為 owner-private record；撤回後是否首次呈現由明確展示政策決定 | 不自動刪除 output；不由一次 local readback 推定 owner 已看過 |

## 4. 局部品質與 transition

- 品質門檻：沿用產品骨架 Q01（身份／owner isolation）、Q02（private boundary）、Q03（source trace）、Q04（unknown recovery）、Q08（可理解與可退出）。
- AI 回覆可用性不等於 provider readiness；fake／fictional evidence 只支持其 scope，不支持 real-user 或 hosted claim。
- thread → message → model run → receipt／publication 需保留順序；任何結果不明都不可由 reload 或新 key 自行重派。
- lifecycle command、long continuity、future-use withdrawal 和 delete 是不同 transition；flags、long continuity、首次呈現及 mounted recovery 仍需由 03／05 逐項取得適用 evidence，不在本文件把未驗證能力寫成 current。

## 5. 設計／native handoff references

| 技術設計／交接條目 | 用途 | 業務規則 |
| --- | --- | --- |
| [Private conversation service](../../../src/server/domain/private/private-conversation-service.ts) | human message、AI task、receipt、source／result authority | PRI-R01–R05 |
| [Private conversation lifecycle service](../../../src/server/domain/private/private-conversation-lifecycle-service.ts) | archive／reopen／reset／segment controls | PRI-R06 |
| [Private conversation exact source authority](../../../src/server/domain/private/private-conversation-exact-source-authority.ts) | source identity、版本與 future-use authority | PRI-R04、PRI-AC-09 |
| [Private conversation Context](../../03-系統設計/私人對話%20Context%20與執行.md) | context window、model input、continuity | PRI-R03、PRI-R04 |
| [對話訊息寫入與確認](../../03-系統設計/對話訊息寫入與確認.md) | message／AI admission、receipt、unknown recovery | PRI-R02、PRI-R05 |
| [Private conversation tests](../../../tests/integration/private-conversation-service.test.ts) | owner isolation、source、failure、receipt 局部 evidence | PRI-AC-01–09 |
| [Personal Context conversation tests](../../../tests/integration/personal-context-conversation.test.ts) | New Conversation 後 Personal Context 仍可獨立使用；memory lane failure／撤回的局部 evidence | PRI-R04、PRI-AC-04、PRI-AC-07、PRI-AC-09 |
| [Private model input authority tests](../../../tests/integration/private-conversation-model-input-authority.test.ts) | source／context authority 局部 evidence | PRI-AC-04、PRI-AC-09 |
| [Private conversation read model tests](../../../tests/integration/private-conversation-read-model.test.ts) | projection／readback 局部 evidence | PRI-AC-03、PRI-AC-07 |
| [Private lifecycle UI](../../../src/features/private-conversation/private-chat.tsx) | receipt／current projection 的嚴格 acknowledgment、unknown hold 與 draft 保留 | PRI-P02、PRI-AC-07–09；source inspection |
| [Private lifecycle acknowledgement tests](../../../tests/e2e/private-context-mode-unknown-hold.spec.ts) | Current Conversation Only 的 malformed／post-commit／transport／controlled refusal 分界 | PRI-P02、PRI-AC-08；本次未重跑 |
| [Private archive／reopen acknowledgement tests](../../../tests/e2e/private-archive-ambiguous-characterization.spec.ts) · [Reopen boundary](../../../tests/e2e/private-reopen-component-boundary.spec.ts) | lifecycle receipt、mounted unknown hold、同 purpose active exclusion 的局部 evidence | PRI-R06、PRI-P02；本次未重跑 |
| [Withdrawal ordering integration test](../../../tests/integration/private-conversation-retry-withdrawal-ordering.test.ts) | withdrawal-first withheld；completion-first 的 committed output 仍在 owner readback source assertion 中出現 | PRI-R08、PRI-AC-10；僅 source inspection，尚未重新執行 |

Native source 只證明局部當前行為；本次未執行產品、browser、provider、mixed-version 或 hosted 全鏈驗證。

## 6. 先自答、邊界與最低完成

- 這是 owner-private conversation 模組，含 human send、普通 AI run／明確 Reflection handoff、lifecycle controls；不是 Case preparation、Context preference、sharing 或 data fulfillment。
- 唯一共用 owner 是 owner isolation、message／run／receipt 分界與 continuity 語義；技術欄位回 03。
- actor 是 owner；AI、partner、provider 不取得 decision authority。
- PRI-AC-01–10 覆蓋保存、AI failure、unknown、lifecycle、source withdrawal 和禁止副作用；pass/fail 回 05。
- 正式語義是第 1–4 節；source／test 僅作第 5 節 handoff；未決已集中記錄。

**邊界：** AI 回覆不是批准、診斷、共同事實或共享狀態；archive／reset 不是 delete；可讀 receipt 不是目前 authorization。

**最低完成條件：** owner、thread、source、task、結果狀態、controls、禁止副作用、native handoff 與未決責任均已列出。
