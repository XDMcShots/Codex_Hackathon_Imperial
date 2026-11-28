import Foundation
import Darwin

private let fixedNow: Int64 = 10_005
private let fixedNonce = "d7be8a25-1646-4f18-b6fd-04396a0b3ee1"
private let fixedRunID = "a7be8a25-1646-4f18-b6fd-04396a0b3ee2"
private let fixedSlotID = "b7be8a25-1646-4f18-b6fd-04396a0b3ee3"
private let fixedCodeHash = String(repeating: "a", count: 40)
private var checkCount = 0

private enum StartupTestFailure: Error, CustomStringConvertible {
    case failed(String)
    case unexpected(String)

    var description: String {
        switch self {
        case .failed(let label): return "assertion failed: \(label)"
        case .unexpected(let label): return "unexpected validation error: \(label)"
        }
    }
}

private func check(_ condition: @autoclosure () -> Bool, _ label: String) throws {
    guard condition() else { throw StartupTestFailure.failed(label) }
    checkCount += 1
}

private struct PublicPayloads {
    var started: [String: Any]
    var issued: [String: Any]
    var operation: [String: Any]

    func encode(_ value: [String: Any]) throws -> Data {
        try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
    }

    mutating func reseal() throws {
        issued["startedSHA256"] = BridgeDigest.hex(try encode(started))
        issued["operationSHA256"] = BridgeDigest.hex(try encode(operation))
    }

    func startedData() throws -> Data { try encode(started) }
    func issuedData() throws -> Data { try encode(issued) }
    func operationData() throws -> Data { try encode(operation) }
}

private func validPayloads() throws -> PublicPayloads {
    let common: [String: Any] = [
        "version": 1,
        "mode": RecoveryMode.fixture.rawValue,
        "action": RecoveryAction.capture.rawValue,
        "runID": fixedRunID,
        "slotID": fixedSlotID,
        "codeHash": fixedCodeHash
    ]
    var started = common
    started["startedAt"] = 10_000
    started["startupNonce"] = fixedNonce

    var operation = common
    operation["startupNonce"] = fixedNonce
    operation["issuedAt"] = 10_002

    var issued = common
    issued["startupNonce"] = fixedNonce
    issued["startedSHA256"] = ""
    issued["operationSHA256"] = ""
    issued["issuedAt"] = 10_002

    var payloads = PublicPayloads(started: started, issued: issued, operation: operation)
    try payloads.reseal()
    return payloads
}

private func validate(_ payloads: PublicPayloads, now: Int64 = fixedNow,
                      expectedNonce: String = fixedNonce) throws -> RecoveryStartup {
    try RecoveryStartup.validate(
        started: payloads.startedData(),
        issued: payloads.issuedData(),
        operation: payloads.operationData(),
        mode: .fixture,
        action: .capture,
        runID: fixedRunID,
        slotID: fixedSlotID,
        codeHash: fixedCodeHash,
        expectedNonce: expectedNonce,
        now: now
    )
}

private func rejected(_ label: String, _ payloads: PublicPayloads,
                      now: Int64 = fixedNow, expectedNonce: String = fixedNonce) throws {
    do {
        _ = try validate(payloads, now: now, expectedNonce: expectedNonce)
    } catch CaptureError.invalidEnvelope {
        try check(true, label)
        return
    } catch {
        throw StartupTestFailure.unexpected(label)
    }
    throw StartupTestFailure.failed(label)
}

private func rejectedRaw(_ label: String, started: Data, issued: Data, operation: Data,
                        now: Int64 = fixedNow) throws {
    do {
        _ = try RecoveryStartup.validate(started: started, issued: issued, operation: operation,
            mode: .fixture, action: .capture, runID: fixedRunID, slotID: fixedSlotID,
            codeHash: fixedCodeHash, expectedNonce: fixedNonce, now: now)
    } catch CaptureError.invalidEnvelope {
        try check(true, label)
        return
    } catch {
        throw StartupTestFailure.unexpected(label)
    }
    throw StartupTestFailure.failed(label)
}

private func rejectedAfterReseal(_ label: String, now: Int64 = fixedNow,
                                 expectedNonce: String = fixedNonce,
                                 mutate: (inout PublicPayloads) throws -> Void) throws {
    var payloads = try validPayloads()
    try mutate(&payloads)
    try payloads.reseal()
    try rejected(label, payloads, now: now, expectedNonce: expectedNonce)
}

private func duplicateFirst(_ bytes: Data, key: String, rawValue: String) throws -> Data {
    guard let source = String(data: bytes, encoding: .utf8) else {
        throw StartupTestFailure.failed("fixture UTF-8")
    }
    let needle = "\"\(key)\":\(rawValue)"
    guard let range = source.range(of: needle) else {
        throw StartupTestFailure.failed("fixture field \(key)")
    }
    var result = source
    result.replaceSubrange(range, with: "\(needle),\(needle)")
    return Data(result.utf8)
}

@main
private struct StartupTests {
    static func main() {
        do {
            try run()
            print("StartupTests passed: \(checkCount) checks")
        } catch {
            fputs("StartupTests failed after \(checkCount) checks: \(error)\n", stderr)
            exit(1)
        }
    }

    private static func run() throws {
        var baseline = try validPayloads()
        let valid = try validate(baseline, now: 10_005)
        try check(valid.nonce == fixedNonce, "returns the acknowledged startup nonce")
        let expectedOperationHash = BridgeDigest.hex(try baseline.operationData())
        try check(valid.operationSHA256 == expectedOperationHash,
                  "returns the exact operation descriptor digest")
        _ = try validate(baseline, now: 10_002)
        try check(true, "accepts the startup acknowledgement at its issue time")
        _ = try validate(baseline, now: 10_005)
        try check(true, "accepts the inclusive five-second freshness boundary")

        try rejected("rejects a start one second older than five seconds", baseline, now: 10_006)
        try rejected("rejects a future start", baseline, now: 9_999)
        try rejectedAfterReseal("rejects a zero start timestamp") { $0.started["startedAt"] = 0 }
        try rejectedAfterReseal("rejects a missing start timestamp") { $0.started.removeValue(forKey: "startedAt") }
        try rejectedAfterReseal("rejects issuance before startup") {
            $0.issued["issuedAt"] = 9_999
            $0.operation["issuedAt"] = 9_999
        }
        try rejectedAfterReseal("rejects issuance after now", now: 10_001) {
            $0.issued["issuedAt"] = 10_002
            $0.operation["issuedAt"] = 10_002
        }
        try rejectedAfterReseal("rejects missing issued timestamp") {
            $0.issued.removeValue(forKey: "issuedAt")
        }
        try rejectedAfterReseal("rejects missing operation issue timestamp") {
            $0.operation.removeValue(forKey: "issuedAt")
        }
        try rejectedAfterReseal("rejects a non-UUID expected nonce", expectedNonce: "startup-nonce") { _ in }
        try rejectedAfterReseal("rejects an expected nonce different from startup acknowledgement",
                                expectedNonce: "e7be8a25-1646-4f18-b6fd-04396a0b3ee4") { _ in }

        for (record, key) in [("started", "startupNonce"), ("issued", "startupNonce"),
                              ("operation", "startupNonce")] {
            try rejectedAfterReseal("rejects nonce mismatch in \(record)") { payloads in
                switch record {
                case "started": payloads.started[key] = "e7be8a25-1646-4f18-b6fd-04396a0b3ee4"
                case "issued": payloads.issued[key] = "e7be8a25-1646-4f18-b6fd-04396a0b3ee4"
                default: payloads.operation[key] = "e7be8a25-1646-4f18-b6fd-04396a0b3ee4"
                }
            }
        }

        let contractFields: [(String, Any)] = [
            ("mode", RecoveryMode.actual.rawValue),
            ("action", RecoveryAction.adopt.rawValue),
            ("runID", "c7be8a25-1646-4f18-b6fd-04396a0b3ee5"),
            ("slotID", "c7be8a25-1646-4f18-b6fd-04396a0b3ee6"),
            ("codeHash", String(repeating: "b", count: 40))
        ]
        for (field, wrongValue) in contractFields {
            for record in ["started", "issued", "operation"] {
                try rejectedAfterReseal("rejects \(field) mismatch in \(record)") { payloads in
                    switch record {
                    case "started": payloads.started[field] = wrongValue
                    case "issued": payloads.issued[field] = wrongValue
                    default: payloads.operation[field] = wrongValue
                    }
                }
            }
        }

        try rejectedAfterReseal("rejects a missing started key") {
            $0.started.removeValue(forKey: "action")
        }
        try rejectedAfterReseal("rejects an extra started key") {
            $0.started["unexpected"] = "public-extra"
        }
        try rejectedAfterReseal("rejects a missing issued key") {
            $0.issued.removeValue(forKey: "mode")
        }
        try rejectedAfterReseal("rejects an extra issued key") {
            $0.issued["unexpected"] = "public-extra"
        }

        var duplicateStarted = try validPayloads()
        let duplicateStartData = try duplicateFirst(duplicateStarted.startedData(), key: "version", rawValue: "1")
        duplicateStarted.issued["startedSHA256"] = BridgeDigest.hex(duplicateStartData)
        try rejectedRaw("rejects duplicate keys in started metadata", started: duplicateStartData,
                        issued: duplicateStarted.issuedData(), operation: duplicateStarted.operationData())

        let duplicateIssued = try validPayloads()
        let issuedData = try duplicateIssued.issuedData()
        let duplicateIssueData = try duplicateFirst(issuedData, key: "issuedAt", rawValue: "10002")
        try rejectedRaw("rejects duplicate keys in issued metadata", started: duplicateIssued.startedData(),
                        issued: duplicateIssueData, operation: duplicateIssued.operationData())

        var duplicateOperation = try validPayloads()
        let duplicateOperationData = try duplicateFirst(duplicateOperation.operationData(), key: "issuedAt", rawValue: "10002")
        duplicateOperation.issued["operationSHA256"] = BridgeDigest.hex(duplicateOperationData)
        try rejectedRaw("rejects duplicate operation descriptor keys", started: duplicateOperation.startedData(),
                        issued: duplicateOperation.issuedData(), operation: duplicateOperationData)

        baseline.issued["startedSHA256"] = String(repeating: "0", count: 64)
        try rejected("rejects a started metadata digest mismatch", baseline)
        var staleOperationDigest = try validPayloads()
        staleOperationDigest.operation["issuedAt"] = 10_003
        try rejected("rejects an operation digest mismatch", staleOperationDigest)
        try rejectedAfterReseal("rejects issued and operation timestamp disagreement") {
            $0.operation["issuedAt"] = 10_003
        }
    }
}
