import Foundation
import CoreFoundation
import Darwin
import Security

// Fresh per bundle, sealed in Info.plist. Operation JSON cannot select another
// capture/slot, even if an older receipt is otherwise valid and recent.
struct HttpRunScope {
    let captureRunID: String, slotID: String
    let notBefore: Int64
    let operationRoot: String
    let httpRunIDs: [String]
    static func decode(_ object: [String: Any]) throws -> HttpRunScope {
        guard Set(object.keys) == Set(["captureRunID", "slotID", "notBefore", "operationRoot", "httpRunIDs"]),
              let capture = object["captureRunID"] as? String, BridgeDigest.uuid(capture),
              let slot = object["slotID"] as? String, BridgeDigest.uuid(slot),
              let start = StrictJSON.integer(object["notBefore"]), start > 0,
              let root = object["operationRoot"] as? String, root.hasPrefix("/"),
              URL(fileURLWithPath: root).standardizedFileURL.path == root,
              let runs = object["httpRunIDs"] as? [String], !runs.isEmpty, runs.count <= 96,
              Set(runs).count == runs.count, runs.allSatisfy({ BridgeDigest.uuid($0) && $0 != capture && $0 != slot }) else { throw CaptureError.invalidEnvelope }
        return HttpRunScope(captureRunID: capture, slotID: slot, notBefore: start, operationRoot: root, httpRunIDs: runs)
    }
    static func current() throws -> HttpRunScope {
        let bundle = Bundle.main
        guard bundle.bundleURL.pathExtension == "app" else { throw CaptureError.invalidEnvelope }
        var code: SecStaticCode?
        guard SecStaticCodeCreateWithPath(bundle.bundleURL as CFURL, [], &code) == errSecSuccess, let code,
              SecStaticCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate), nil) == errSecSuccess,
              let object = bundle.object(forInfoDictionaryKey: "EMORAPYQualificationScope") as? [String: Any] else { throw CaptureError.invalidEnvelope }
        let scope = try decode(object)
        // One capture comparison plus at most three distinct retained-item queries.
        guard scope.httpRunIDs.count == 3 else { throw CaptureError.invalidEnvelope }
        return scope
    }
    func admits(_ envelope: HttpEnvelope, directory: URL) -> Bool {
        notBefore > 0 && envelope.captureRunID == captureRunID && envelope.slotID == slotID && envelope.issuedAt >= notBefore &&
            httpRunIDs.contains(envelope.runID) && directory.path == operationRoot + "/http-op-" + envelope.runID
    }
    func admitsCaptureDirectory(_ directory: URL) -> Bool {
        httpRunIDs.first.map { directory.path == operationRoot + "/http-op-" + $0 } ?? false
    }
    func admitsCapture(_ receipt: CustodyReceipt, window: ClosedRange<TimeInterval>) -> Bool {
        receipt.captureRunID == captureRunID && receipt.slotID == slotID && receipt.savedAt >= notBefore && window.lowerBound >= Double(notBefore)
    }
}

struct SyntheticAuth {
    static let publicToken = "ACTIVE054_PUBLIC_AUTH"
    let token: String
    let expiresAt: Int64
    static func decode(_ data: Data, now: Int64, operationExpiry: Int64) throws -> SyntheticAuth {
        let object = try StrictJSON.object(data)
        guard Set(object.keys) == Set(["user"]), let user = object["user"] as? [String: Any],
              Set(user.keys).isSubset(of: Set(["accessToken", "tokenExpiresAt", "token", "refreshToken"])),
              user["accessToken"] as? String == publicToken,
              user["token"] == nil || user["token"] as? String == "PUBLIC_LEGACY_UNUSED",
              user["refreshToken"] == nil || user["refreshToken"] as? String == "PUBLIC_REFRESH_UNUSED",
              let expiry = StrictJSON.integer(user["tokenExpiresAt"]), now > 0,
              now < Int64.max - 3600, expiry > now + 60, expiry >= operationExpiry, expiry <= now + 3600 else { throw CaptureError.invalidEnvelope }
        return SyntheticAuth(token: publicToken, expiresAt: expiry)
    }
    func active(at now: Int64, operationExpiry: Int64) -> Bool {
        now > 0 && now < Int64.max - 60 && token == Self.publicToken && expiresAt > now + 60 && expiresAt >= operationExpiry
    }
}

struct HttpEnvelope {
    let runID: String, captureRunID: String, slotID: String, codeHash: String
    let issuedAt: Int64, expiresAt: Int64
    let receiptSHA256: String, captureResultSHA256: String, captureProofSHA256: String
    let authSHA256: String, caSHA256: String, curlSHA256: String, curlCodeHash: String, endpoint: String
    static func validEndpoint(_ text: String) -> Bool {
        let prefix = "https://127.0.0.1:", suffix = "/graphql/v2"
        guard text.hasPrefix(prefix), text.hasSuffix(suffix) else { return false }
        let middle = String(text.dropFirst(prefix.count).dropLast(suffix.count))
        guard !middle.isEmpty, middle.allSatisfy({ $0 >= "0" && $0 <= "9" }),
              let port = Int(middle), (1024...65535).contains(port), String(port) == middle else { return false }
        return text == prefix + String(port) + suffix
    }
    static func decode(_ data: Data, now: Int64, actualHash: String) throws -> HttpEnvelope {
        let object = try StrictJSON.object(data)
        let keys: Set<String> = ["version", "mode", "operation", "runID", "captureRunID", "slotID", "codeHash", "issuedAt", "expiresAt", "receiptSHA256", "captureResultSHA256", "captureProofSHA256", "authSHA256", "caSHA256", "curlSHA256", "curlCodeHash", "endpoint", "consumer", "projectID", "environmentID", "serviceID", "variable"]
        guard Set(object.keys) == keys, StrictJSON.integer(object["version"]) == 1,
              object["mode"] as? String == "qualification", object["operation"] as? String == "loopback-http",
              object["consumer"] as? String == "railway-production-openai-key",
              object["projectID"] as? String == ConsumerTarget.projectID, object["environmentID"] as? String == ConsumerTarget.environmentID,
              object["serviceID"] as? String == ConsumerTarget.serviceID, object["variable"] as? String == "OPENAI_API_KEY",
              let run = object["runID"] as? String, BridgeDigest.uuid(run),
              let capture = object["captureRunID"] as? String, BridgeDigest.uuid(capture), capture != run,
              let slot = object["slotID"] as? String, BridgeDigest.uuid(slot),
              let code = object["codeHash"] as? String, BridgeDigest.valid(code, count: 40), code == actualHash,
              let issued = StrictJSON.integer(object["issuedAt"]), let expiry = StrictJSON.integer(object["expiresAt"]),
              now > 600, now < Int64.max - 600, issued >= now - 600, issued <= now,
              expiry > now, expiry <= issued + 600,
              let receipt = object["receiptSHA256"] as? String, BridgeDigest.valid(receipt, count: 64),
              let result = object["captureResultSHA256"] as? String, BridgeDigest.valid(result, count: 64),
              let proof = object["captureProofSHA256"] as? String, BridgeDigest.valid(proof, count: 64),
              let auth = object["authSHA256"] as? String, BridgeDigest.valid(auth, count: 64),
              let ca = object["caSHA256"] as? String, BridgeDigest.valid(ca, count: 64),
              let curl = object["curlSHA256"] as? String, BridgeDigest.valid(curl, count: 64),
              let curlCode = object["curlCodeHash"] as? String, BridgeDigest.valid(curlCode, count: 40),
              let endpoint = object["endpoint"] as? String, validEndpoint(endpoint) else { throw CaptureError.invalidEnvelope }
        return HttpEnvelope(runID: run, captureRunID: capture, slotID: slot, codeHash: code, issuedAt: issued, expiresAt: expiry,
            receiptSHA256: receipt, captureResultSHA256: result, captureProofSHA256: proof,
            authSHA256: auth, caSHA256: ca, curlSHA256: curl, curlCodeHash: curlCode, endpoint: endpoint)
    }
    func active(at now: Int64) -> Bool { now >= issuedAt && now < expiresAt }
    func receipt(_ data: Data) throws -> CustodyReceipt {
        guard BridgeDigest.hex(data) == receiptSHA256 else { throw CaptureError.invalidEnvelope }
        let object = try StrictJSON.object(data)
        guard StrictJSON.integer(object["version"]) == 1, let saved = StrictJSON.integer(object["savedAt"]),
              saved >= issuedAt - 3600 else { throw CaptureError.invalidEnvelope }
        return try CustodyReceipt.decode(data, captureRunID: captureRunID, slotID: slotID, codeHash: codeHash, issuedAt: issuedAt)
    }
}

enum CaptureProof {
    static func make(capture: Envelope, receiptData: Data, resultData: Data) throws -> Data {
        _ = try StrictJSON.object(receiptData); _ = try StrictJSON.object(resultData)
        guard CaptureEvidence.accepts(resultData), capture.issuedAt > 0, capture.issuedAt < Int64.max - 600,
              capture.expiresAt > capture.issuedAt, capture.expiresAt <= capture.issuedAt + 600 else { throw CaptureError.invalidEnvelope }
        let receipt = try CustodyReceipt.decode(receiptData, captureRunID: capture.runID, slotID: capture.slotID,
            codeHash: capture.codeHash, issuedAt: capture.expiresAt)
        guard receipt.savedAt >= capture.issuedAt else { throw CaptureError.invalidEnvelope }
        return try JSONSerialization.data(withJSONObject: ["version": 1, "mode": "qualification", "operation": "http-capture-proof",
            "captureRunID": capture.runID, "slotID": capture.slotID, "codeHash": capture.codeHash, "savedAt": receipt.savedAt,
            "captureIssuedAt": capture.issuedAt, "captureExpiresAt": capture.expiresAt,
            "receiptSHA256": BridgeDigest.hex(receiptData), "captureResultSHA256": BridgeDigest.hex(resultData)], options: [.sortedKeys])
    }
    static func validate(_ data: Data, receiptData: Data, resultData: Data, envelope: HttpEnvelope) throws -> ClosedRange<TimeInterval> {
        guard BridgeDigest.hex(data) == envelope.captureProofSHA256,
              BridgeDigest.hex(resultData) == envelope.captureResultSHA256 else { throw CaptureError.invalidEnvelope }
        let object = try StrictJSON.object(data), receipt = try envelope.receipt(receiptData)
        _ = try StrictJSON.object(resultData)
        let keys: Set<String> = ["version", "mode", "operation", "captureRunID", "slotID", "codeHash", "savedAt", "captureIssuedAt", "captureExpiresAt", "receiptSHA256", "captureResultSHA256"]
        guard Set(object.keys) == keys, StrictJSON.integer(object["version"]) == 1,
              object["mode"] as? String == "qualification", object["operation"] as? String == "http-capture-proof",
              object["captureRunID"] as? String == envelope.captureRunID, object["slotID"] as? String == envelope.slotID,
              object["codeHash"] as? String == envelope.codeHash, StrictJSON.integer(object["savedAt"]) == receipt.savedAt,
              object["receiptSHA256"] as? String == envelope.receiptSHA256,
              object["captureResultSHA256"] as? String == envelope.captureResultSHA256, CaptureEvidence.accepts(resultData),
              let issued = StrictJSON.integer(object["captureIssuedAt"]), let expiry = StrictJSON.integer(object["captureExpiresAt"]),
              issued > 0, issued <= receipt.savedAt, issued >= envelope.issuedAt - 3600,
              expiry >= receipt.savedAt, expiry > issued, expiry <= issued + 600 else { throw CaptureError.invalidEnvelope }
        return Double(issued)...Double(expiry)
    }
}

enum HttpFixtureFiles {
    static func load(_ name: String, directory: URL) throws -> Data {
        guard ["synthetic-auth.json", "fixture-ca.pem"].contains(name) else { throw CaptureError.unsafeFile }
        let path = directory.appendingPathComponent(name).standardizedFileURL
        guard path.path == path.resolvingSymlinksInPath().path else { throw CaptureError.unsafeFile }
        var parent = stat()
        guard lstat(directory.path, &parent) == 0, parent.st_uid == getuid(), parent.st_mode & S_IFMT == S_IFDIR,
              parent.st_mode & 0o777 == 0o700 else { throw CaptureError.unsafeFile }
        let fd = open(path.path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { throw CaptureError.unsafeFile }; defer { close(fd) }
        var before = stat()
        guard fstat(fd, &before) == 0, before.st_mode & S_IFMT == S_IFREG, before.st_uid == getuid(),
              [0o400, 0o600].contains(Int(before.st_mode & 0o777)), before.st_size > 0, before.st_size <= 16384 else { throw CaptureError.unsafeFile }
        var result = Data(), buffer = [UInt8](repeating: 0, count: 1024)
        while true {
            let count = read(fd, &buffer, buffer.count)
            if count == 0 { break }
            guard count > 0 else { throw CaptureError.unsafeFile }
            result.append(contentsOf: buffer.prefix(count)); guard result.count <= 16384 else { throw CaptureError.unsafeFile }
        }
        var after = stat()
        guard fstat(fd, &after) == 0, after.st_ino == before.st_ino, after.st_dev == before.st_dev,
              after.st_uid == before.st_uid, after.st_mode == before.st_mode, after.st_size == before.st_size,
              result.count == before.st_size, after.st_mtimespec.tv_sec == before.st_mtimespec.tv_sec,
              after.st_mtimespec.tv_nsec == before.st_mtimespec.tv_nsec else { throw CaptureError.unsafeFile }
        return result
    }
}

enum HttpPolicy {
    static let marker = "\n__ACTIVE054_HTTP__"
    static func quoted(_ value: String) -> String {
        "\"" + value.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
            .replacingOccurrences(of: "\n", with: "\\n").replacingOccurrences(of: "\r", with: "\\r")
            .replacingOccurrences(of: "\t", with: "\\t").replacingOccurrences(of: "\u{b}", with: "\\v") + "\""
    }
    static func arguments(caPath: String) -> [String] {
        ["--disable", "--http1.1", "--proto", "=https", "--proto-redir", "=https", "--no-location", "--no-location-trusted",
            "--max-redirs", "0", "--retry", "0", "--proxy", "", "--noproxy", "*", "--no-netrc", "--globoff",
            "--disallow-username-in-url", "--tlsv1.2", "--connect-timeout", "1", "--max-time", "3", "--max-filesize", "4096",
            "--silent", "--show-error", "--no-sessionid", "--no-keepalive", "--cacert", caPath,
            "--write-out", marker + "%{http_code}\n", "--config", "-"]
    }
    static func configuration(value: Data, auth: SyntheticAuth, envelope: HttpEnvelope) throws -> Data {
        guard value == Data(("ACTIVE054_NON_SECRET_INPUT_" + envelope.slotID).utf8), auth.token == SyntheticAuth.publicToken,
              HttpEnvelope.validEndpoint(envelope.endpoint) else { throw CaptureError.invalidEnvelope }
        let body: [String: Any] = ["operationName": "Active054VariableUpsert",
            "query": "mutation Active054VariableUpsert($input: VariableUpsertInput!) { variableUpsert(input: $input) }",
            "variables": ["input": ["projectId": ConsumerTarget.projectID, "environmentId": ConsumerTarget.environmentID,
                "serviceId": ConsumerTarget.serviceID, "name": "OPENAI_API_KEY", "value": String(decoding: value, as: UTF8.self), "skipDeploys": true]]]
        let encoded = try JSONSerialization.data(withJSONObject: body, options: [.sortedKeys, .withoutEscapingSlashes])
        let config = "request = \"POST\"\nurl = " + quoted(envelope.endpoint) + "\nheader = " + quoted("Authorization: Bearer " + auth.token) +
            "\nheader = \"Content-Type: application/json\"\nheader = \"Expect:\"\ndata-binary = " + quoted(String(decoding: encoded, as: UTF8.self)) + "\n"
        let data = Data(config.utf8); guard data.count <= 16384 else { throw CaptureError.invalidEnvelope }; return data
    }
    static func accepted(exit: Int32, status: Int, body: Data) -> Bool {
        guard exit == 0, status == 200, let object = try? StrictJSON.object(body, maximum: 4096), Set(object.keys) == Set(["data"]),
              let data = object["data"] as? [String: Any], Set(data.keys) == Set(["variableUpsert"]),
              let value = data["variableUpsert"] as? NSNumber, CFGetTypeID(value) == CFBooleanGetTypeID(), value.boolValue else { return false }
        return true
    }
}

struct HttpTransportResult { let accepted: Bool; let childLaunched: Bool }
enum HttpPhase: String { case ready, reading, fixtureAccepted, receiptRejected, authRejected, readDenied, valueMismatch, transportRefused, deliveryUnknown, cancelled, expired, protectionUnavailable }
final class HttpSession {
    let envelope: HttpEnvelope
    private(set) var state: HttpPhase = .ready
    private(set) var readerAttempted = false, consumerAttempted = false, childLaunched = false
    init(envelope: HttpEnvelope) { self.envelope = envelope }
    func run(receiptData: Data, authData: Data, now: () -> Int64, read: (CustodyReceipt) -> Data?, consume: (Data, SyntheticAuth) -> HttpTransportResult) {
        guard state == .ready else { return }
        guard envelope.active(at: now()) else { state = .expired; return }
        guard BridgeDigest.hex(authData) == envelope.authSHA256,
              let auth = try? SyntheticAuth.decode(authData, now: now(), operationExpiry: envelope.expiresAt) else { state = .authRejected; return }
        guard let receipt = try? envelope.receipt(receiptData) else { state = .receiptRejected; return }
        guard envelope.active(at: now()), auth.active(at: now(), operationExpiry: envelope.expiresAt) else { state = .expired; return }
        state = .reading; readerAttempted = true
        guard var value = read(receipt) else { state = .readDenied; return }
        defer { value.resetBytes(in: 0..<value.count) }
        guard value == Data(("ACTIVE054_NON_SECRET_INPUT_" + envelope.slotID).utf8) else { state = .valueMismatch; return }
        guard envelope.active(at: now()), auth.active(at: now(), operationExpiry: envelope.expiresAt) else { state = .expired; return }
        consumerAttempted = true; let result = consume(value, auth); childLaunched = result.childLaunched
        state = result.childLaunched ? (result.accepted ? .fixtureAccepted : .deliveryUnknown) : .transportRefused
    }
    func cancel() { if state == .ready { state = .cancelled } }
    func expire(now: Int64) { if state == .ready && !envelope.active(at: now) { state = .expired } }
    func protectionFailed() { if state == .ready { state = .protectionUnavailable } }
}
