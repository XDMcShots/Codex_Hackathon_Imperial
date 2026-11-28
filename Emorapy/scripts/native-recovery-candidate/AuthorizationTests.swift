import Foundation
import CoreFoundation

@main
struct NativeRecoveryAuthorizationTests {
    static func main() throws {
        var checks = 0
        func check(_ condition: @autoclosure () throws -> Bool, _ name: String) throws {
            guard try condition() else {
                throw NSError(domain: "NativeRecoveryAuthorizationTests", code: 1,
                    userInfo: [NSLocalizedDescriptionKey: name])
            }
            checks += 1
        }
        func rejectsInvalid(_ body: () throws -> Void) -> Bool {
            do { try body(); return false }
            catch CaptureError.invalidEnvelope { return true }
            catch { return false }
        }
        func json(_ object: Any) throws -> Data {
            try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys, .withoutEscapingSlashes])
        }

        let grant: Int64 = 2_000_000_000
        let slotID = "22222222-2222-4222-8222-222222222222"
        let captureRunID = "11111111-1111-4111-8111-111111111111"
        let adoptRunID = "44444444-4444-4444-8444-444444444444"
        let intentID = "99999999-9999-4999-8999-999999999999"
        let ownerID = "user-abcdefgh1234"
        let organizationID = "org-9x4uYfvvTLaXREgLZMk9E5yc"
        let projectID = "proj_X1ft95CmDefkPHYJysDWBKBg"
        let codeHash = String(repeating: "a", count: 40)

        func intentObject(
            root: Any = "/private/tmp/active054-authorization",
            slot: Any = slotID,
            capture: Any = captureRunID,
            adopt: Any = adoptRunID,
            creationIntent: Any = intentID,
            owner: Any = ownerID,
            organization: Any = organizationID,
            project: Any = projectID,
            rootDevice: Any = 501,
            rootInode: Any = 987654,
            grantedAt: Any = grant,
            captureDeadline: Any = grant + 1800,
            overallDeadline: Any = grant + 3600,
            version: Any = 1
        ) -> [String: Any] {
            [
                "version": version,
                "root": root,
                "slotID": slot,
                "captureRunID": capture,
                "adoptRunID": adopt,
                "creationIntentID": creationIntent,
                "ownerID": owner,
                "organizationID": organization,
                "providerProjectID": project,
                "rootDevice": rootDevice,
                "rootInode": rootInode,
                "grantedAt": grantedAt,
                "captureDeadline": captureDeadline,
                "overallDeadline": overallDeadline
            ]
        }
        func decodeIntent(_ object: [String: Any]) throws -> RecoveryAuthorization {
            try RecoveryAuthorization.decode(object)
        }

        let intent = try decodeIntent(intentObject())
        try check(intent.root == "/private/tmp/active054-authorization", "authorization retains its canonical private root")
        try check(intent.slotID == slotID && intent.captureRunID == captureRunID && intent.adoptRunID == adoptRunID,
            "authorization binds exactly one slot, capture run, and adoption run")
        try check(intent.creationIntentID == intentID && intent.ownerID == ownerID,
            "authorization binds its creation intent and typed public owner ID")
        try check(intent.organizationID == organizationID && intent.providerProjectID == projectID,
            "authorization binds the fixed provider organization and project")
        try check(intent.rootDevice == 501 && intent.rootInode == 987654,
            "authorization binds the already-measured root device and inode")
        try check(intent.grantedAt == grant && intent.captureDeadline == grant + 1800
            && intent.overallDeadline == grant + 3600,
            "authorization retains its exact grant and stage deadlines")

        let encodedIntent = try intent.encode()
        let encodedIntentObject = try StrictJSON.object(encodedIntent)
        try check(Set(encodedIntentObject.keys) == Set([
            "version", "root", "slotID", "captureRunID", "adoptRunID", "creationIntentID", "ownerID",
            "organizationID", "providerProjectID", "rootDevice", "rootInode", "grantedAt",
            "captureDeadline", "overallDeadline"
        ]), "authorization encodes only its exact scope and clock fields")
        let roundTripIntent = try RecoveryAuthorization.decode(encodedIntent)
        let roundTripDigest = try roundTripIntent.digest()
        let originalDigest = try intent.digest()
        try check(roundTripIntent == intent && roundTripDigest == originalDigest,
            "authorization encoding and digest are deterministic")

        var changedIntent = intentObject(); changedIntent["ownerID"] = "user_Zyxwvu987654"
        try check(try decodeIntent(changedIntent).digest() != intent.digest(),
            "authorization digest binds the owner identity")
        changedIntent = intentObject(); changedIntent["root"] = "/private/tmp/other-authorization"
        try check(try decodeIntent(changedIntent).digest() != intent.digest(),
            "authorization digest binds the operation root")
        changedIntent = intentObject(); changedIntent["rootDevice"] = 502
        try check(try decodeIntent(changedIntent).digest() != intent.digest(),
            "authorization digest binds the sealed root device")
        changedIntent = intentObject(); changedIntent["rootInode"] = 987655
        try check(try decodeIntent(changedIntent).digest() != intent.digest(),
            "authorization digest binds the sealed root inode")
        changedIntent = intentObject(); changedIntent["providerProjectID"] = "proj_otherProject1234567890"
        try check(rejectsInvalid { _ = try decodeIntent(changedIntent) },
            "authorization refuses a provider project outside the fixed selection")

        var invalid = intentObject(); invalid["extra"] = "ignored-target"
        try check(rejectsInvalid { _ = try decodeIntent(invalid) }, "authorization rejects unknown fields")
        invalid = intentObject(); invalid.removeValue(forKey: "adoptRunID")
        try check(rejectsInvalid { _ = try decodeIntent(invalid) }, "authorization rejects missing fields")
        for field in ["rootDevice", "rootInode"] {
            invalid = intentObject(); invalid.removeValue(forKey: field)
            try check(rejectsInvalid { _ = try decodeIntent(invalid) },
                "authorization requires sealed root identity field \(field)")
        }
        for field in ["rootDevice", "rootInode"] {
            for badValue in [true as Any, 1.0 as Any, 0 as Any, -1 as Any] {
                invalid = intentObject(); invalid[field] = badValue
                try check(rejectsInvalid { _ = try decodeIntent(invalid) },
                    "authorization rejects invalid sealed root identity \(field)")
            }
        }
        for version in [true as Any, 1.0 as Any, 2 as Any] {
            invalid = intentObject(version: version)
            try check(rejectsInvalid { _ = try decodeIntent(invalid) }, "authorization rejects a nonintegral or unsupported version")
        }
        invalid = intentObject(root: "relative/authorization")
        try check(rejectsInvalid { _ = try decodeIntent(invalid) }, "authorization rejects a relative root")
        invalid = intentObject(root: "/private/tmp/../other")
        try check(rejectsInvalid { _ = try decodeIntent(invalid) }, "authorization rejects a noncanonical root")
        for (field, badValue) in [
            ("slotID", "not-a-uuid"),
            ("captureRunID", slotID),
            ("adoptRunID", captureRunID),
            ("creationIntentID", slotID)
        ] {
            invalid = intentObject()
            invalid[field] = badValue
            try check(rejectsInvalid { _ = try decodeIntent(invalid) }, "authorization rejects invalid or reused \(field)")
        }
        for badOwner in ["opaque-user", "user-short", "user-abcdefgh with space", "user-abcdefgh\n", "sk-abcdefgh1234"] {
            invalid = intentObject(owner: badOwner)
            try check(rejectsInvalid { _ = try decodeIntent(invalid) }, "authorization rejects an owner ID outside its typed public grammar")
        }
        for badProvider in ["org-wrong", "proj_wrong"] {
            invalid = intentObject(organization: badProvider)
            try check(rejectsInvalid { _ = try decodeIntent(invalid) }, "authorization rejects a mismatched provider organization")
        }

        invalid = intentObject(grantedAt: 0)
        try check(rejectsInvalid { _ = try decodeIntent(invalid) }, "authorization rejects a nonpositive grant time")
        invalid = intentObject(captureDeadline: grant + 1801)
        try check(rejectsInvalid { _ = try decodeIntent(invalid) }, "authorization caps Capture at 30 minutes")
        invalid = intentObject(captureDeadline: grant + 1800, overallDeadline: grant + 3601)
        try check(rejectsInvalid { _ = try decodeIntent(invalid) }, "authorization caps the shared scope at 60 minutes")
        invalid = intentObject(captureDeadline: grant + 1800, overallDeadline: grant + 1800)
        try check(rejectsInvalid { _ = try decodeIntent(invalid) }, "authorization requires time after Capture for Adopt")
        invalid = intentObject(captureDeadline: grant, overallDeadline: grant + 3600)
        try check(rejectsInvalid { _ = try decodeIntent(invalid) }, "authorization requires a positive Capture window")
        invalid = intentObject(grantedAt: Int64.max - 100, captureDeadline: Int64.max - 50, overallDeadline: Int64.max)
        try check(rejectsInvalid { _ = try decodeIntent(invalid) }, "authorization rejects timestamp arithmetic overflow")
        try check(rejectsInvalid {
            _ = try RecoveryAuthorization.decode(Data("{\"version\":1,\"version\":1}".utf8))
        }, "authorization data decoder rejects duplicate JSON members")

        try check(RecoveryIDBinding.validProviderKeyID("key_Abc123XY"), "provider key ID accepts the typed public key form")
        try check(RecoveryIDBinding.validProviderKeyID("key_" + String(repeating: "A", count: 8)),
            "provider key ID accepts its minimum suffix length")
        try check(RecoveryIDBinding.validProviderKeyID("key_" + String(repeating: "z", count: 80)),
            "provider key ID accepts its maximum suffix length")
        for invalidID in [
            "key_1234567", "key_" + String(repeating: "a", count: 81), "sk-1234567890",
            "key_abc-defghi", "key_has space", "key_abc\n12345", "key_café1234", ""
        ] {
            try check(!RecoveryIDBinding.validProviderKeyID(invalidID),
                "provider key ID rejects values outside its safe public grammar")
        }

        let providerKeyID = "key_Abc123XY"
        let boundAt = grant + 60
        let binding = try RecoveryIDBinding.create(providerKeyID: providerKeyID, operatorAttested: true,
            intent: intent, codeHash: codeHash, now: boundAt)
        let encodedBinding = try binding.encode()
        let encodedBindingObject = try StrictJSON.object(encodedBinding)
        try check(Set(encodedBindingObject.keys) == Set([
            "version", "creationIntentID", "intentDigest", "codeHash", "providerKeyID", "boundAt", "operatorAttested"
        ]), "binding encodes only its one-time public ID attestation and intent digests")
        try check(encodedBindingObject["intentDigest"] as? String == (try intent.digest())
            && encodedBindingObject["codeHash"] as? String == codeHash
            && encodedBindingObject["providerKeyID"] as? String == providerKeyID,
            "binding records the complete intent digest, source hash, and public provider ID")
        let decodedBinding = try RecoveryIDBinding.decode(encodedBinding, intent: intent, codeHash: codeHash)
        try check(decodedBinding == binding && decodedBinding.providerKeyID == providerKeyID,
            "binding decoding preserves the exact attested public ID")
        try check(try decodedBinding.digest() == binding.digest(), "binding digest is deterministic")
        try check(rejectsInvalid {
            _ = try RecoveryIDBinding.create(providerKeyID: "sk-1234567890", operatorAttested: true,
                intent: intent, codeHash: codeHash, now: boundAt)
        }, "binding creation rejects a secret-shaped ID without echoing it")
        try check(rejectsInvalid {
            _ = try RecoveryIDBinding.create(providerKeyID: providerKeyID, operatorAttested: false,
                intent: intent, codeHash: codeHash, now: boundAt)
        }, "binding creation requires positive operator attestation")
        try check(rejectsInvalid {
            _ = try RecoveryIDBinding.create(providerKeyID: providerKeyID, operatorAttested: true,
                intent: intent, codeHash: "bad", now: boundAt)
        }, "binding creation pins a valid native source hash")
        try check(rejectsInvalid {
            _ = try RecoveryIDBinding.create(providerKeyID: providerKeyID, operatorAttested: true,
                intent: intent, codeHash: codeHash, now: grant - 1)
        }, "binding cannot predate the authorization grant")
        try check(rejectsInvalid {
            _ = try RecoveryIDBinding.create(providerKeyID: providerKeyID, operatorAttested: true,
                intent: intent, codeHash: codeHash, now: intent.captureDeadline + 1)
        }, "binding cannot occur after the Capture deadline")

        var bindingObject = encodedBindingObject
        bindingObject["providerKeyID"] = "sk-1234567890"
        try check(rejectsInvalid { _ = try RecoveryIDBinding.decode(try json(bindingObject), intent: intent, codeHash: codeHash) },
            "binding decoder rejects secret-shaped provider IDs")
        bindingObject = encodedBindingObject; bindingObject["operatorAttested"] = false
        try check(rejectsInvalid { _ = try RecoveryIDBinding.decode(try json(bindingObject), intent: intent, codeHash: codeHash) },
            "binding decoder rejects false operator attestation")
        bindingObject = encodedBindingObject; bindingObject["operatorAttested"] = 1
        try check(rejectsInvalid { _ = try RecoveryIDBinding.decode(try json(bindingObject), intent: intent, codeHash: codeHash) },
            "binding decoder requires an actual JSON Boolean attestation")
        bindingObject = encodedBindingObject; bindingObject["intentDigest"] = String(repeating: "b", count: 64)
        try check(rejectsInvalid { _ = try RecoveryIDBinding.decode(try json(bindingObject), intent: intent, codeHash: codeHash) },
            "binding decoder rejects a different intent digest")
        bindingObject = encodedBindingObject; bindingObject["creationIntentID"] = adoptRunID
        try check(rejectsInvalid { _ = try RecoveryIDBinding.decode(try json(bindingObject), intent: intent, codeHash: codeHash) },
            "binding decoder rejects a different creation intent")
        try check(rejectsInvalid { _ = try RecoveryIDBinding.decode(encodedBinding, intent: intent, codeHash: String(repeating: "c", count: 40)) },
            "binding decoder rejects a different source identity")
        bindingObject = encodedBindingObject; bindingObject["extra"] = "alternate-project"
        try check(rejectsInvalid { _ = try RecoveryIDBinding.decode(try json(bindingObject), intent: intent, codeHash: codeHash) },
            "binding decoder rejects unknown override fields")
        bindingObject = encodedBindingObject; bindingObject.removeValue(forKey: "boundAt")
        try check(rejectsInvalid { _ = try RecoveryIDBinding.decode(try json(bindingObject), intent: intent, codeHash: codeHash) },
            "binding decoder rejects missing creation time")
        try check(rejectsInvalid {
            _ = try RecoveryIDBinding.decode(Data("{\"providerKeyID\":\"key_Abc123XY\",\"providerKeyID\":\"key_Zyx987WV\"}".utf8),
                intent: intent, codeHash: codeHash)
        }, "binding decoder rejects duplicate provider IDs")

        try check(intent.valid(at: grant, action: .capture, operationExpiry: grant + 300),
            "Capture can start at the inclusive grant time")
        let latestCaptureStart = intent.captureDeadline - 330
        try check(intent.valid(at: latestCaptureStart, action: .capture, operationExpiry: latestCaptureStart + 300),
            "Capture reserves its maximum 300-second operation and 30-second cleanup window")
        try check(!intent.valid(at: latestCaptureStart + 1, action: .capture, operationExpiry: latestCaptureStart + 301),
            "Capture cannot start after the 330-second reservation boundary")
        try check(!intent.valid(at: grant - 1, action: .capture, operationExpiry: grant + 10),
            "Capture cannot start before the direct grant")
        try check(!intent.valid(at: intent.captureDeadline, action: .capture,
            operationExpiry: intent.captureDeadline + 300), "Capture deadline is fail-closed for new operations")
        try check(!intent.valid(at: grant, action: .capture, operationExpiry: grant + 301),
            "Capture operation expiry cannot exceed 300 seconds")
        try check(!intent.valid(at: grant, action: .duplicate, operationExpiry: grant + 300),
            "authorization has no duplicate action")

        let completedAt = boundAt + 100
        guard let firstAdoptDeadline = intent.adoptDeadline(captureCompletedAt: completedAt),
              let latestAdoptStart = intent.latestAdoptStart(captureCompletedAt: completedAt) else {
            throw NSError(domain: "NativeRecoveryAuthorizationTests", code: 2,
                userInfo: [NSLocalizedDescriptionKey: "Valid test completion did not produce an adoption window"])
        }
        try check(firstAdoptDeadline == completedAt + 1800, "Adopt gets at most 30 minutes after Capture completion")
        let cappedCompletedAt = intent.captureDeadline
        try check(intent.adoptDeadline(captureCompletedAt: cappedCompletedAt) == intent.overallDeadline,
            "Adopt deadline is capped by the shared 60-minute lifetime")
        try check(latestAdoptStart == firstAdoptDeadline - 330,
            "latest Adopt start reserves 300 seconds plus 30 seconds cleanup")
        try check(intent.adoptDeadline(captureCompletedAt: grant - 1) == nil,
            "Adopt rejects a completion record predating the authorization")
        try check(intent.adoptDeadline(captureCompletedAt: intent.captureDeadline + 1) == nil,
            "Adopt rejects a Capture completion after its deadline")

        try check(binding.admitsCapture(intent: intent, now: boundAt, operationExpiry: boundAt + 300),
            "bound ID admits one Capture after binding")
        try check(!binding.admitsCapture(intent: intent, now: boundAt - 1, operationExpiry: boundAt + 300),
            "bound ID rejects Capture before its binding time")
        try check(binding.admitsAdoption(intent: intent, captureCompletedAt: completedAt,
            now: completedAt, operationExpiry: completedAt + 300),
            "bound ID admits Adopt after verified Capture completion")
        try check(binding.admitsAdoption(intent: intent, captureCompletedAt: completedAt,
            now: latestAdoptStart, operationExpiry: latestAdoptStart + 300),
            "Adopt admits its exact latest startup with cleanup reserved")
        try check(!binding.admitsAdoption(intent: intent, captureCompletedAt: completedAt,
            now: latestAdoptStart + 1, operationExpiry: latestAdoptStart + 301),
            "Adopt rejects startup after its one-time latest-start boundary")
        try check(!binding.admitsAdoption(intent: intent, captureCompletedAt: completedAt,
            now: completedAt, operationExpiry: completedAt + 301),
            "Adopt rejects an operation longer than five minutes")
        try check(!binding.admitsAdoption(intent: intent, captureCompletedAt: boundAt - 1,
            now: completedAt, operationExpiry: completedAt + 300),
            "Adopt rejects Capture completion before binding")
        try check(!binding.admitsAdoption(intent: intent, captureCompletedAt: intent.captureDeadline + 1,
            now: intent.captureDeadline + 2, operationExpiry: intent.captureDeadline + 300),
            "Adopt rejects Capture completion after the Capture deadline")
        try check(!binding.admitsAdoption(intent: intent, captureCompletedAt: completedAt,
            now: completedAt - 1, operationExpiry: completedAt + 300),
            "Adopt cannot start before Capture completion")
        changedIntent = intentObject(owner: "user_ChangedOwner123")
        let otherIntent = try decodeIntent(changedIntent)
        try check(!binding.admitsAdoption(intent: otherIntent, captureCompletedAt: completedAt,
            now: completedAt, operationExpiry: completedAt + 300),
            "binding cannot transfer to a different authorization digest")

        var consent = RecoveryConsent()
        try check(consent.state == .awaiting, "native confirmation begins in awaiting state")
        try check(consent.confirm(now: grant, expiresAt: intent.overallDeadline),
            "explicit confirmation succeeds before the authorization deadline")
        try check(consent.state == .confirmed && consent.admits(now: grant + 1),
            "confirmed state admits only before its fixed expiry")
        try check(!consent.confirm(now: grant + 2, expiresAt: intent.overallDeadline),
            "confirmation cannot be replayed")
        consent.expire(now: intent.overallDeadline)
        try check(consent.state == .expired && !consent.admits(now: intent.overallDeadline),
            "confirmation expires at its exclusive deadline")

        var expiredConsent = RecoveryConsent()
        try check(!expiredConsent.confirm(now: intent.overallDeadline, expiresAt: intent.overallDeadline)
            && expiredConsent.state == .expired, "expired prompt cannot be confirmed later")
        var awaitingExpiryConsent = RecoveryConsent(expiresAt: intent.overallDeadline)
        awaitingExpiryConsent.expire(now: intent.overallDeadline)
        try check(awaitingExpiryConsent.state == .expired
            && !awaitingExpiryConsent.confirm(now: intent.overallDeadline, expiresAt: intent.overallDeadline),
            "an awaiting prompt can expire without ever being confirmed")
        var changedExpiryConsent = RecoveryConsent(expiresAt: intent.overallDeadline)
        try check(!changedExpiryConsent.confirm(now: grant, expiresAt: intent.overallDeadline - 1)
            && changedExpiryConsent.state == .expired,
            "confirmation cannot extend or replace the displayed expiry")
        var cancelledConsent = RecoveryConsent()
        cancelledConsent.cancel()
        try check(cancelledConsent.state == .cancelled
            && !cancelledConsent.confirm(now: grant, expiresAt: intent.overallDeadline),
            "cancellation is terminal before confirmation")
        var withdrawnConsent = RecoveryConsent()
        try check(withdrawnConsent.confirm(now: grant, expiresAt: intent.overallDeadline),
            "confirmation may be explicitly withdrawn before action")
        withdrawnConsent.cancel()
        try check(withdrawnConsent.state == .cancelled
            && !withdrawnConsent.admits(now: grant + 1)
            && !withdrawnConsent.confirm(now: grant + 2, expiresAt: intent.overallDeadline),
            "confirmed consent can be cancelled and never reactivated")

        print("Recovery authorization pure model checks passed: \(checks)")
    }
}
