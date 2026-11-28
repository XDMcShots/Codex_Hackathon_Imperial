import Foundation
import Darwin

@main struct ConsentGateTests {
    static func main() {
        let now: Int64 = 2_000_000_000
        let e = RecoveryEnvelope(mode: .fixture, action: .adopt,
            runID: "44444444-4444-4444-8444-444444444444",
            captureRunID: "11111111-1111-4111-8111-111111111111",
            slotID: "22222222-2222-4222-8222-222222222222",
            providerKeyID: "fixture-key-22222222-2222-4222-8222-222222222222",
            codeHash: String(repeating: "a", count: 40), issuedAt: now - 1, expiresAt: now + 299,
            endpoint: "https://127.0.0.1:45678/graphql/v2", caSHA256: String(repeating: "a", count: 64),
            curlSHA256: String(repeating: "b", count: 64), curlCodeHash: String(repeating: "c", count: 40),
            receiptSHA256: String(repeating: "d", count: 64), proofSHA256: String(repeating: "e", count: 64))
        var auth = 0, value = 0, sends = 0
        let flow = RecoveryFlow(e)
        // There is no affirmative operator action. Merely invoking the flow
        // must not execute a content read, reference lookup or transport.
        flow.run(now: { now }, validate: { true }, auth: { auth += 1; return nil },
            value: { value += 1; return nil }, send: { _, _, _ in
                sends += 1
                return AdoptionReply(clean: false, status: 0, body: Data(), childLaunched: false)
            })
        guard auth == 0, value == 0, sends == 0, flow.authAttempts == 0,
              flow.valueAttempts == 0, flow.transportAttempts == 0, flow.state == .blocked else {
            print("FAIL: absent native consent reached a protected callback")
            exit(1)
        }
        print("Native absent-consent callback gate passed")
    }
}
