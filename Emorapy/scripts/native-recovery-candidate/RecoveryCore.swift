import Foundation
import Darwin
import Security

enum RecoveryMode: String { case fixture, actual }
enum RecoveryAction: String { case capture, adopt, duplicate }

// Populating this constant is a new reviewed source/CDHash and authority gate.
// A descriptor, CLI argument or environment variable cannot enable real I/O.
struct RecoveryBinding {
    let scope: RecoveryAuthorization
    let expiresAt: Int64
}
enum RecoveryReality {
    static let actual: RecoveryBinding? = nil
    static func permits(_ mode: RecoveryMode) -> Bool { mode == .fixture || actual != nil }
    static let endpoint = "https://backboard.railway.com/graphql/v2"
    static func authPath() throws -> URL {
        guard let entry = getpwuid(getuid()), let home = entry.pointee.pw_dir else { throw CaptureError.unsafeFile }
        return URL(fileURLWithPath: String(cString: home)).appendingPathComponent(".railway/config.json")
    }
}

struct RecoveryScope: Equatable {
    static let bundleID = "com.emorapy.active054.recovery-candidate"
    private static func candidateBundle(_ bundle: Bundle) -> Bool {
        let identifier = bundle.bundleIdentifier ?? ""
        return bundle.bundleURL.pathExtension == "app" && (identifier == bundleID || identifier.hasPrefix(bundleID + "."))
    }
    let root: String, slotID: String, captureRunID: String, duplicateRunID: String
    let adoptRunIDs: [String]
    let providerKeyID: String
    let notBefore: Int64
    var authorization: RecoveryAuthorization? = nil
    var binding: RecoveryIDBinding? = nil
    var bindingSHA256: String = ""
    var bindingIdentity: [[Int64]] = []
    static func decode(_ o: [String: Any]) throws -> RecoveryScope {
        guard Set(o.keys) == ["root", "slotID", "captureRunID", "duplicateRunID", "adoptRunIDs", "providerKeyID", "notBefore"],
              let root = o["root"] as? String, root.hasPrefix("/"), URL(fileURLWithPath: root).standardizedFileURL.path == root,
              let slot = o["slotID"] as? String, BridgeDigest.uuid(slot),
              let capture = o["captureRunID"] as? String, BridgeDigest.uuid(capture),
              let duplicate = o["duplicateRunID"] as? String, BridgeDigest.uuid(duplicate),
              let runs = o["adoptRunIDs"] as? [String], runs.count == 5, runs.allSatisfy(BridgeDigest.uuid),
              Set(runs + [slot, capture, duplicate]).count == 8,
              let provider = o["providerKeyID"] as? String, !provider.isEmpty, provider.utf8.count <= 128,
              provider.utf8.allSatisfy({ (33...126).contains($0) }),
              let start = StrictJSON.integer(o["notBefore"]), start > 0 else { throw CaptureError.invalidEnvelope }
        return RecoveryScope(root: root, slotID: slot, captureRunID: capture, duplicateRunID: duplicate,
            adoptRunIDs: runs, providerKeyID: provider, notBefore: start)
    }
    static func current(mode: RecoveryMode) throws -> RecoveryScope {
        guard RecoveryReality.permits(mode) else { throw CaptureError.invalidEnvelope }
        let bundle = Bundle.main
        guard candidateBundle(bundle) else { throw CaptureError.invalidEnvelope }
        var code: SecStaticCode?
        guard SecStaticCodeCreateWithPath(bundle.bundleURL as CFURL, [], &code) == errSecSuccess, let code,
              SecStaticCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate), nil) == errSecSuccess else { throw CaptureError.invalidEnvelope }
        if let intent = try authorization(mode: mode) {
            let hash = try NativeIdentity.currentHash()
            let (binding, digest, identity) = try RecoveryLateBinding.pinned(intent: intent, codeHash: hash, mode: mode)
            return RecoveryScope(root: intent.root, slotID: intent.slotID, captureRunID: intent.captureRunID,
                duplicateRunID: "", adoptRunIDs: [intent.adoptRunID], providerKeyID: binding.providerKeyID,
                notBefore: intent.grantedAt, authorization: intent, binding: binding, bindingSHA256: digest, bindingIdentity: identity)
        }
        // The historical multi-run map is fixture-only. It cannot become an
        // actual grant even if the source gate is populated in a later build.
        guard mode == .fixture,
              let o = bundle.object(forInfoDictionaryKey: "EMORAPYRecoveryScope") as? [String: Any] else { throw CaptureError.invalidEnvelope }
        let scope = try decode(o)
        guard scope.providerKeyID == "fixture-key-" + scope.slotID else { throw CaptureError.invalidEnvelope }
        return scope
    }
    static func authorization(mode: RecoveryMode) throws -> RecoveryAuthorization? {
        guard RecoveryReality.permits(mode) else { throw CaptureError.invalidEnvelope }
        let bundle = Bundle.main
        guard candidateBundle(bundle) else { throw CaptureError.invalidEnvelope }
        var code: SecStaticCode?
        guard SecStaticCodeCreateWithPath(bundle.bundleURL as CFURL, [], &code) == errSecSuccess, let code,
              SecStaticCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate), nil) == errSecSuccess else { throw CaptureError.invalidEnvelope }
        guard let o = bundle.object(forInfoDictionaryKey: "EMORAPYRecoveryAuthorization") as? [String: Any] else {
            guard mode == .fixture, bundle.bundleIdentifier == bundleID else { throw CaptureError.invalidEnvelope }; return nil
        }
        let intent = try RecoveryAuthorization.decode(o)
        guard bundle.bundleIdentifier == bundleID + "." + intent.slotID else { throw CaptureError.invalidEnvelope }
        _ = try RecoveryLateBinding.rootIdentity(intent)
        if mode == .actual {
            guard let binding = RecoveryReality.actual, intent == binding.scope,
                  Int64(Date().timeIntervalSince1970) < binding.expiresAt else { throw CaptureError.invalidEnvelope }
        }
        return intent
    }
    func run(for action: RecoveryAction, id: String) -> Bool {
        switch action { case .capture: return id == captureRunID
        case .duplicate: return authorization == nil && id == duplicateRunID
        case .adopt: return adoptRunIDs.contains(id) }
    }
    func directory(_ run: String) -> URL { URL(fileURLWithPath: root).appendingPathComponent("op-" + run) }
}

struct RecoveryEnvelope {
    let mode: RecoveryMode, action: RecoveryAction
    let runID: String, captureRunID: String, slotID: String, providerKeyID: String, codeHash: String
    let issuedAt: Int64, expiresAt: Int64
    let endpoint: String, caSHA256: String, curlSHA256: String, curlCodeHash: String
    let receiptSHA256: String, proofSHA256: String
    var bindingSHA256: String = ""
    var completionSHA256: String = ""
    func active(at now: Int64) -> Bool { now >= issuedAt && now < expiresAt }
    static func decode(_ data: Data, now: Int64, actualHash: String, scope: RecoveryScope,
                       mode: RecoveryMode, action: RecoveryAction) throws -> RecoveryEnvelope {
        let o = try StrictJSON.object(data)
        var keys: Set<String> = ["version", "mode", "action", "runID", "captureRunID", "slotID", "providerKeyID", "codeHash", "issuedAt", "expiresAt", "endpoint", "caSHA256", "curlSHA256", "curlCodeHash", "receiptSHA256", "proofSHA256", "actorID", "projectID", "environmentID", "serviceID", "variable"]
        if scope.authorization != nil {
            keys.insert("bindingSHA256"); keys.insert("completionSHA256")
            if let nonce = o["startupNonce"] as? String {
                guard BridgeDigest.uuid(nonce) else { throw CaptureError.invalidEnvelope }
                keys.insert("startupNonce")
            }
        }
        guard Set(o.keys) == keys,
              scope.authorization == nil || o["bindingSHA256"] as? String == scope.bindingSHA256,
              scope.authorization == nil || (action == .adopt
                ? (o["completionSHA256"] as? String).map { BridgeDigest.valid($0, count: 64) } == true
                : o["completionSHA256"] as? String == ""),
              StrictJSON.integer(o["version"]) == 1, o["mode"] as? String == mode.rawValue,
              o["action"] as? String == action.rawValue,
              let run = o["runID"] as? String, scope.run(for: action, id: run),
              o["captureRunID"] as? String == scope.captureRunID, o["slotID"] as? String == scope.slotID,
              o["providerKeyID"] as? String == scope.providerKeyID,
              let hash = o["codeHash"] as? String, hash == actualHash, BridgeDigest.valid(hash, count: 40),
              let issued = StrictJSON.integer(o["issuedAt"]), let expiry = StrictJSON.integer(o["expiresAt"]),
              now > 300, now < Int64.max - 3600, issued >= scope.notBefore, issued <= now, issued >= now - 300,
              expiry > now, expiry <= issued + 300, scope.notBefore < Int64.max - 3600,
              expiry <= scope.notBefore + 3600,
              let endpoint = o["endpoint"] as? String,
              mode == .fixture ? HttpEnvelope.validEndpoint(endpoint) : endpoint == RecoveryReality.endpoint,
              let ca = o["caSHA256"] as? String, mode == .fixture ? BridgeDigest.valid(ca, count: 64) : ca.isEmpty,
              let curl = o["curlSHA256"] as? String, BridgeDigest.valid(curl, count: 64),
              let curlCode = o["curlCodeHash"] as? String, BridgeDigest.valid(curlCode, count: 40),
              let receipt = o["receiptSHA256"] as? String, let proof = o["proofSHA256"] as? String,
              action == .adopt ? BridgeDigest.valid(receipt, count: 64) && BridgeDigest.valid(proof, count: 64) : receipt.isEmpty && proof.isEmpty,
              o["actorID"] as? String == AdoptionPolicy.actorID, o["projectID"] as? String == ConsumerTarget.projectID,
              o["environmentID"] as? String == ConsumerTarget.environmentID,
              o["serviceID"] as? String == ConsumerTarget.serviceID, o["variable"] as? String == "OPENAI_API_KEY",
              action != .duplicate || mode == .fixture else { throw CaptureError.invalidEnvelope }
        if let intent = scope.authorization {
            guard action != .duplicate, issued >= intent.grantedAt,
                  expiry + 30 <= (action == .capture ? intent.captureDeadline : intent.overallDeadline) else { throw CaptureError.invalidEnvelope }
        }
        return RecoveryEnvelope(mode: mode, action: action, runID: run, captureRunID: scope.captureRunID,
            slotID: scope.slotID, providerKeyID: scope.providerKeyID, codeHash: hash, issuedAt: issued, expiresAt: expiry,
            endpoint: endpoint, caSHA256: ca, curlSHA256: curl, curlCodeHash: curlCode, receiptSHA256: receipt, proofSHA256: proof,
            bindingSHA256: scope.bindingSHA256, completionSHA256: o["completionSHA256"] as? String ?? "")
    }
}

enum RecoveryInput {
    static func accepts(_ data: Data, mode: RecoveryMode, slotID: String) -> Bool {
        guard BridgeDigest.uuid(slotID), !data.isEmpty, data.count <= 512, data.allSatisfy({ (33...126).contains($0) }) else { return false }
        return mode == .actual || data == Data(("ACTIVE054_NON_SECRET_INPUT_" + slotID).utf8)
    }
}
struct RecoveryReceipt {
    let mode: RecoveryMode
    let captureRunID: String, slotID: String, providerKeyID: String, codeHash: String
    let savedAt: Int64
    let persistentReference: Data
    var service: String { "emorapy.active054.recovery." + mode.rawValue + "." + slotID }
    var account: String { (mode == .fixture ? "fixture-" : "openai-") + slotID }
    var label: String { "EMORAPY RECOVERY " + mode.rawValue.uppercased() + " " + captureRunID }
    func encode() throws -> Data {
        try JSONSerialization.data(withJSONObject: ["version": 1, "mode": mode.rawValue, "captureRunID": captureRunID,
            "slotID": slotID, "providerKeyID": providerKeyID, "codeHash": codeHash, "savedAt": savedAt,
            "persistentReference": persistentReference.base64EncodedString()], options: .sortedKeys)
    }
    static func decode(_ data: Data) throws -> RecoveryReceipt {
        let o = try StrictJSON.object(data)
        guard Set(o.keys) == ["version", "mode", "captureRunID", "slotID", "providerKeyID", "codeHash", "savedAt", "persistentReference"],
              StrictJSON.integer(o["version"]) == 1, let raw = o["mode"] as? String, let mode = RecoveryMode(rawValue: raw),
              let capture = o["captureRunID"] as? String, BridgeDigest.uuid(capture),
              let slot = o["slotID"] as? String, BridgeDigest.uuid(slot), slot != capture,
              let provider = o["providerKeyID"] as? String, !provider.isEmpty, provider.utf8.count <= 128, provider.utf8.allSatisfy({ (33...126).contains($0) }),
              mode != .fixture || provider == "fixture-key-" + slot || RecoveryIDBinding.validProviderKeyID(provider),
              let hash = o["codeHash"] as? String, BridgeDigest.valid(hash, count: 40),
              let saved = StrictJSON.integer(o["savedAt"]), saved > 0,
              let text = o["persistentReference"] as? String, let ref = Data(base64Encoded: text),
              !ref.isEmpty, ref.count <= 4096, ref.base64EncodedString() == text else { throw CaptureError.invalidEnvelope }
        return RecoveryReceipt(mode: mode, captureRunID: capture, slotID: slot, providerKeyID: provider,
            codeHash: hash, savedAt: saved, persistentReference: ref)
    }
    func matches(_ e: RecoveryEnvelope) -> Bool {
        mode == e.mode && captureRunID == e.captureRunID && slotID == e.slotID && providerKeyID == e.providerKeyID && codeHash == e.codeHash
    }
}

struct RecoveryAuth {
    static let publicToken = "ACTIVE054_PUBLIC_AUTH"
    let token: String, expiresAt: Int64
    static func decode(_ data: Data, mode: RecoveryMode, now: Int64, operationExpiry: Int64) throws -> RecoveryAuth {
        let o = try StrictJSON.object(data, maximum: 65536)
        guard let user = o["user"] as? [String: Any], let token = user["accessToken"] as? String,
              !token.isEmpty, token.utf8.count <= 8192, token.utf8.allSatisfy({ (33...126).contains($0) }),
              mode == .actual || token == publicToken,
              let expiry = StrictJSON.integer(user["tokenExpiresAt"]), now > 0, now < Int64.max - 3600,
              operationExpiry > now, expiry > now + 60, expiry >= operationExpiry, expiry <= now + 3600 else { throw CaptureError.invalidEnvelope }
        return RecoveryAuth(token: token, expiresAt: expiry)
    }
    func active(at now: Int64, operationExpiry: Int64) -> Bool {
        now > 0 && now < Int64.max - 60 && expiresAt > now + 60 && expiresAt >= operationExpiry
    }
}
enum RecoveryRequest {
    static func body(stage: AdoptionStage, value: Data?, mode: RecoveryMode, slotID: String) throws -> Data {
        if stage != .upsert {
            guard value == nil else { throw CaptureError.invalidEnvelope }
            return try AdoptionPolicy.body(stage: stage, value: nil, slotID: slotID)
        }
        guard let value, RecoveryInput.accepts(value, mode: mode, slotID: slotID) else { throw CaptureError.invalidEnvelope }
        return try JSONSerialization.data(withJSONObject: ["operationName": "Active054VariableUpsert",
            "query": "mutation Active054VariableUpsert($input: VariableUpsertInput!) { variableUpsert(input: $input) }",
            "variables": ["input": ["projectId": ConsumerTarget.projectID, "environmentId": ConsumerTarget.environmentID,
                "serviceId": ConsumerTarget.serviceID, "name": "OPENAI_API_KEY", "value": String(decoding: value, as: UTF8.self), "skipDeploys": true]]], options: [.sortedKeys, .withoutEscapingSlashes])
    }
}

enum RecoveryFlowPhase: String {
    case ready, processing, fixtureAccepted, consumerAccepted, expired, authRejected
    case preflightDenied, deliveryUnknown, valueRejected, blocked
}
final class RecoveryFlow {
    let envelope: RecoveryEnvelope
    private(set) var state = RecoveryFlowPhase.ready
    private(set) var authAttempts = 0, valueAttempts = 0, transportAttempts = 0, curlChildren = 0
    init(_ envelope: RecoveryEnvelope) { self.envelope = envelope }
    func run(confirmed: Bool = false, now: () -> Int64, validate: () -> Bool, auth: () -> Data?, value: () -> Data?,
             send: (AdoptionStage, Data?, RecoveryAuth) -> AdoptionReply) {
        guard state == .ready else { return }; state = .processing
        guard confirmed, RecoveryReality.permits(envelope.mode) else { state = .blocked; return }
        func active(_ selected: RecoveryAuth? = nil) -> Bool {
            guard envelope.active(at: now()), selected?.active(at: now(), operationExpiry: envelope.expiresAt) ?? true else { state = .expired; return false }
            guard validate() else { state = .blocked; return false }; return true
        }
        guard active() else { return }; authAttempts += 1
        guard var bytes = auth() else { state = .authRejected; return }
        let selected = try? RecoveryAuth.decode(bytes, mode: envelope.mode, now: now(), operationExpiry: envelope.expiresAt)
        bytes.resetBytes(in: 0..<bytes.count)
        guard let selected else { state = .authRejected; return }
        for stage in [AdoptionStage.actor, .target] {
            guard active(selected) else { return }; transportAttempts += 1
            let reply = send(stage, nil, selected); if reply.childLaunched { curlChildren += 1 }
            guard reply.childLaunched else { state = .blocked; return }
            guard reply.clean else { state = .deliveryUnknown; return }
            guard reply.status == 200 else { state = [401,403].contains(reply.status) ? .preflightDenied : .deliveryUnknown; return }
            guard stage == .actor ? AdoptionPolicy.acceptsActor(reply.body) : AdoptionPolicy.acceptsTarget(reply.body) else { state = .preflightDenied; return }
        }
        guard active(selected) else { return }; valueAttempts += 1
        guard var data = value() else { state = .valueRejected; return }; defer { data.resetBytes(in: 0..<data.count) }
        guard RecoveryInput.accepts(data, mode: envelope.mode, slotID: envelope.slotID) else { state = .valueRejected; return }
        guard active(selected) else { return }; transportAttempts += 1
        let reply = send(.upsert, data, selected); if reply.childLaunched { curlChildren += 1 }
        guard reply.childLaunched else { state = .blocked; return }
        let accepted = reply.clean && HttpPolicy.accepted(exit: 0, status: reply.status, body: reply.body)
        state = accepted ? (envelope.mode == .fixture ? .fixtureAccepted : .consumerAccepted) : .deliveryUnknown
    }
}
