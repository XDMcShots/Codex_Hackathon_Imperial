# Native Secure Input Qualification

This local macOS operator candidate belongs to ACTIVE-054. It is not an EMORAPY
product screen, provider client, deployment runner or credential recovery grant.
**This build accepts only a bound public synthetic sentinel. Real-key/Production
mode is disabled in source and refused before Keychain access.**

Build with Apple's installed compiler, without new dependencies:

```bash
python3 scripts/native-secure-input/build.py /absolute/new/private/output-directory
```

The builder creates that directory exclusively with mode0700, compiles AppKit/
Security sources and ad-hoc signs the new bundle with hardened runtime, then
verifies its signature. It never overwrites/deletes a prior output or generates
an authorization file. A failed build remains for review. Ad-hoc signing is not
Developer ID, notarization, a provisioned Data Protection access group or approval
for real credential custody. XcodeBuildMCP's macOS/SwiftPM tools were not exposed
in this session; this uses the installed native compiler directly.

A separate operator prepares a mode0600 nonsymlink `authorization.json` beside the
bundle, under a mode0700 directory owned by the current user. Exact fields:

- `version`:1;
- `mode`:qualification;
- `runID`:fresh lowercase UUID, unique for this single launch;
- `slotID`:the exact lowercase UUID for the explicitly scoped synthetic item;
- `service`:emorapy.active054.input.synthetic.<slotID>;
- `account`:synthetic-<slotID>;
- `issuedAt`/`expiresAt`:integer Unix seconds; future life at most600 seconds;
- `codeHash`:the signed executable's exact40-character lowercase CDHash.

These fields are nonsecret metadata. The accepted value is only
`ACTIVE054_NON_SECRET_INPUT_<slotID>`. No input value is in the envelope. A local
JSON file is not proof of human authority: the existing task supplies synthetic
operation scope; real-mode promotion requires a separately approved exact source,
binary, provider identity, custody/transport and operation package. This tool
neither creates that authority nor generates/reads an actual provider key.

Open the bundle normally, or use `--authorization /absolute/metadata.json` as the
only supported argument. There is no secret argument/stdin/reveal/copy/export
mode. On admission, an exclusive `capture-<runID>.attempt` metadata file consumes
the launch even if it is cancelled; retain the claim. Double launch/concurrent
processes refuse the same run. Never remove a claim to retry. Safe generic
outcomes use stdout and an exclusive `capture-<runID>.result.json`; no value,
length, prefix or secret digest is emitted. Absence of a final receipt after a
process failure means unknown outcome, not permission to retry.

The native field uses AppKit's built-in secure editor, with field/editor-local
Roman input-source restrictions. It does not call global defaults/TIS selection.
CUA named-key injection may still reflect a non-Roman mapping; qualify with public
values only, observe fresh native state before Save and never send a real value
through automation. The field-locale hint is not a universal keyboard-layout or
privileged-injection guarantee. Clipboard shortcuts,
context menus and drag targets are blocked/removed; completion, correction,
substitution, prediction, writing tools and undo are disabled. No Edit/Services
menu or reveal control is provided. Content-type hints are empty. These are app
controls, not a guarantee against every OS/third-party AutoFill heuristic,
privileged accessibility, external capture, malware or process inspection.
Unexpected suggestions/imports stop qualification; never change global settings
to make a test pass. CUA receives only public synthetic input during tests.
Actual future entry must not travel through automation/model/tool traces.

Save clears the UI and rechecks expiry, then makes at most one add-only call to
the explicit login/file-based Keychain with trusted-self read access. Only the
exact item reference returned by successful `SecItemAdd` is compared once.
Duplicate does not read/update the existing item; partial readback and errors
are terminal. No automatic retry, delete, unlock, trust expansion, environment
secret, network call or alternate store. Other apps may request owner-confirmed
access under legacy ACL rules; no unconditional-denial claim is made. Visible
clearing/data-buffer reset does not guarantee zeroization of framework copies.

Run the platform-specific model/file/replay tests into a new private artifact:

```bash
python3 scripts/native-secure-input/test.py /absolute/new/test-output
```

They use no Keychain. Native UI/Keychain qualification needs its own scoped
synthetic target, frozen signed bundle and evidence. The Linux Product CI lane
cannot compile AppKit; local native results and remote web regression evidence
remain separate. Follow evidence379 and ACTIVE-054 before any operation.

## Retained-item reader and local consumer qualification

Evidence381 extends this same bundle with a qualification-only retained-item
reader and private process pipe. Capture now commits an exclusive0600 custody
receipt containing the new item's persistent reference (nonsecret locator), run,
slot, signing identity and timestamp. The add comparison still uses only the
returned item; duplicate never reads it. A partial receipt or capture result is
terminal. Neither locator nor local metadata is proof of human authority.

Launch the same frozen bundle with `--adopt-authorization /absolute/metadata.json`
for a separate operation. Its native screen shows the target, expiry and local
sink boundary and requires explicit forwarding. Exact bridge envelope fields:

- `version:1`, `mode:qualification`, fresh lowercase runID, different captureRunID,
  synthetic slotID, codeHash, issuedAt/expiresAt (same at-most600-second bounds);
- receiptSHA256: SHA256 of the nonsecret custody JSON, not a credential digest;
- sinkSHA256 and sinkCodeHash: frozen bundled QualificationSink identities;
- sinkCase: success, echo, extra, false, flood, stderrFlood, hang, earlyExit or
  invalidJSON; all are public-only fixtures, never a live provider response;
- consumer `railway-production-openai-key`, variable `OPENAI_API_KEY` and the exact
  projectID/environmentID/serviceID constants documented in ConsumerTarget.

Under the same private authorization directory, the exact custody and successful
capture-result files must remain unchanged. Admission checks the receipt hash,
creator/bundle, slot and pinned bundled sink before consuming a new atomic claim.
Forwarding checks them again. The reader resolves only the newly created item's
persistent reference, verifies the login backend and service/account/label
attributes before data, rechecks expiry and performs one narrow data retrieval.
It cannot search an arbitrary item or export plaintext. The qualification model
also requires exact public sentinel bytes before any consumer invocation.

The bundled sink has no networking, file writes or child creation. It receives
the fixed Railway-shaped nonsecret arguments and public bytes through stdin,
not local argv/environment. The child environment is constructed explicitly;
Foundation may additionally inject its own __CF_USER_TEXT_ENCODING setting.
Automatic CLI updates and telemetry flags are disabled process-locally. The
driver concurrently drains bounded stdout/stderr, rejects unexpected output,
times out/kills its own hung child and never retries. Raw child data/error text
is not returned; a successful local result is forwarded, never Railway-adopted.
Receipt failure is unknown, not permission to rerun. All claims/artifacts/items
remain for review; neither testing nor close-window implies deletion authority.

The model/process test runner uses no Keychain or live Railway CLI. Native store
qualification requires the exact381 synthetic budget. Read-denial propagation has
model coverage; actual locked-store behavior was not exercised. Do not lock/unlock
or change the user's store policy to test it.
Legacy backend/signing/backup/capture limits above remain. Actual real-key mode
and live consumer remain unavailable. A separate tagged-source audit found
stock CLI redirects/proxies/protocol retries and error telemetry beyond its OAuth
replay; it is blocked for confidential adoption until an adequately bounded
transport is selected and qualified. No actual key should be created meanwhile.

## Native loopback HTTPS operation

Evidence383 adds a separate qualification-only HTTP operation. It accepts only
the captured public slot sentinel and the exact ACTIVE054_PUBLIC_AUTH fixture;
actual tokens/keys and non-loopback endpoints remain refused in source.
It does not use Railway CLI, CLI auth configuration, environment credentials or
the historical provider metadata wrapper. Capture and local-sink modes remain
available. Unknown invocation flags return blocked before opening a capture UI.

Launch the frozen bundle with --http-authorization and an absolute operation.json
under a mode0700 http-op-<runID> directory. The directory nonce must equal the
operation's lowercase UUID. Required same-directory files are custody-<captureRunID>.json,
capture-<captureRunID>.result.json, capture-<captureRunID>.http-proof.json,
synthetic-auth.json and fixture-ca.pem.
Use owner-only regular files; symlinks/unsafe modes/oversize or changed bytes
refuse. No lookup of ~/.railway/config.json or another token/store is supported.

The exact HTTP envelope fields are version:1, mode:qualification,
operation:loopback-http, runID, captureRunID, slotID, codeHash, issuedAt/expiresAt,
receiptSHA256, captureResultSHA256, captureProofSHA256, authSHA256, caSHA256,
curlSHA256, curlCodeHash, endpoint, consumer,
projectID, environmentID, serviceID and variable. Native identity/capture/target
bindings reuse the existing contracts. Endpoint is only
https://127.0.0.1:<1024..65535>/graphql/v2, without aliases, query or credentials.
Hash bindings cover public fixtures/metadata and executable identity, never a
real token digest. JSON duplicate members, including escaped/nested keys, fail.

Synthetic auth has exactly one user object, with accessToken:ACTIVE054_PUBLIC_AUTH
and integer tokenExpiresAt; optional token:PUBLIC_LEGACY_UNUSED and
refreshToken:PUBLIC_REFRESH_UNUSED never substitute. Expiry must exceed now by
more than60seconds, cover the operation expiry and be within one hour. Unknown
fields, missing/float/Boolean expiry or another token fail. The public CA must
parse as a certificate; it is supplied process-locally, never installed as trust.

Each exclusive build seals fresh capture/slot IDs, notBefore, one absolute
operationRoot and three exact HTTP runIDs in signed Info.plist. Native mode
validates this sealed scope. Capture for the selected slot/run is admitted only
in operationRoot/http-op-<first HTTP runID>; HTTP authorization is admitted only
at the exact root and one of its three run directories. Copying authority into a
new folder or choosing another runID does not grant a new attempt. The standalone
test binary has no Keychain code and uses an explicitly synthetic fixture scope.
Do not rebuild/reissue a scope after native custody to reset experiment budgets.

Admission consumes the exclusive http-<runID>.attempt after validating the exact
envelope/scope/path, before supplemental file checks. It then validates JSON,
receipt, capture-result/proof hashes, capture time, auth, CA and /usr/bin/curl's
root-owned regular file/hash, Apple requirement and strict all-architecture
signature. Failed supplemental admission still consumes the run. Capture proof
retains the original capture authorization window without changing the legacy
four-field result. Receipts must be less than one hour old and no earlier than
the sealed scope. The narrow reader checks the item's OS creation date lies in
that capture window before querying its data. Explicit native Send rechecks self
identity and every snapshot; the reader rechecks authority immediately before
data; the consumer revalidates before launch. Cancel, expiry, replay, changed
metadata or failed receipt remain terminal. Scope claims are fixed by absolute
root/ID; deleting retained claims or replacing the signed bundle is outside the
operator protocol and is not protected against a compromised owner account.
Cumulative operator/suite budgets remain separate from per-operation claims.

The fixed curl policy disables default config first, proxies, redirects,
configured retries, netrc and URL expansion. It uses HTTPS/HTTP1.1, a finite
TLS/transfer policy, no Expect negotiation, an explicit environment and private
stdin config for the singleton variableUpsert with skipDeploys:true. No shell,
value argv/environment, automatic refresh, alternate endpoint or fallback store.
Parent stdin/stdout/stderr and time are bounded; raw output is discarded. Exact
HTTP200/Boolean JSON without extra/duplicate members is fixtureAccepted only.
A launched child with any unconfirmed response is deliveryUnknown, never retried.

Safe http-<runID>.result.json reports readerAttempted, dataQueryAttempted,
consumerAttempted and childLaunched separately. A reader callback attempt is not
a data query; a data-query attempt is not proof of returned data; a curl child is not proof of an HTTP send or adoption. railwayRequest is
false for this loopback-only mode. Receipt failure means unknown, not retry.
All legacy signing/ACL/privileged-capture/zeroization limits still apply.
The macOS suite includes pure contracts and real local HTTPS fixtures without
Keychain; signed native custody integration requires383's separate frozen scope.
No local result qualifies real OAuth/API/TLS, supplier trust, recovery or release.
