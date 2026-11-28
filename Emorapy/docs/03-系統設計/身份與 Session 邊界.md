# 技術設計與契約｜身份與 Session 邊界

> 文件身份：草案；本設計擁有 auth adapter、principal／session、expected-principal、mounted actor 和 stream deadline 的技術表示。產品身份／帳戶資格由[身份、登入與帳戶恢復](../02-業務規格/業務模組/身份、登入與帳戶恢復.md)擁有；本次未讀取 secrets、連線 identity provider 或驗證 hosted。

## 0. 文件身份與責任

| 欄位 | 填寫 |
| --- | --- |
| 項目 | EMORAPY |
| 文件身份 | 草案；未有確認採納事件 |
| 設計類型／scope／適用基線 | Auth、principal、session cookie／token、request-time actor、Room stream；adapter／config／hosted 結果仍未確認 |
| 內容主源 | 本文件；擁有身份解析、session／cookie、expected-principal、stream expiry 的技術邊界 |
| 相關業務／產品語義 owner | 02 身份／帳戶、各 domain resource owner；本文件不重定 membership／ownership |
| 維護者／Decision authority | 03 auth／HTTP owner；provider／deployment authority 待確認 |
| 來源、AC／需求 reference | identity／API／Room stream contracts；一次 auth／deployment result 回 05 |
| 唯一確認事件 reference 與適用 scope／revision | local／test／preview／production adapter scope 分開；現場 config 未確認 |
| 未決／阻塞 | provider／cookie／sign-out completeness、mixed-version actor switch、stream cancellation、hosted cache／TLS 尚未由 runtime／hosted evidence 證明。 |

## 1. 設計目標、邊界與選用章節

- 要支援的能力：以 server 驗證的 session／token 解析內部 principal，供 domain service 再核對 resource、membership、owner、version 和用途。
- 技術限制：cookie／header／connection code／display email 不單獨代表 identity authority；client actor fields 不可信；principal lookup 不等於資源授權。
- 明確不涵蓋：產品登入／恢復／邀請語義、provider legal identity、完整 global sign-out、帳戶刪除、live deployment 或實際 credentials。
- 外部依賴：Clerk 或 demo adapter、application user／session schema、HMAC secret、proxy、API middleware、Room stream／SSE。

## 2. 系統、component 與資料／trust flow

| Component／external system | 技術責任 owner | 收到的資料／事件 | 輸出／副作用 | Trust boundary／principal context | 持久化／觀測責任 |
| --- | --- | --- | --- | --- | --- |
| Auth adapter | auth owner | Clerk session／demo opaque reference、environment | verified provider subject／session 或 no principal | adapter／provider boundary；不信任 client identity fields | auth result／error |
| Principal service | auth／data owner | provider、subject、active namespace | internal principal；可能 provision user | DB unique provider／subject；provision 可能寫入 | user／namespace／audit |
| Session cookie／DB session | auth owner | signed opaque reference／session ID | active／expired／revoked session | HMAC／environment／namespace／expiry | session lifecycle |
| Authenticated route | HTTP owner | request、session、optional expected principal | principal＋admission 或 401／403／503 | route context；domain service rechecks resource | request ID／no-store per route |
| Room stream | realtime／auth owner | verified stream token／DB session、room | bounded event stream until deadline／abort | stream scope／lease 不等於 global auth | lease／disconnect／event receipt |

主要流程：`provider/session → adapter verification → principal lookup/provision → authenticated route → domain resource authorization → read／command`。Room stream 另以原 request verified expiry／DB session deadline 綁定，續期需新的 authenticated request；新 token 不延長舊 stream。

## 3. 契約表示（只展開適用範圍）

| 契約種類 | Consumer／producer | 語義 owner／reference | 表示範圍及版本 | 驗證／錯誤／相容性 | 目前契約本體／交接 reference |
| --- | --- | --- | --- | --- | --- |
| `AUTH_PROVIDER`／adapter | server auth；config producer | auth／deployment owner | Clerk、demo、disabled；環境／profile | invalid／expired／unavailable 不回退另一 adapter／demo | `src/server/config/auth-environment.ts` |
| Principal | all protected services | identity owner | provider、subject、internal user、active state、auth context | provider subject／session claim valid；lookup／provision race safe | `current-principal.ts`、`clerk-principal-service.ts` |
| Demo session | auth／HTTP | auth owner | UUID reference＋environment-bound HMAC、namespace、expiry、revoked、user active | signed opaque；cookie 不含 user／Case／relationship content | `session-cookie.ts`、session schema |
| Expected principal | route／mounted client | HTTP＋domain owner | optional UUID header compared to session-resolved principal | missing／invalid header → route-specific 400／401；header not identity source | `expected-principal.ts` |
| Stream session | Room SSE | realtime／auth owner | token expiry 或 DB session deadline、room scope、abort／lease | stale／expired stream 結束；不撤銷所有 sessions | `stream-session.ts` |

### 契約本體（關鍵技術規則）

- Clerk 路徑會驗證 user ID、session ID 及未過期 claim；`sessionClaims.exp` 必須是數字、可安全轉成毫秒的 timestamp 且晚於現在。缺失／無效／過期時，在 lookup／provision 前不產生 principal；不得回退到 demo。
- 非 production 的 demo 僅代表虛構使用者。`emorapy_session` 是 UUID reference 加上綁定 environment 的 HMAC-SHA256 signature；驗證後仍要檢查 environment、namespace、未撤銷、未過期及 user active。Cookie 有效不代表取得 domain access。
- `POST /api/demo/session` 是 demo-only 的 session create／switch route，不經 `authenticatedRoutePrincipal`；request 只接受 allowlisted `fictionalPrincipalKey`，service 再按 environment／fixture namespace／active user 建立 session。Preview／hosted demo 會使用 reviewer-run variant，固定 persona session 在 resolve 時被拒絕；這條 route 是 fictional／reviewer entry，不是 production identity proof。`DELETE /api/session` 則先解析 current session，再只撤銷該 session；兩者不可合併成 global sign-out 或 Clerk revoke claim。
- Principal provisioning 由 server 擁有，鍵為 provider／subject／active namespace。發生 unique conflict 時可以重新讀取既有 principal；disabled／retained row 不得靜默重新啟用。適用時，production profile 會拒絕 fixture／judge mapping。
- 沒有明確 auth provider 的 production 設定可以是 `disabled`，protected proxy 會回傳 `503`；這是 source default，並非目前 deployment truth。
- `GET /api/me` 回傳 actor-relative identity projection；`connectionCode` 可以是 null，且不是 authorization token。Clerk `sessionExpiresAt: null` 不代表 token 永不過期。
- `authenticatedRoutePrincipal`／`authenticatedRouteSession`（以及只轉呼叫前者的 `relationshipRoutePrincipal`）只負責 request-time principal／session resolution 及 authenticated API budget admission；它們不會自動比較 `X-Emorapy-Expected-Principal`，也不會代替 Relationship、Case、Room 或其他 domain service 核對 resource／participant／purpose authorization。各 route 是否呼叫 header helper、何時解析 body，以及 domain service 的實際 gate，必須逐 route 讀回。
- `X-Emorapy-Expected-Principal` 在支援的 route 可選；提供時必須與 session principal 相符。缺失／非 UUID／不相符各有 route-specific error；不能把 headerless legacy compatibility 擴大套用到所有 API。
- Mounted actor bindings 只是 defense-in-depth，不是 authority。session switch 或 tab 保留 stale data 後，server 必須在 request time 重新解析 principal；舊 client readback／draft 不能當作目前 actor proof。
- Demo `replaceSession` 在同一 transaction 建立新 session 並撤銷舊 session；建立失敗時不應撤銷舊 session。HTTP response／cookie propagation 仍是另一個未知邊界。
- 自訂 sign-out cleanup 與 provider `UserButton` 是不同路徑；單一 callback／mock 不能證明所有 devices、tabs、provider sessions 或 storage cleanup 都已完成。

### 風險欄位追查

| 欄位／欄位組 ID | 業務含義／可改性規則 owner reference | Request/source → authoritative input | Server handling | Persisted／native 欄位 owner 與位置 | Consumer／visibility／scope／privacy | 相容／轉換限制 |
| --- | --- | --- | --- | --- | --- | --- |
| AUTH-01 provider subject | identity owner | verified provider claim／demo session | verify／lookup／provision；不信任 display email | identity schema／principal service | server／actor only | provider／subject unique；disabled row不復活 |
| AUTH-02 session expiry／revocation | auth owner | claim exp／DB session | reject expired／revoked；stream deadline | session cookie／DB session | no secret in projection | token refresh不延長既有 stream |
| AUTH-03 expected principal | API／mounted owner | session principal＋optional header | compare／reject；header不作 source | route admission only | actor-relative | headerless support route remains separate |
| AUTH-04 domain ownership | each domain | principal＋resource ID | authorize／recheck in service | domain table／membership | no partner hidden state | principal ≠ resource permission |
| AUTH-05 sign-out／draft cleanup | auth＋frontend | explicit exit callback／provider path | best-effort cleanup＋neutral retry | cookie／session／in-memory draft | no URL／localStorage private draft | provider path／tab／network unknown |

## 4. 有效設定、runtime 與外部依賴

| 設定／依賴 | 宣告來源及 owner | 生效時機／scope | 預期 default／fallback（若有） | Secret retrieval reference | 未知／故障影響 |
| --- | --- | --- | --- | --- | --- |
| `AUTH_PROVIDER`／`APP_ENV` | auth config | process／route | profile-specific；invalid → config error／disabled | secure provider secret | protected route 503／no principal |
| Clerk credentials／claims | provider binding | principal resolution | no fixture fallback in production | secure secret store | no principal／unavailable |
| Demo session secret | auth binding | sign／verify cookie | environment-specific HMAC | secure secret reference | reject invalid／cross-env cookie |
| Cookie options | auth／deployment owner | set／clear session | Secure／HttpOnly／SameSite where applicable；clear branch需逐 route核對 | N/A | cache／CSRF／cleanup unknown |
| Stream deadline／lease | realtime owner | SSE connect／refresh | original verified expiry／DB session | N/A | disconnect；not global revoke |

## 5. Native artifact／欄位組 handoff

| Artifact／欄位組 | 適用 scope／基線 | Handoff 前 current normative owner／位置 | Handoff 後 native owner／repo 相對位置 | 規範結構是否已被新 owner 承接 | 仍保留語義／相容要求的 owner | 確認／handoff receipt reference | Handoff state |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Adapter／environment parser | auth profiles | 本文件 | `src/server/config/auth-environment.ts`、`src/server/config/demo-session-environment.ts`、`src/server/auth/clerk-principal-service.ts`、`src/server/auth/demo-session-service.ts` | parser／adapter source 可回查；live config、provider credential 未確認 | 本文件＋02 identity | `tests/unit/server/auth-environment.test.ts`、`tests/unit/server/demo-session-environment.test.ts`（未執行） | 部分／待核對 |
| Principal／provision | provider subject→internal user | 本文件 | `src/server/auth/current-principal.ts`、`current-principal-contract.ts`、`clerk-principal-service.ts`、`demo-session-service.ts`；`src/server/data/schema/identity.ts` | current principal／Clerk／demo provision source 可回查；hosted、provision race／mixed-version 未確認 | 本文件＋02 identity | `tests/integration/clerk-principal-service.test.ts`、`tests/integration/demo-session-service.test.ts`（未執行） | 部分／待核對 |
| Session cookie／DB session | demo／app session | 本文件 | `src/server/auth/session-cookie.ts`、`src/server/auth/demo-session-service.ts`、`src/server/data/schema/identity.ts`（`application_sessions`） | cookie signing／expiry／revoke／DB session source 可回查；all exit path、global sign-out／hosted cache 未確認 | 本文件＋02 identity | `tests/unit/server/session-cookie.test.ts`、`tests/integration/demo-session-service.test.ts`（未執行） | 部分／待核對 |
| Expected principal／stream | route／SSE | 本文件 | `src/server/http/expected-principal.ts`、`src/server/auth/stream-session.ts`、`src/server/runtime-budget/event-stream-leases.ts` | expected-principal／stream expiry／lease source 可回查；all routes、reload、revocation fan-out 未確認 | 本文件＋API／Room | `tests/unit/server/room-event-session-authority.test.ts`、`tests/unit/room-event-stream.test.ts`（未執行） | 部分／待核對 |

## 6. Quality、transition 與失效處理

- Invalid session／provider unavailable、unauthenticated、forbidden、hidden not-found、auth mismatch 和 domain stale 是不同結果；不可用 redirect／old readback 掩蓋。
- Principal resolution／admission 可能 provision user 或更新 budget；拒絕 header 不證明零副作用，也不等於 domain command 已提交。
- Mounted actor、draft、SSE 和 stale readback 只作 UI continuity；每次敏感 command／read 必須 request-time recheck。
- Auth provider cutover、session revoke、cookie／TLS、stream lease、mixed-version 和 hosted identity isolation 需 00／04／05 獨立驗證；本文件不把 fictional local evidence 擴成事故或安全保證。

## 7. 先自答、邊界與最低完成

- cookie／connection code 是否等於 principal？否；須 server verify、lookup、active／expiry，再由 domain 授權。
- principal 是否等於 resource access？否；membership／owner／Case／Room／version 由各 domain owner 再核對。
- expected-principal 是否通用必填？否；支援它的 route 才比較，header 不作 identity source。
- 哪些未知最影響安全？provider／cookie config、provision race、sign-out completeness、actor switch、stream deadline、hosted／mixed-version；均未由本次 source inspection 解決。

**邊界：** 本文件擁有 identity／session technical contract；02 擁有身份／帳戶產品語義；API／domain owner 擁有 request／resource authorization；00 擁有操作；05 擁有 auth／deployment evidence。它不把 session presence 自動視為所有資料的權限。

**最低完成條件：** adapter、principal、session、expiry／revocation、expected actor、resource recheck、stream boundary、native handoff 和未決責任均可回查；production／hosted／global revoke claim 未有獨立 evidence 時保持未確認。
