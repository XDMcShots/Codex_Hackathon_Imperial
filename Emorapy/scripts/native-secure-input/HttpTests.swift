import Foundation
import CoreFoundation
import CryptoKit
import Darwin
import Security

@main struct HttpTests {
    static func main() throws {
        if CommandLine.arguments.count == 3 && CommandLine.arguments[1] == "--files" {
            try fileContracts(path: CommandLine.arguments[2]); return
        }
        if CommandLine.arguments.count == 2 && CommandLine.arguments[1] == "--identity" {
            let url = URL(fileURLWithPath: CurlIdentity.path)
            var code: SecStaticCode?
            guard SecStaticCodeCreateWithPath(url as CFURL, [], &code) == errSecSuccess, let code else { throw CaptureError.invalidEnvelope }
            let digest = BridgeDigest.hex(try Data(contentsOf: url)), hash = try NativeIdentity.hash(code)
            try CurlIdentity.validate(digest: digest, codeHash: hash)
            let data = try JSONSerialization.data(withJSONObject: ["curlSHA256": digest, "curlCodeHash": hash], options: .sortedKeys)
            FileHandle.standardOutput.write(data); FileHandle.standardOutput.write(Data([10])); return
        }
        if CommandLine.arguments.count == 3 && CommandLine.arguments[1] == "--request" {
            runRequestFixture(path: CommandLine.arguments[2])
            return
        }
        guard CommandLine.arguments.count == 1 else {
            emitRequestResult(outcome: "invalidArguments", readerAttempted: false, consumerAttempted: false, childLaunched: false)
            Darwin.exit(2)
        }

        var cases = 0
        func check(_ condition: Bool, _ name: String) throws {
            guard condition else {
                throw NSError(domain: "HttpTests", code: 1, userInfo: [NSLocalizedDescriptionKey: name])
            }
            cases += 1
        }
        func rejects(_ operation: () throws -> Void) -> Bool {
            do { try operation(); return false } catch { return true }
        }
        func json(_ object: Any) throws -> Data {
            try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
        }

        let now: Int64 = 2_000_000_000
        let authToken = "ACTIVE054_PUBLIC_AUTH"
        let legacyToken = "PUBLIC_LEGACY_UNUSED"
        let refreshToken = "PUBLIC_REFRESH_UNUSED"
        func freshUUID(excluding values: Set<String> = []) -> String {
            var value = UUID().uuidString.lowercased()
            while values.contains(value) { value = UUID().uuidString.lowercased() }
            return value
        }
        let captureRunID = freshUUID()
        let slotID = freshUUID(excluding: [captureRunID])
        let runID = freshUUID(excluding: [captureRunID, slotID])
        let captureDirectoryRunID = freshUUID(excluding: [captureRunID, slotID, runID])
        let operationRoot = URL(fileURLWithPath: "/private/tmp").standardizedFileURL.path
        var httpRunIDs = [captureDirectoryRunID, runID]
        while httpRunIDs.count < 64 {
            httpRunIDs.append(freshUUID(excluding: Set(httpRunIDs).union([captureRunID, slotID])))
        }
        let codeHash = String(repeating: "a", count: 40)
        let publicValue = Data(("ACTIVE054_NON_SECRET_INPUT_" + slotID).utf8)

        func authData(
            expiry: Any? = nil,
            accessToken: Any? = nil,
            includeAccessToken: Bool = true,
            includeExpiry: Bool = true,
            includeLegacy: Bool = true,
            includeRefresh: Bool = true,
            extraRoot: [String: Any] = [:],
            extraUser: [String: Any] = [:]
        ) throws -> Data {
            var user: [String: Any] = [:]
            if includeAccessToken { user["accessToken"] = accessToken ?? authToken }
            if includeExpiry { user["tokenExpiresAt"] = expiry ?? (now + 100) }
            if includeLegacy { user["token"] = legacyToken }
            if includeRefresh { user["refreshToken"] = refreshToken }
            for (key, value) in extraUser { user[key] = value }
            var root: [String: Any] = ["user": user]
            for (key, value) in extraRoot { root[key] = value }
            return try json(root)
        }

        let savedReceipt = CustodyReceipt(
            captureRunID: captureRunID,
            slotID: slotID,
            codeHash: codeHash,
            savedAt: now - 2,
            persistentReference: Data([0x50, 0x55, 0x42, 0x4c, 0x49, 0x43])
        )
        let receiptData = try savedReceipt.encode()
        let validAuthData = try authData()
        let captureResultData = try json(["mode": "qualification", "outcome": "saved", "attempted": true, "secureInputObserved": true])
        let captureEnvelope = Envelope(runID: captureRunID, slotID: slotID, service: "emorapy.active054.input.synthetic." + slotID,
            account: "synthetic-" + slotID, issuedAt: now - 5, expiresAt: now + 300, codeHash: codeHash)
        let captureProofData = try CaptureProof.make(capture: captureEnvelope, receiptData: receiptData, resultData: captureResultData)
        let endpoint = "https://127.0.0.1:45678/graphql/v2"
        let envelopeObject: [String: Any] = [
            "version": 1,
            "mode": "qualification",
            "operation": "loopback-http",
            "runID": runID,
            "captureRunID": captureRunID,
            "slotID": slotID,
            "codeHash": codeHash,
            "issuedAt": now - 1,
            "expiresAt": now + 100,
            "receiptSHA256": BridgeDigest.hex(receiptData),
            "captureResultSHA256": BridgeDigest.hex(captureResultData),
            "captureProofSHA256": BridgeDigest.hex(captureProofData),
            "authSHA256": BridgeDigest.hex(validAuthData),
            "caSHA256": String(repeating: "b", count: 64),
            "curlSHA256": String(repeating: "c", count: 64),
            "curlCodeHash": String(repeating: "d", count: 40),
            "endpoint": endpoint,
            "consumer": "railway-production-openai-key",
            "projectID": ConsumerTarget.projectID,
            "environmentID": ConsumerTarget.environmentID,
            "serviceID": ConsumerTarget.serviceID,
            "variable": "OPENAI_API_KEY"
        ]
        let envelopeData = try json(envelopeObject)
        let envelope = try HttpEnvelope.decode(envelopeData, now: now, actualHash: codeHash)
        let scopeObject: [String: Any] = [
            "captureRunID": captureRunID,
            "slotID": slotID,
            "notBefore": now - 10,
            "operationRoot": operationRoot,
            "httpRunIDs": httpRunIDs
        ]
        let selectedScope = try HttpRunScope.decode(scopeObject)
        let operationDirectory = URL(fileURLWithPath: operationRoot).appendingPathComponent("http-op-" + runID)
        let captureDirectory = URL(fileURLWithPath: operationRoot).appendingPathComponent("http-op-" + captureDirectoryRunID)
        try check(selectedScope.admits(envelope, directory: operationDirectory), "selected build scope admits exact capture, slot, run ID and directory")
        try check(selectedScope.admitsCaptureDirectory(captureDirectory), "scope fixes the capture directory to its first run ID")
        try check(!selectedScope.admitsCaptureDirectory(operationDirectory), "HTTP operation directory cannot replace the capture directory")
        let priorCaptureID = freshUUID(excluding: [captureRunID, slotID])
        let priorSlotID = freshUUID(excluding: [captureRunID, slotID, priorCaptureID])
        let priorScope = HttpRunScope(captureRunID: priorCaptureID, slotID: priorSlotID,
            notBefore: now - 300, operationRoot: operationRoot, httpRunIDs: httpRunIDs)
        try check(!priorScope.admits(envelope, directory: operationDirectory), "recent capture from another build scope refused")
        let futureScope = HttpRunScope(captureRunID: captureRunID, slotID: slotID, notBefore: now + 1,
            operationRoot: operationRoot, httpRunIDs: httpRunIDs)
        try check(!futureScope.admits(envelope, directory: operationDirectory), "operation before selected build scope refused")
        let unlistedRunID = freshUUID(excluding: Set(httpRunIDs).union([captureRunID, slotID]))
        var unlistedEnvelopeObject = envelopeObject
        unlistedEnvelopeObject["runID"] = unlistedRunID
        let unlistedEnvelope = try HttpEnvelope.decode(json(unlistedEnvelopeObject), now: now, actualHash: codeHash)
        let freshUnlistedDirectory = URL(fileURLWithPath: operationRoot).appendingPathComponent("http-op-" + unlistedRunID)
        try check(!selectedScope.admits(unlistedEnvelope, directory: freshUnlistedDirectory), "fresh unlisted run ID and directory refused by scope admission")
        try check(!selectedScope.admits(envelope, directory: freshUnlistedDirectory), "listed run ID cannot be replayed from a fresh directory")

        // The strict parser must reject duplicate members before model selection.
        let simpleObject = try StrictJSON.object(Data(#"{"alpha":1,"nested":{"ok":true}}"#.utf8))
        try check(simpleObject["alpha"] as? Int == 1, "strict JSON accepts ordinary object")
        try check(rejects { _ = try StrictJSON.object(Data(#"{"alpha":1,"alpha":2}"#.utf8)) }, "strict JSON rejects duplicate root member")
        try check(rejects { _ = try StrictJSON.object(Data(#"{"nested":{"ok":true,"ok":false}}"#.utf8)) }, "strict JSON rejects nested duplicate member")
        try check(rejects { _ = try StrictJSON.object(Data("[]".utf8)) }, "strict JSON requires an object")
        try check(rejects { _ = try StrictJSON.object(Data("not-json".utf8)) }, "strict JSON rejects malformed input")
        let oversized = Data(("{\"padding\":\"" + String(repeating: "x", count: 16384) + "\"}").utf8)
        try check(rejects { _ = try StrictJSON.object(oversized) }, "strict JSON enforces input bound")
        try check(rejects { _ = try StrictJSON.object(Data(#"{"name":1,"\u006eame":2}"#.utf8)) }, "escaped duplicate key refused")
        try check(rejects { _ = try StrictJSON.object(Data(#"{"ok":true} trailing"#.utf8)) }, "trailing bytes refused")
        let deepObject = String(repeating: "{\"x\":", count: 18) + "true" + String(repeating: "}", count: 18)
        try check(rejects { _ = try StrictJSON.object(Data(deepObject.utf8)) }, "deep nesting refused")
        let arrayObject = try StrictJSON.object(Data(#"{"array":[1,true,null,"escaped\"text",{"nested":false}]}"#.utf8))
        try check(arrayObject["array"] as? [Any] != nil, "bounded array and string structure accepted")

        // Select only the exact public OAuth access-token fixture. Legacy and
        // refresh fields may be present in the public schema but never substitute.
        let auth = try SyntheticAuth.decode(validAuthData, now: now, operationExpiry: envelope.expiresAt)
        try check(auth.token == authToken && auth.expiresAt == now + 100, "exact public access token selected")
        let minimalAuthData = try authData(includeLegacy: false, includeRefresh: false)
        let minimalAuth = try SyntheticAuth.decode(minimalAuthData, now: now, operationExpiry: envelope.expiresAt)
        try check(minimalAuth.token == authToken, "optional legacy and refresh fields are unnecessary")
        try check(rejects { _ = try SyntheticAuth.decode(authData(includeAccessToken: false), now: now, operationExpiry: envelope.expiresAt) }, "missing access token refused")
        try check(rejects { _ = try SyntheticAuth.decode(authData(includeExpiry: false), now: now, operationExpiry: envelope.expiresAt) }, "missing expiry refused")
        try check(rejects { _ = try SyntheticAuth.decode(authData(accessToken: legacyToken), now: now, operationExpiry: envelope.expiresAt) }, "legacy token cannot substitute")
        try check(rejects { _ = try SyntheticAuth.decode(authData(accessToken: refreshToken), now: now, operationExpiry: envelope.expiresAt) }, "refresh token cannot substitute")
        try check(rejects { _ = try SyntheticAuth.decode(authData(accessToken: "REAL_OR_UNKNOWN_TOKEN"), now: now, operationExpiry: envelope.expiresAt) }, "unknown token refused")
        try check(rejects { _ = try SyntheticAuth.decode(authData(extraUser: ["token": "OTHER_LEGACY_TOKEN"]), now: now, operationExpiry: envelope.expiresAt) }, "wrong legacy fixture refused")
        try check(rejects { _ = try SyntheticAuth.decode(authData(extraUser: ["refreshToken": "OTHER_REFRESH_TOKEN"]), now: now, operationExpiry: envelope.expiresAt) }, "wrong refresh fixture refused")
        try check(rejects { _ = try SyntheticAuth.decode(authData(expiry: now + 60), now: now, operationExpiry: now + 60) }, "sixty-second expiry margin is strict")
        try check(rejects { _ = try SyntheticAuth.decode(authData(expiry: now + 99), now: now, operationExpiry: now + 100) }, "token must cover operation expiry")
        let maximumLifetime = try SyntheticAuth.decode(authData(expiry: now + 3600), now: now, operationExpiry: now + 100)
        try check(maximumLifetime.expiresAt == now + 3600, "one-hour token boundary accepted")
        try check(rejects { _ = try SyntheticAuth.decode(authData(expiry: now + 3601), now: now, operationExpiry: now + 100) }, "token lifetime beyond one hour refused")
        try check(rejects { _ = try SyntheticAuth.decode(authData(expiry: true), now: now, operationExpiry: now + 100) }, "boolean expiry is not an integer")
        try check(rejects { _ = try SyntheticAuth.decode(authData(expiry: Double(now) + 100.5), now: now, operationExpiry: now + 100) }, "fractional expiry refused")
        try check(rejects { _ = try SyntheticAuth.decode(authData(expiry: String(now + 100)), now: now, operationExpiry: now + 100) }, "string expiry refused")
        try check(rejects { _ = try SyntheticAuth.decode(authData(extraRoot: ["accessToken": authToken]), now: now, operationExpiry: envelope.expiresAt) }, "unknown auth root member refused")
        try check(rejects { _ = try SyntheticAuth.decode(authData(extraUser: ["access_token": authToken]), now: now, operationExpiry: envelope.expiresAt) }, "snake-case auth alias refused")
        try check(rejects { _ = try SyntheticAuth.decode(authData(extraUser: ["scope": "project:admin"]), now: now, operationExpiry: envelope.expiresAt) }, "local scope claim is not accepted")
        let duplicateAuth = Data("{\"user\":{\"accessToken\":\"ACTIVE054_PUBLIC_AUTH\",\"accessToken\":\"PUBLIC_LEGACY_UNUSED\",\"tokenExpiresAt\":\(now + 100)}}".utf8)
        try check(rejects { _ = try SyntheticAuth.decode(duplicateAuth, now: now, operationExpiry: envelope.expiresAt) }, "duplicate access token refused")
        let integralFloatAuth = Data("{\"user\":{\"accessToken\":\"ACTIVE054_PUBLIC_AUTH\",\"tokenExpiresAt\":2000000100.0}}".utf8)
        try check(rejects { _ = try SyntheticAuth.decode(integralFloatAuth, now: now, operationExpiry: envelope.expiresAt) }, "integral float expiry refused")

        // Bind one loopback HTTPS endpoint and one receipt to the captured item.
        try check(envelope.endpoint == endpoint && envelope.active(at: now), "fixed loopback HTTPS envelope admitted")
        try check(rejects { _ = try HttpEnvelope.decode(envelopeData, now: now, actualHash: String(repeating: "e", count: 40)) }, "wrong native code hash refused")
        func rejectsEnvelope(_ changes: [String: Any]) throws -> Bool {
            var object = envelopeObject
            for (key, value) in changes { object[key] = value }
            return rejects { _ = try HttpEnvelope.decode(json(object), now: now, actualHash: codeHash) }
        }
        for changes: [String: Any] in [
            ["version": true], ["mode": "production"], ["operation": "other"],
            ["consumer": "arbitrary"], ["variable": "OTHER"],
            ["projectID": "wrong"], ["environmentID": "wrong"], ["serviceID": "wrong"],
            ["runID": "not-a-uuid"], ["runID": captureRunID], ["codeHash": String(repeating: "e", count: 40)],
            ["issuedAt": now + 1], ["expiresAt": now], ["receiptSHA256": "bad"],
            ["authSHA256": "bad"], ["caSHA256": "bad"], ["curlSHA256": "bad"], ["curlCodeHash": "bad"],
            ["endpoint": "http://127.0.0.1:45678/graphql/v2"],
            ["endpoint": "https://localhost:45678/graphql/v2"],
            ["endpoint": "https://127.0.0.1:1023/graphql/v2"],
            ["endpoint": "https://127.0.0.1:65536/graphql/v2"],
            ["endpoint": "https://127.0.0.1/graphql/v2"],
            ["endpoint": "https://127.0.0.1:45678/other"],
            ["endpoint": "https://user@127.0.0.1:45678/graphql/v2"],
            ["extra": "field"]
        ] {
            try check(try rejectsEnvelope(changes), "invalid HTTP envelope refused")
        }
        for port in [1024, 65535] {
            var object = envelopeObject
            object["endpoint"] = "https://127.0.0.1:\(port)/graphql/v2"
            let accepted = try HttpEnvelope.decode(json(object), now: now, actualHash: codeHash)
            try check(accepted.endpoint.contains(":\(port)/"), "loopback port boundary accepted")
        }
        let duplicateEnvelopeText = String(data: envelopeData, encoding: .utf8)!
            .replacingOccurrences(of: "\"operation\":\"loopback-http\"", with: "\"operation\":\"loopback-http\",\"operation\":\"loopback-http\"")
        try check(rejects { _ = try HttpEnvelope.decode(Data(duplicateEnvelopeText.utf8), now: now, actualHash: codeHash) }, "duplicate envelope member refused")

        let selectedReceipt = try envelope.receipt(receiptData)
        try check(selectedReceipt.captureRunID == captureRunID && selectedReceipt.slotID == slotID, "receipt binds capture and slot")
        try check(selectedReceipt.codeHash == codeHash && selectedReceipt.savedAt == now - 2, "receipt binds native code and saved time")
        try check(rejects { _ = try envelope.receipt(receiptData + Data([0])) }, "receipt digest mismatch refused")
        var wrongCaptureReceipt = try JSONSerialization.jsonObject(with: receiptData) as! [String: Any]
        wrongCaptureReceipt["captureRunID"] = UUID().uuidString.lowercased()
        try check(rejects { _ = try envelope.receipt(json(wrongCaptureReceipt)) }, "wrong receipt capture refused")
        var wrongReceiptObject = try JSONSerialization.jsonObject(with: receiptData) as! [String: Any]
        wrongReceiptObject["slotID"] = UUID().uuidString.lowercased()
        try check(rejects { _ = try envelope.receipt(json(wrongReceiptObject)) }, "wrong receipt slot refused")
        var wrongCodeReceipt = try JSONSerialization.jsonObject(with: receiptData) as! [String: Any]
        wrongCodeReceipt["codeHash"] = String(repeating: "e", count: 40)
        try check(rejects { _ = try envelope.receipt(json(wrongCodeReceipt)) }, "wrong receipt code hash refused")
        var lateReceiptObject = try JSONSerialization.jsonObject(with: receiptData) as! [String: Any]
        lateReceiptObject["savedAt"] = now
        try check(rejects { _ = try envelope.receipt(json(lateReceiptObject)) }, "receipt after operation issue refused")
        let duplicateReceiptText = String(data: receiptData, encoding: .utf8)!
            .replacingOccurrences(of: "\"savedAt\":\(now - 2)", with: "\"savedAt\":\(now - 2),\"savedAt\":\(now - 2)")
        try check(rejects { _ = try envelope.receipt(Data(duplicateReceiptText.utf8)) }, "duplicate receipt member refused")
        var booleanReceiptObject = try JSONSerialization.jsonObject(with: receiptData) as! [String: Any]
        booleanReceiptObject["savedAt"] = true
        try check(rejects { _ = try envelope.receipt(json(booleanReceiptObject)) }, "Boolean receipt time refused")
        let creationWindow = try CaptureProof.validate(captureProofData, receiptData: receiptData, resultData: captureResultData, envelope: envelope)
        try check(creationWindow.contains(Double(now - 2)), "capture proof binds item creation window")
        try check(!creationWindow.contains(Double(now - 100)), "prior item creation is outside capture window")
        for edit: [String: Any] in [["captureRunID": runID], ["slotID": runID], ["codeHash": String(repeating: "e", count: 40)],
            ["savedAt": now], ["captureIssuedAt": now], ["captureExpiresAt": now + 1000], ["captureIssuedAt": true], ["extra": true]] {
            var proof = try StrictJSON.object(captureProofData)
            for (key, value) in edit { proof[key] = value }
            let bytes = try json(proof); var bound = envelopeObject; bound["captureProofSHA256"] = BridgeDigest.hex(bytes)
            let changed = try HttpEnvelope.decode(json(bound), now: now, actualHash: codeHash)
            try check(rejects { _ = try CaptureProof.validate(bytes, receiptData: receiptData, resultData: captureResultData, envelope: changed) }, "capture proof identity and time refused after matching digest")
        }
        let staleReceipt = CustodyReceipt(captureRunID: captureRunID, slotID: slotID, codeHash: codeHash, savedAt: now - 4000, persistentReference: savedReceipt.persistentReference)
        let staleBytes = try staleReceipt.encode(); var staleObject = envelopeObject; staleObject["receiptSHA256"] = BridgeDigest.hex(staleBytes)
        let stale = HttpSession(envelope: try HttpEnvelope.decode(json(staleObject), now: now, actualHash: codeHash))
        var staleReads = 0
        stale.run(receiptData: staleBytes, authData: validAuthData, now: { now }, read: { _ in staleReads += 1; return publicValue }, consume: { _, _ in HttpTransportResult(accepted: true, childLaunched: true) })
        try check(stale.state == .receiptRejected && staleReads == 0 && !stale.childLaunched, "stale prior receipt never reaches data read")
        // Rebind the public digest so these cases reach receipt field validation,
        // rather than passing only because any byte change mismatches a hash.
        for edit: [String: Any] in [["captureRunID": runID], ["slotID": runID], ["codeHash": String(repeating: "e", count: 40)],
            ["savedAt": now], ["savedAt": true], ["mode": "production"], ["persistentReference": ""], ["extra": true]] {
            var altered = try JSONSerialization.jsonObject(with: receiptData) as! [String: Any]
            for (key, value) in edit { altered[key] = value }
            let bytes = try json(altered)
            var bound = envelopeObject; bound["receiptSHA256"] = BridgeDigest.hex(bytes)
            let rebound = try HttpEnvelope.decode(json(bound), now: now, actualHash: codeHash)
            try check(rejects { _ = try rebound.receipt(bytes) }, "wrong receipt fields rejected after matching digest")
        }

        // Curl config is generated from synthetic inputs only; credentials never
        // enter argv and the JSON mutation remains one slot with deploys skipped.
        let config = try HttpPolicy.configuration(value: publicValue, auth: auth, envelope: envelope)
        let configText = String(data: config, encoding: .utf8)!
        try check(configText.contains(endpoint), "curl config pins exact endpoint")
        try check(configText.contains("Authorization: Bearer \(authToken)"), "synthetic auth exists only in private config")
        try check(configText.contains("Active054VariableUpsert") && configText.contains("variableUpsert"), "singleton mutation selected")
        try check(configText.contains(ConsumerTarget.projectID) && configText.contains(ConsumerTarget.environmentID) && configText.contains(ConsumerTarget.serviceID), "request binds exact target IDs")
        try check(configText.contains("OPENAI_API_KEY") && configText.contains(slotID), "request binds exact variable and captured sentinel")
        try check(configText.contains("skipDeploys") && configText.contains("true"), "request skips deployment")
        try check(configText.contains("\\\"skipDeploys\\\":true") && configText.contains("\\\"name\\\":\\\"OPENAI_API_KEY\\\""), "request body has exact singleton fields")
        try check(!configText.contains("replace"), "request never replaces collection")
        try check(!configText.contains(legacyToken) && !configText.contains(refreshToken), "legacy and refresh fixtures are excluded")
        try check(rejects { _ = try HttpPolicy.configuration(value: Data("not-the-slot-sentinel".utf8), auth: auth, envelope: envelope) }, "non-sentinel value refused")
        try check(rejects { _ = try HttpPolicy.configuration(value: Data((String(decoding: publicValue, as: UTF8.self) + "x").utf8), auth: auth, envelope: envelope) }, "modified sentinel refused")
        let wrongSyntheticAuth = SyntheticAuth(token: "NOT_THE_PUBLIC_FIXTURE", expiresAt: auth.expiresAt)
        try check(rejects { _ = try HttpPolicy.configuration(value: publicValue, auth: wrongSyntheticAuth, envelope: envelope) }, "non-public auth refused by policy")
        let quoted = HttpPolicy.quoted("a\"b\\c\n")
        try check(quoted.first == "\"" && quoted.last == "\"", "curl string is quoted")
        try check(quoted.contains("\\\"") && quoted.contains("\\\\") && quoted.contains("\\n") && !quoted.contains("\n"), "curl quoting escapes quote slash and newline")

        let caPath = "/private/tmp/active054-public-ca.pem"
        let arguments = HttpPolicy.arguments(caPath: caPath)
        func after(_ flag: String) -> String? {
            guard let index = arguments.firstIndex(of: flag), arguments.index(after: index) < arguments.endIndex else { return nil }
            return arguments[arguments.index(after: index)]
        }
        try check(arguments.first == "--disable", "curl disables default config first")
        try check(arguments.contains("--http1.1") && after("--proto") == "=https" && after("--proto-redir") == "=https", "curl is HTTPS HTTP1.1 only")
        try check(arguments.contains("--no-location") && arguments.contains("--no-location-trusted") && after("--max-redirs") == "0", "curl refuses redirects")
        try check(after("--retry") == "0", "curl retry count is zero")
        try check(after("--proxy") == "" && after("--noproxy") == "*", "curl has no proxy fallback")
        try check(arguments.contains("--no-netrc") && arguments.contains("--globoff") && arguments.contains("--disallow-username-in-url"), "curl disables ambient auth and URL expansion")
        try check(arguments.contains("--no-sessionid") && arguments.contains("--no-keepalive") && arguments.contains("--silent") && arguments.contains("--show-error"), "curl transport flags are fixed")
        try check(arguments.contains("--tlsv1.2") && after("--connect-timeout") == "1" && after("--max-time") == "3" && after("--max-filesize") == "4096", "curl limits TLS and transfer")
        try check(after("--cacert") == caPath && arguments.suffix(2).elementsEqual(["--config", "-"]), "curl uses pinned CA and private stdin config")
        try check(arguments.contains("--write-out") && arguments.contains("\n__ACTIVE054_HTTP__%{http_code}\n"), "curl emits fixed status delimiter")
        let argumentText = arguments.joined(separator: " ")
        try check(!argumentText.contains(authToken) && !argumentText.contains(String(decoding: publicValue, as: UTF8.self)) && !argumentText.contains(endpoint), "auth value and endpoint absent from argv")
        try check(!arguments.contains("--user") && !arguments.contains("--user-agent") && !arguments.contains("--oauth2-bearer"), "no alternate auth argument")

        let acceptedBody = Data(#"{"data":{"variableUpsert":true}}"#.utf8)
        try check(HttpPolicy.accepted(exit: 0, status: 200, body: acceptedBody), "exact Boolean mutation success accepted")
        for (exit, status, body, name) in [
            (Int32(1), 200, acceptedBody, "nonzero curl exit refused"),
            (Int32(0), 201, acceptedBody, "non-200 HTTP refused"),
            (Int32(0), 200, Data(#"{"data":{"variableUpsert":false}}"#.utf8), "false mutation refused"),
            (Int32(0), 200, Data(#"{"data":{"variableUpsert":1}}"#.utf8), "numeric truthy result refused"),
            (Int32(0), 200, Data(#"{"data":{"variableUpsert":true},"extra":null}"#.utf8), "extra response member refused"),
            (Int32(0), 200, Data(#"{"data":{"variableUpsert":true},"errors":[]}"#.utf8), "errors member refused"),
            (Int32(0), 200, Data(#"{"data":{"variableUpsert":true,"extra":1}}"#.utf8), "extra data refused"),
            (Int32(0), 200, Data(#"{"data":{"variableUpsert":true,"variableUpsert":true}}"#.utf8), "duplicate mutation result refused"),
            (Int32(0), 200, Data(#"{"data":{"variableUpsert":true},"data":{"variableUpsert":true}}"#.utf8), "duplicate data result refused"),
            (Int32(0), 200, Data("not-json".utf8), "malformed response refused"),
            (Int32(0), 200, Data(("echo " + String(decoding: publicValue, as: UTF8.self)).utf8), "echo response refused")
        ] {
            try check(!HttpPolicy.accepted(exit: exit, status: status, body: body), name)
        }

        // Session tests inject only synthetic reads and an in-memory transport
        // result. They create no curl process, Keychain item, or network request.
        var reads = 0, consumers = 0
        let success = HttpSession(envelope: envelope)
        success.run(receiptData: receiptData, authData: validAuthData, now: { now }, read: { receipt in
            reads += 1
            return receipt.slotID == slotID ? publicValue : nil
        }, consume: { value, selectedAuth in
            consumers += 1
            return HttpTransportResult(accepted: value == publicValue && selectedAuth.token == authToken, childLaunched: true)
        })
        success.run(receiptData: receiptData, authData: validAuthData, now: { now }, read: { _ in reads += 1; return publicValue }, consume: { _, _ in consumers += 1; return HttpTransportResult(accepted: true, childLaunched: true) })
        try check(success.state == .fixtureAccepted && reads == 1 && consumers == 1, "one-shot synthetic session accepted once")
        try check(success.readerAttempted && success.consumerAttempted && success.childLaunched, "successful session records each boundary")

        var deniedReads = 0
        let badReceipt = HttpSession(envelope: envelope)
        badReceipt.run(receiptData: receiptData + Data([0]), authData: validAuthData, now: { now }, read: { _ in deniedReads += 1; return publicValue }, consume: { _, _ in HttpTransportResult(accepted: true, childLaunched: true) })
        try check(badReceipt.state == .receiptRejected && deniedReads == 0 && !badReceipt.readerAttempted, "receipt fails before item read")
        let badAuthData = try authData(accessToken: legacyToken)
        let badAuth = HttpSession(envelope: envelope)
        badAuth.run(receiptData: receiptData, authData: badAuthData, now: { now }, read: { _ in deniedReads += 1; return publicValue }, consume: { _, _ in HttpTransportResult(accepted: true, childLaunched: true) })
        try check(badAuth.state == .authRejected && deniedReads == 0, "auth fails before item read")
        var reboundAuthObject = envelopeObject; reboundAuthObject["authSHA256"] = BridgeDigest.hex(badAuthData)
        let reboundAuth = HttpSession(envelope: try HttpEnvelope.decode(json(reboundAuthObject), now: now, actualHash: codeHash))
        reboundAuth.run(receiptData: receiptData, authData: badAuthData, now: { now }, read: { _ in deniedReads += 1; return publicValue }, consume: { _, _ in HttpTransportResult(accepted: true, childLaunched: true) })
        try check(reboundAuth.state == .authRejected && deniedReads == 0, "invalid auth rejected even after matching digest")
        let readDenied = HttpSession(envelope: envelope)
        readDenied.run(receiptData: receiptData, authData: validAuthData, now: { now }, read: { _ in nil }, consume: { _, _ in HttpTransportResult(accepted: true, childLaunched: true) })
        try check(readDenied.state == .readDenied && !readDenied.consumerAttempted && !readDenied.childLaunched, "read denial prevents curl")
        let wrongValue = HttpSession(envelope: envelope)
        wrongValue.run(receiptData: receiptData, authData: validAuthData, now: { now }, read: { _ in Data("wrong synthetic bytes".utf8) }, consume: { _, _ in HttpTransportResult(accepted: true, childLaunched: true) })
        try check(wrongValue.state == .valueMismatch && !wrongValue.consumerAttempted, "wrong item bytes prevent curl")
        var time = now
        let expiresAfterRead = HttpSession(envelope: envelope)
        expiresAfterRead.run(receiptData: receiptData, authData: validAuthData, now: { time }, read: { _ in time = envelope.expiresAt; return publicValue }, consume: { _, _ in HttpTransportResult(accepted: true, childLaunched: true) })
        try check(expiresAfterRead.state == .expired && !expiresAfterRead.consumerAttempted, "operation expiry after read prevents curl")
        let refused = HttpSession(envelope: envelope)
        refused.run(receiptData: receiptData, authData: validAuthData, now: { now }, read: { _ in publicValue }, consume: { _, _ in HttpTransportResult(accepted: false, childLaunched: false) })
        try check(refused.state == .transportRefused && refused.childLaunched == false, "pre-launch refusal is terminal")
        let unknown = HttpSession(envelope: envelope)
        var launches = 0
        unknown.run(receiptData: receiptData, authData: validAuthData, now: { now }, read: { _ in publicValue }, consume: { _, _ in launches += 1; return HttpTransportResult(accepted: false, childLaunched: true) })
        unknown.run(receiptData: receiptData, authData: validAuthData, now: { now }, read: { _ in publicValue }, consume: { _, _ in launches += 1; return HttpTransportResult(accepted: true, childLaunched: true) })
        try check(unknown.state == .deliveryUnknown && launches == 1, "launched unknown delivery cannot replay")
        let cancelled = HttpSession(envelope: envelope)
        cancelled.cancel()
        cancelled.run(receiptData: receiptData, authData: validAuthData, now: { now }, read: { _ in deniedReads += 1; return publicValue }, consume: { _, _ in HttpTransportResult(accepted: true, childLaunched: true) })
        try check(cancelled.state == .cancelled && deniedReads == 0, "cancelled session does not read")
        let timerExpired = HttpSession(envelope: envelope)
        timerExpired.expire(now: envelope.expiresAt)
        timerExpired.run(receiptData: receiptData, authData: validAuthData, now: { envelope.expiresAt }, read: { _ in deniedReads += 1; return publicValue }, consume: { _, _ in HttpTransportResult(accepted: true, childLaunched: true) })
        try check(timerExpired.state == .expired && deniedReads == 0, "expired session does not read")
        let unprotected = HttpSession(envelope: envelope)
        unprotected.protectionFailed()
        unprotected.run(receiptData: receiptData, authData: validAuthData, now: { now }, read: { _ in deniedReads += 1; return publicValue }, consume: { _, _ in HttpTransportResult(accepted: true, childLaunched: true) })
        try check(unprotected.state == .protectionUnavailable && deniedReads == 0, "protection failure prevents read")

        print("PASS: \(cases) HTTP/auth model and session contract cases; no process, Keychain or network")
    }

    private static func fileContracts(path: String) throws {
        let fm = FileManager.default, root = URL(fileURLWithPath: path).standardizedFileURL
        guard root.path == path, root.path == root.resolvingSymlinksInPath().path,
              !fm.fileExists(atPath: path) else { throw CaptureError.unsafeFile }
        try fm.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        var cases = 0
        func check(_ value: Bool) throws { guard value else { throw CaptureError.invalidEnvelope }; cases += 1 }
        func refused(_ action: () throws -> Void) -> Bool { do { try action(); return false } catch { return true } }
        func folder(_ name: String) throws -> URL {
            let url = root.appendingPathComponent(name)
            try fm.createDirectory(at: url, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700]); return url
        }
        let data = Data("Public fixture, not an actual credential.".utf8)
        let safe = try folder("safe"), file = safe.appendingPathComponent("synthetic-auth.json")
        try SafeMetadata.write(data, to: file.path)
        try check(try HttpFixtureFiles.load("synthetic-auth.json", directory: safe) == data)
        try check(refused { _ = try HttpFixtureFiles.load("config.json", directory: safe) })
        try check(refused { _ = try HttpFixtureFiles.load("../synthetic-auth.json", directory: safe) })
        try fm.setAttributes([.posixPermissions: 0o644], ofItemAtPath: file.path)
        try check(refused { _ = try HttpFixtureFiles.load("synthetic-auth.json", directory: safe) })
        let link = try folder("symlink"), original = link.appendingPathComponent("public-original.json")
        try SafeMetadata.write(data, to: original.path)
        try fm.createSymbolicLink(at: link.appendingPathComponent("synthetic-auth.json"), withDestinationURL: original)
        try check(refused { _ = try HttpFixtureFiles.load("synthetic-auth.json", directory: link) })
        let parentAlias = root.appendingPathComponent("parent-alias")
        try fm.createSymbolicLink(at: parentAlias, withDestinationURL: link)
        try check(refused { _ = try HttpFixtureFiles.load("synthetic-auth.json", directory: parentAlias) })
        let huge = try folder("oversize")
        guard fm.createFile(atPath: huge.appendingPathComponent("fixture-ca.pem").path, contents: Data(repeating: 65, count: 16385), attributes: [.posixPermissions: 0o600]) else { throw CaptureError.unsafeFile }
        try check(refused { _ = try HttpFixtureFiles.load("fixture-ca.pem", directory: huge) })
        let unsafeParent = try folder("unsafe-parent")
        try SafeMetadata.write(data, to: unsafeParent.appendingPathComponent("synthetic-auth.json").path)
        try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: unsafeParent.path)
        try check(refused { _ = try HttpFixtureFiles.load("synthetic-auth.json", directory: unsafeParent) })
        let claimFolder = try folder("claim"), run = UUID().uuidString.lowercased()
        try HttpOnceClaim.create(directory: claimFolder, runID: run)
        let claim = claimFolder.appendingPathComponent("http-" + run + ".attempt"), before = try Data(contentsOf: claim)
        try check(refused { try HttpOnceClaim.create(directory: claimFolder, runID: run) })
        try check(try Data(contentsOf: claim) == before)
        try check(refused { try HttpOnceClaim.create(directory: claimFolder, runID: "../bad") })
        let notAuthority = root.appendingPathComponent("public-unrelated.json")
        try SafeMetadata.write(data, to: notAuthority.path)
        let captureRunID = UUID().uuidString.lowercased(), slotID = UUID().uuidString.lowercased()
        var runIDs: [String] = []
        while runIDs.count < 3 {
            let candidate = UUID().uuidString.lowercased()
            if candidate != captureRunID && candidate != slotID && !runIDs.contains(candidate) { runIDs.append(candidate) }
        }
        let scope = HttpRunScope(captureRunID: captureRunID, slotID: slotID, notBefore: 1_999_999_000,
            operationRoot: root.path, httpRunIDs: runIDs)
        try check(refused { _ = try HttpAdmission.load(path: notAuthority.path, actualHash: String(repeating: "a", count: 40), now: 2_000_000_000, scope: scope) })
        print("PASS: \(cases) HTTP private-file and one-use contracts; fixtures retained, no Keychain/network")
    }

    private static func runRequestFixture(path: String) {
        let now = Int64(Date().timeIntervalSince1970)
        do {
            let directory = try HttpAdmission.operationDirectory(path: path)
            let scopePath = directory.deletingLastPathComponent().appendingPathComponent("qualification-scope.json").path
            let scope = try HttpRunScope.decode(StrictJSON.object(EnvelopeFile.load(scopePath)))
            let admission = try HttpAdmission.open(path: path, actualHash: String(repeating: "a", count: 40), now: now, scope: scope)
            let session = HttpSession(envelope: admission.envelope)
            session.run(
                receiptData: admission.receiptData,
                authData: admission.authData,
                now: { Int64(Date().timeIntervalSince1970) },
                read: { _ in Data(("ACTIVE054_NON_SECRET_INPUT_" + admission.envelope.slotID).utf8) },
                consume: { value, auth in HttpTransport.forward(value, auth: auth, admission: admission) }
            )
            emitRequestResult(
                outcome: session.state.rawValue,
                readerAttempted: session.readerAttempted,
                consumerAttempted: session.consumerAttempted,
                childLaunched: session.childLaunched
            )
        } catch {
            emitRequestResult(outcome: "admissionRejected", readerAttempted: false, consumerAttempted: false, childLaunched: false)
        }
    }

    private static func emitRequestResult(outcome: String, readerAttempted: Bool, consumerAttempted: Bool, childLaunched: Bool) {
        let result: [String: Any] = [
            "outcome": outcome,
            "readerAttempted": readerAttempted,
            "consumerAttempted": consumerAttempted,
            "childLaunched": childLaunched,
            "railwayRequest": false
        ]
        if let data = try? JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]) {
            FileHandle.standardOutput.write(data)
            FileHandle.standardOutput.write(Data([0x0a]))
        } else {
            FileHandle.standardOutput.write(Data("{\"outcome\":\"internalFailure\",\"readerAttempted\":false,\"consumerAttempted\":false,\"childLaunched\":false,\"railwayRequest\":false}\n".utf8))
        }
    }
}
