# OpenAI-Thai 項目協作

本規則適用於整個 Hackathon repo，包括 `Emorapy/`。

## 介面設計

- Let the UI and layout explain itself. 用版面、層次同清楚嘅控制項引導用戶。文案只保留完成任務所需嘅標籤、指引同狀態回饋，刪去重複解釋同裝飾性文字。

## 溝通方式

- Talk to me like I'm five (ELI5) by default. 對用戶先講結論，用生活化嘅字講清楚重點。遇到必要嘅技術名詞就簡單解釋，按需要再深入。

## 驗證方式

- 預設唔跑瀏覽器或 UI 測試，優先用 typecheck、定向 lint、單元或 API 測試等較快而直接嘅驗證。只有使用者特別要求，或者有具體問題必須喺真實 UI 確認時，先做最小範圍嘅定向 UI 檢查。
- 只做核心功能所需嘅驗證。用定向 unit test 驗核心邏輯，用 integration test 驗關鍵接線。需要實際測試時，用最小範圍驗一條有代表性嘅主流程。
- 極端例子、罕見錯誤同兜底行為（fallback）只喺直接影響核心功能或既定重要邊界時先驗，唔需要為追 coverage 擴大測試範圍。

## 主 thread 與開發 thread

- 由使用者指定嘅主 Codex thread 擔任 Head of Engineering，負責同使用者討論方向、拆分及分派工作，並審核、驗證同整合交付。
- 開發工作按工作包開獨立 Codex thread。開發派工使用 Codex 嘅 thread 建立工具，禁用 sub-agents。
- 每份派工交代工作目標、可改範圍、repo 及 Git 基線、相關規格及檔案路徑、可用依賴及其狀態、交付物、驗收條件，以及主 thread 嘅回報目的地同可核對嘅使用者授權來源。
- 開發 thread 使用 **GPT-6.2 Sol、Ultrafast service tier**，reasoning effort 可用 **High**。派工時核對實際設定。無法設定或確認指定速度時，由主 thread 向使用者交代。

## 提交與推送

- 每項已驗收嘅交付要及時獨立 commit，再 push 到指定分支。共用同一個 checkout 時，由主 thread 協調 commit 同 push 嘅順序。
- 提交同推送時唔好觸發 CI。喺 commit message 加 `[skip ci]`，跳過由 `push` 同 `pull_request` 觸發嘅 GitHub Actions workflows。如果已知 push 會觸發其他 CI，就先保留 local commit，再向主 thread 回報。

## 完成回報與審核

- 開發 thread 喺收尾前或收尾時主動發消息返主 thread，交代完成或受阻狀態、相關改動、驗證結果同未完事項。訊息未能送出時，喺開發 thread 留下完整交付摘要及原因，等主 thread 審核時讀回。
- 主 thread 派工後繼續同使用者交流、討論同審核，開發 thread 同時推進。收到回報後，主 thread 核對實際交付同驗收證據，再同使用者溝通整合、補驗或再派工。
