# Personal Agent 項目骨架

這是我們為本次比賽開發的新項目。我們以團隊另一個項目 **EMORAPY** 的程式碼為基礎，沿用其中的 Personal 對話 Runtime，並按本次參賽方向重新設計產品與業務流程。既有文件保留作為原始實作與設計的參考。

## 開始位置

1. [核心文件索引](docs/README.md)
2. [API 清單與請求回應契約](docs/03-系統設計/API%20請求與回應邊界.md#personal-api-現有路由)
3. [Personal Agent 技術入口](docs/03-系統設計/README.md#personal-agent-技術入口)

## 文件與 evidence 邊界

同一 scope／baseline 的原子語義只設一個 primary owner。產品、業務與技術契約分別由 `01`–`03` 擁有。索引、範本、測試、generated view 與 dated evidence 不會因被連結而成為第二份規格。

文件的 `draft`、`current` 或 `superseded` 只描述內容生命週期，不等於已批准、已實作、已部署或 user accepted。code、tests、決策與 evidence 可能互相衝突；每項結論必須依其 source、scope、revision 與實際觀察判讀，不能裁決時保留 `unknown`／`pending`。

## 工程與操作

本機指令及版本需求由 [package.json](package.json) 定義。環境欄位見 [.env.example](.env.example)。啟動時使用本項目的環境設定。本複本已移除原 EMORAPY 的 Railway 部署入口與遠端開發啟動器。本項目的實際結果依本項目所用的設定、來源與驗證判讀。

## 寫作與 framework

核心文件使用繁體中文；必要 technical terms、產品名詞、identifier 與 code 名稱保留 English。項目語義由 AI 理解來源後親自撰寫與審核，不以腳本批量導入或生成。

[Evidence-Gated Agentic Workflow](https://github.com/Alex0158/evidence-gated-agentic-workflow)提供文件與工程協作方法。此處沿用部分文件結構及[模板](文件模板/README.md)。
