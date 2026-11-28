import Foundation
import Darwin

@main struct AdoptionApp {
    static func main() {
        if CommandLine.arguments == [CommandLine.arguments[0], "--identity"] {
            guard let identity = try? AdoptionCurl.identity(), let bytes = try? JSONSerialization.data(withJSONObject: identity, options: .sortedKeys) else {
                Darwin.exit(2)
            }
            FileHandle.standardOutput.write(bytes); FileHandle.standardOutput.write(Data([10])); return
        }
        var result: [String: Any] = ["mode": "qualification", "outcome": "blocked",
            "authAttempts": 0, "valueAttempts": 0, "transportAttempts": 0, "curlChildren": 0,
            "authDataReads": 0, "valueDataReads": 0, "fixtureMutationAccepted": false,
            "writeEligibilityVerified": false, "ProductionAdopted": false]
        do {
            guard CommandLine.arguments.count == 3, CommandLine.arguments[1] == "--operation" else { throw CaptureError.invalidEnvelope }
            let now = { Int64(Date().timeIntervalSince1970) }
            let admission = try AdoptionAdmission.open(path: CommandLine.arguments[2],
                actualHash: NativeIdentity.currentHash(), now: now(), scope: AdoptionScope.current())
            let session = ConsumerFlowSession(envelope: admission.envelope)
            session.run(now: now, validate: { admission.revalidate(now: now()) },
                auth: { try? admission.auth.read() }, value: { try? admission.value.read() },
                send: { AdoptionTransport.send(stage: $0, value: $1, auth: $2, admission: admission) })
            result["outcome"] = session.state.rawValue
            result["authAttempts"] = session.authAttempts; result["valueAttempts"] = session.valueAttempts
            result["transportAttempts"] = session.transportAttempts; result["curlChildren"] = session.curlChildren
            result["authDataReads"] = admission.auth.reads; result["valueDataReads"] = admission.value.reads
            result["fixtureMutationAccepted"] = session.state == .fixtureAccepted
        } catch {
            // A rejected admission performs no auth/value content read or child
            // launch. Never print exceptions, raw streams or fixture values.
        }
        if let bytes = try? JSONSerialization.data(withJSONObject: result, options: .sortedKeys) {
            FileHandle.standardOutput.write(bytes); FileHandle.standardOutput.write(Data([10]))
        }
    }
}
