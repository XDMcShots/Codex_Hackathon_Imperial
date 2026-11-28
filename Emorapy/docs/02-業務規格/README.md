# 02 業務規格

> 以下為 EMORAPY 原規格，供新項目重寫時參考。

本層承接角色、資格、狀態、產品規則、操作結果與跨模組 handoff；不承接 API、schema、runtime 表示或一次工作的驗證結果。

## 目錄邊界

- [業務模組／規格草稿](業務模組/規格草稿.md)是 framework 固定的 owner-map 入口；其餘文件按概念與責任拆分，每份只擁有明列的規則、資格、狀態或局部結果。
- [業務流程](業務流程/README.md)只承接有獨立順序、handoff、等待或整體結果的跨模組鏈路；單一功能步驟留在模組文件。
- 每個業務結果須分開判讀：Relationship 建立不自動等於 Case／Room ready；Outcome、Learning、Shared Memory 與 closure 不互相自動授權；有限人工分流不等於 public SLA、provider／backup 或完整履行契約。

## 跨模組流程入口

| 流程 | 主鏈路 | 交接邊界 |
| --- | --- | --- |
| [身份與關係建立](業務流程/身份與關係建立流程.md) | identity → Relationship → linked → Case handoff | 建立關係不自動等於 Case／Room ready |
| [共同對話與後續](業務流程/共同對話與後續流程.md) | linked → Case／invitation → Room → ordinary chat → optional shared module → lifecycle handoff | invitation、charter、Case、Room、message 與 receipt 分開判讀 |
| [私人後續與共享記憶](業務流程/私人後續與共享記憶流程.md) | Case／Plan follow-up → Outcome → private Learning／Shared Memory → use／closure | 完成、學習、共享、使用與結束不互相自動授權 |
| [資料控制與人工請求](業務流程/資料控制與人工請求流程.md) | data-control entrance → classification → verification → bounded fulfilment／handoff | 不把有限人工分流升格為完整履行保證 |

## 閱讀及回寫

先從[產品骨架](../01-產品需求/產品骨架.md)確認全局 scope，再讀適用模組與流程；技術表示轉到[03 系統設計](../03-系統設計/README.md)，重要取捨轉到04 決策紀錄（原 EMORAPY 紀錄），一次驗證或交付轉到05 工作與交付（原 EMORAPY 紀錄）。

長期業務語義只回寫本層唯一 owner。文件、code、tests 與 evidence 不一致時，保留事實、推論、`unknown`／`pending` 及下一步；不以日期或現行實作自動裁決。
