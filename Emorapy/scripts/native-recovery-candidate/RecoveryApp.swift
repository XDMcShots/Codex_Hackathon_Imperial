import AppKit
import Carbon
import CoreFoundation
import Darwin
import Foundation

private enum RecoveryOutput {
    private static var guiReceipt: URL?
    private static var guiDirectory: [Int64]?
    static func configureGUI(_ url: URL, directory: [Int64]) {
        guiReceipt = url; guiDirectory = directory
    }
    static func emit(
        mode: RecoveryMode,
        action: String,
        outcome: String,
        secureInputObserved: Bool = false,
        addAttempts: Int = 0,
        dataAttempts: Int = 0,
        dataReturns: Int = 0,
        attributeQueries: Int = 0,
        persistentReferenceResolutions: Int = 0,
        backendChecks: Int = 0,
        authDataReads: Int = 0,
        curlChildren: Int = 0,
        authAttempts: Int = 0,
        valueAttempts: Int = 0,
        transportAttempts: Int = 0,
        codeIdentityVerified: Bool = false,
        curlIdentityVerified: Bool = false,
        receiptWritten: Bool = false,
        proofWritten: Bool = false,
        unexpectedItemCreated: Bool = false
    ) {
        let object: [String: Any] = [
            "mode": mode.rawValue,
            "action": action,
            "outcome": outcome,
            "secureInputObserved": secureInputObserved,
            "addAttempts": addAttempts,
            "dataAttempts": dataAttempts,
            "dataReturns": dataReturns,
            "attributeQueries": attributeQueries,
            "persistentReferenceResolutions": persistentReferenceResolutions,
            "backendChecks": backendChecks,
            "authDataReads": authDataReads,
            "curlChildren": curlChildren,
            "authAttempts": authAttempts,
            "valueAttempts": valueAttempts,
            "transportAttempts": transportAttempts,
            "codeIdentityVerified": codeIdentityVerified,
            "curlIdentityVerified": curlIdentityVerified,
            "receiptWritten": receiptWritten,
            "proofWritten": proofWritten,
            "unexpectedItemCreated": unexpectedItemCreated,
            "ProductionAdopted": false,
            "writeEligibilityVerified": false
        ]
        write(object)
    }

    static func identity(codeHash: String, curl: [String: String]) {
        write([
            "outcome": "ready",
            "codeHash": codeHash,
            "curlSHA256": curl["curlSHA256"] ?? "",
            "curlCodeHash": curl["curlCodeHash"] ?? ""
        ])
    }

    private static func write(_ object: [String: Any]) {
        let line: Data
        if let encoded = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) {
            line = encoded + Data([10])
        } else {
            line = Data("{\"action\":\"unknown\",\"mode\":\"fixture\",\"outcome\":\"blocked\"}\n".utf8)
        }
        if let guiReceipt {
            // A missing/unknown receipt never restores a consumed allowance.
            do {
                try RecoveryFilePin.writeExclusive(line, to: guiReceipt, expectedDirectory: guiDirectory)
                try RecoveryFilePin.writeExclusive(Data("Safe result complete; no retry.\n".utf8),
                    to: guiReceipt.appendingPathExtension("done"), expectedDirectory: guiDirectory)
            } catch { }
        }
        FileHandle.standardOutput.write(line)
    }
}

@main struct RecoveryCandidateApp {
    private static var guiStartup: RecoveryStartupPins?
    @MainActor static func main() {
        let arguments = Array(CommandLine.arguments.dropFirst())
        if arguments.isEmpty { runGUI(); return }
        if arguments.count == 1, arguments[0] == "--identity" {
            runIdentity()
            return
        }
        guard arguments.count == 2 else {
            RecoveryOutput.emit(mode: .fixture, action: "unknown", outcome: "blocked")
            Darwin.exit(EXIT_FAILURE)
        }

        let flag = arguments[0]
        let operationPath = arguments[1]
        if ["--fixture-bind", "--actual-bind"].contains(flag) {
            let mode: RecoveryMode = flag == "--fixture-bind" ? .fixture : .actual
            guard mode == .fixture, runBinding(path: operationPath, mode: mode) else {
                RecoveryOutput.emit(mode: mode, action: "bind", outcome: "blocked")
                Darwin.exit(EXIT_FAILURE)
            }
            RecoveryOutput.emit(mode: mode, action: "bind", outcome: "bound")
            return
        }
        let mode: RecoveryMode
        let action: RecoveryAction
        switch flag {
        case "--fixture-capture": mode = .fixture; action = .capture
        case "--fixture-duplicate": mode = .fixture; action = .duplicate
        case "--fixture-adopt": mode = .fixture; action = .adopt
        case "--actual-capture": mode = .actual; action = .capture
        case "--actual-adopt": mode = .actual; action = .adopt
        default:
            RecoveryOutput.emit(mode: .fixture, action: "unknown", outcome: "blocked")
            Darwin.exit(EXIT_FAILURE)
        }

        // This is deliberately before scope, identity, descriptor, auth, Keychain,
        // or network work. Actual mode remains source-gated by RecoveryReality.
        if mode == .actual {
            RecoveryOutput.emit(mode: .actual, action: action.rawValue, outcome: "blocked")
            Darwin.exit(EXIT_FAILURE)
        }

        switch action {
        case .capture:
            let status = runCapture(path: operationPath, mode: mode)
            if status != EXIT_SUCCESS { Darwin.exit(status) }
        case .duplicate:
            guard runDuplicate(path: operationPath) else { Darwin.exit(EXIT_FAILURE) }
        case .adopt:
            guard runAdoption(path: operationPath, mode: mode) else { Darwin.exit(EXIT_FAILURE) }
        }
    }

    @MainActor private static func runGUI() {
        // Only the compiled binding chooses actual mode. Public launch metadata
        // cannot enable it, change an operation path or supply executable input.
        let mode: RecoveryMode = RecoveryReality.actual == nil ? .fixture : .actual
        do {
            guard RecoveryReality.permits(mode), let intent = try RecoveryScope.authorization(mode: mode) else { throw CaptureError.invalidEnvelope }
            let root = URL(fileURLWithPath: intent.root)
            let stage = ["adopt", "capture", "bind"].first {
                FileManager.default.fileExists(atPath: root.appendingPathComponent("launch-" + $0 + ".json").path)
            }
            guard let stage else { throw CaptureError.invalidEnvelope }
            RecoveryOutput.configureGUI(root.appendingPathComponent("gui-" + stage + ".result.json"),
                directory: try RecoveryLateBinding.rootIdentity(intent))
            let pin = try RecoveryFilePin(root.appendingPathComponent("launch-" + stage + ".json"))
            let marker = try StrictJSON.object(pin.read()), hash = try NativeIdentity.currentHash()
            let run = stage == "adopt" ? intent.adoptRunID : intent.captureRunID
            guard Set(marker.keys) == ["version", "mode", "action", "runID", "slotID", "codeHash"],
                  StrictJSON.integer(marker["version"]) == 1, marker["mode"] as? String == mode.rawValue,
                  marker["action"] as? String == stage, marker["runID"] as? String == run,
                  marker["slotID"] as? String == intent.slotID, marker["codeHash"] as? String == hash,
                  pin.matches() else { throw CaptureError.invalidEnvelope }
            let path = root.appendingPathComponent("op-" + run).appendingPathComponent("operation.json").path
            if stage != "bind" {
                // Desktop cold launch is preparation, not an already-issued
                // 300-second operation. Acknowledge only fixed public metadata;
                // the controller issues the first descriptor after this point.
                var started = marker
                started["startedAt"] = Int64(Date().timeIntervalSince1970)
                let nonce = UUID().uuidString.lowercased()
                started["startupNonce"] = nonce
                let file = root.appendingPathComponent("started-" + stage + ".json")
                let identity = try RecoveryLateBinding.rootIdentity(intent)
                try RecoveryFilePin.writeExclusive(try JSONSerialization.data(withJSONObject: started, options: .sortedKeys),
                    to: file, expectedDirectory: identity)
                try RecoveryFilePin.writeExclusive(Data("Startup acknowledged; no protected I/O.\n".utf8),
                    to: file.appendingPathExtension("done"), expectedDirectory: identity)
                let deadline = ProcessInfo.processInfo.systemUptime + 5
                while !FileManager.default.fileExists(atPath: path + ".issued.done"), ProcessInfo.processInfo.systemUptime < deadline {
                    Thread.sleep(forTimeInterval: 0.05)
                }
                guard FileManager.default.fileExists(atPath: path + ".issued.done"),
                      let action = RecoveryAction(rawValue: stage) else { throw CaptureError.invalidEnvelope }
                guiStartup = try RecoveryStartupPins.open(intent: intent, action: action, mode: mode,
                    codeHash: hash, expectedNonce: nonce, now: Int64(Date().timeIntervalSince1970))
            }
            switch stage {
            case "bind":
                let success = runBinding(path: intent.root, mode: mode)
                RecoveryOutput.emit(mode: mode, action: "bind", outcome: success ? "bound" : "blocked")
            case "capture": _ = runCapture(path: path, mode: mode)
            case "adopt": _ = runAdoption(path: path, mode: mode)
            default: throw CaptureError.invalidEnvelope
            }
        } catch { RecoveryOutput.emit(mode: mode, action: "unknown", outcome: "blocked") }
    }

    @MainActor private static func runBinding(path: String, mode: RecoveryMode) -> Bool {
        do {
            guard let intent = try RecoveryScope.authorization(mode: mode), path == intent.root else { return false }
            let now = Int64(Date().timeIntervalSince1970)
            let expiry = min(now + 300, intent.captureDeadline - 30)
            guard intent.valid(at: now, action: .capture, operationExpiry: expiry) else { return false }
            let hash = try NativeIdentity.currentHash()
            // This claim is not restored after cancellation, crash or a partial
            // receipt. Provider Create remains an independently authorized
            // owner action; this helper never creates or reveals a provider key.
            try RecoveryLateBinding.consume("bind", intent: intent)
            let expiryUTC = ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: TimeInterval(expiry)))
            let summary = "Mode: \(mode.rawValue.uppercased())\nProvider owner: \(intent.ownerID)\nOrganization: \(intent.organizationID)\nProvider project: \(intent.providerProjectID)\nCreation intent: \(intent.creationIntentID)\nCapture: \(intent.captureRunID)\nAdopt: \(intent.adoptRunID)\nSlot: \(intent.slotID)\nCustodian CDHash: \(hash)\nBinding expires (UTC): \(expiryUTC)\nBudget: one immutable public ID binding. Zero auth, item or network access.\nID attestation does not prove that a credential belongs to this provider ID."
            guard let id = RecoveryBindingInput.request(summary: summary, expiresAt: expiry, validate: {
                (try? RecoveryScope.authorization(mode: mode)) == intent && (try? NativeIdentity.currentHash()) == hash
            }) else { return false }
            let binding = try RecoveryIDBinding.create(providerKeyID: id, operatorAttested: true,
                intent: intent, codeHash: hash, now: Int64(Date().timeIntervalSince1970))
            try RecoveryLateBinding.save(binding, intent: intent, codeHash: hash)
            try RecoveryLateBinding.complete(intent: intent, codeHash: hash, mode: mode, now: Int64(Date().timeIntervalSince1970))
            let (readback, _) = try RecoveryLateBinding.load(intent: intent, codeHash: hash, mode: mode)
            return readback == binding
        } catch { return false }
    }

    private static func runIdentity() {
        do {
            let codeHash = try NativeIdentity.currentHash()
            let curl = try AdoptionCurl.identity()
            guard BridgeDigest.valid(codeHash, count: 40),
                  curl["curlSHA256"].map({ BridgeDigest.valid($0, count: 64) }) == true,
                  curl["curlCodeHash"].map({ BridgeDigest.valid($0, count: 40) }) == true else {
                RecoveryOutput.emit(mode: .fixture, action: "identity", outcome: "blocked")
                Darwin.exit(EXIT_FAILURE)
            }
            RecoveryOutput.identity(codeHash: codeHash, curl: curl)
        } catch {
            RecoveryOutput.emit(mode: .fixture, action: "identity", outcome: "blocked")
            Darwin.exit(EXIT_FAILURE)
        }
    }

    private static func openAdmission(path: String, mode: RecoveryMode, action: RecoveryAction) throws -> RecoveryAdmission {
        let scope = try RecoveryScope.current(mode: mode)
        let codeHash = try NativeIdentity.currentHash()
        return try RecoveryAdmission.open(
            path: path,
            mode: mode,
            action: action,
            now: Int64(Date().timeIntervalSince1970),
            actualHash: codeHash,
            scope: scope,
            startup: guiStartup
        )
    }

    @MainActor private static func runCapture(path: String, mode: RecoveryMode) -> Int32 {
        let admission: RecoveryAdmission
        do {
            admission = try openAdmission(path: path, mode: mode, action: .capture)
        } catch {
            RecoveryOutput.emit(mode: mode, action: "capture", outcome: "blocked")
            return EXIT_FAILURE
        }

        let app = DirectEntryApplication.shared
        app.setActivationPolicy(.regular)
        guard app is DirectEntryApplication else {
            RecoveryOutput.emit(mode: mode, action: "capture", outcome: "blocked", codeIdentityVerified: true)
            return EXIT_FAILURE
        }
        let delegate = RecoveryCaptureDelegate(admission: admission)
        app.delegate = delegate
        let menu = NSMenu()
        let root = NSMenuItem()
        menu.addItem(root)
        let actions = NSMenu()
        actions.addItem(withTitle: "Quit Secure Input", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        root.submenu = actions
        app.mainMenu = menu
        withExtendedLifetime(delegate) { app.run() }
        if !delegate.didEmitResult {
            delegate.finish(outcome: "cancelled", status: EXIT_FAILURE, terminate: false)
        }
        return delegate.exitStatus
    }

    private static func runDuplicate(path: String) -> Bool {
        do {
            let admission = try openAdmission(path: path, mode: .fixture, action: .duplicate)
            let bytes = Data(("ACTIVE054_NON_SECRET_INPUT_" + admission.envelope.slotID).utf8)
            let result = RecoveryStore.add(bytes, envelope: admission.envelope) {
                admission.revalidate(now: Int64(Date().timeIntervalSince1970))
            }
            let expectedDuplicate = result.state == .duplicate && result.addAttempts == 1
                && result.dataAttempts == 0 && result.dataReturns == 0
            RecoveryOutput.emit(
                mode: .fixture,
                action: "duplicate",
                outcome: expectedDuplicate ? "duplicate" : (result.state == .saved ? "unexpectedSaved" : result.state.rawValue),
                addAttempts: result.addAttempts,
                dataAttempts: result.dataAttempts,
                dataReturns: result.dataReturns,
                codeIdentityVerified: true,
                unexpectedItemCreated: result.state == .saved
            )
            return expectedDuplicate
        } catch {
            RecoveryOutput.emit(mode: .fixture, action: "duplicate", outcome: "blocked")
            return false
        }
    }

    @MainActor private static func runAdoption(path: String, mode: RecoveryMode) -> Bool {
        let admission: RecoveryAdmission
        do {
            admission = try openAdmission(path: path, mode: mode, action: .adopt)
        } catch {
            RecoveryOutput.emit(mode: mode, action: "adopt", outcome: "blocked")
            return false
        }

        let codeIdentityVerified = (try? NativeIdentity.currentHash()) == admission.envelope.codeHash
        let expectedCurl = [
            "curlSHA256": admission.envelope.curlSHA256,
            "curlCodeHash": admission.envelope.curlCodeHash
        ]
        let curlIdentityVerified = (try? AdoptionCurl.identity()) == expectedCurl
        guard codeIdentityVerified && curlIdentityVerified else {
            RecoveryOutput.emit(
                mode: mode,
                action: "adopt",
                outcome: "blocked",
                authDataReads: admission.auth?.reads ?? 0,
                codeIdentityVerified: codeIdentityVerified,
                curlIdentityVerified: curlIdentityVerified
            )
            return false
        }

        guard RecoveryConfirmation.request(summary: admission.confirmationSummary,
            expiresAt: admission.envelope.expiresAt, validate: {
                admission.revalidate(now: Int64(Date().timeIntervalSince1970))
            }) else {
            RecoveryOutput.emit(mode: mode, action: "adopt", outcome: RecoveryConfirmation.outcome == .expired ? "expired" : "cancelled",
                codeIdentityVerified: codeIdentityVerified, curlIdentityVerified: curlIdentityVerified)
            return false
        }

        let flow = RecoveryFlow(admission.envelope)
        var attributeQueries = 0
        var referenceResolutions = 0, backendChecks = 0
        var dataAttempts = 0
        var dataReturns = 0
        var authReadCalls = 0
        let now = { Int64(Date().timeIntervalSince1970) }
        flow.run(
            confirmed: true,
            now: now,
            validate: { admission.revalidate(now: now()) },
            auth: {
                guard authReadCalls == 0, let authPin = admission.auth else { return nil }
                authReadCalls += 1
                return try? authPin.read()
            },
            value: {
                guard let receipt = admission.receipt,
                      let creationWindow = admission.creationWindow else { return nil }
                return RecoveryStore.read(
                    receipt,
                    creationWindow: creationWindow,
                    allowed: {
                        codeIdentityVerified && curlIdentityVerified && admission.revalidate(now: now())
                    },
                    onReference: { referenceResolutions += 1 },
                    onBackend: { backendChecks += 1 },
                    onAttributes: { attributeQueries += 1 },
                    onDataAttempt: { dataAttempts += 1 },
                    onDataReturn: { dataReturns += 1 }
                )
            },
            send: { stage, value, auth in
                RecoveryTransport.send(stage: stage, value: value, auth: auth, admission: admission)
            }
        )

        let outcome = flow.state.rawValue
        let accepted = mode == .fixture
            ? flow.state == .fixtureAccepted
            : flow.state == .consumerAccepted
        RecoveryOutput.emit(
            mode: mode,
            action: "adopt",
            outcome: outcome,
            dataAttempts: dataAttempts,
            dataReturns: dataReturns,
            attributeQueries: attributeQueries,
            persistentReferenceResolutions: referenceResolutions,
            backendChecks: backendChecks,
            authDataReads: admission.auth?.reads ?? 0,
            curlChildren: flow.curlChildren,
            authAttempts: flow.authAttempts,
            valueAttempts: flow.valueAttempts,
            transportAttempts: flow.transportAttempts,
            codeIdentityVerified: codeIdentityVerified,
            curlIdentityVerified: curlIdentityVerified
        )
        return accepted
    }
}

@MainActor private final class RecoveryCaptureDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, NSTextFieldDelegate {
    private let admission: RecoveryAdmission
    private let field = DirectEntryField(frame: NSRect(x: 28, y: 133, width: 594, height: 30))
    private let save: NSButton
    private let status = NSTextField(wrappingLabelWithString: "")
    private var window: DirectEntryWindow!
    private var timer: Timer?
    private var receivedInput = false
    private var secureInputObserved = false
    private var isClearing = false
    private var isSubmitting = false
    private var receiptWritten = false
    private var proofWritten = false
    private var addAttempts = 0
    private var dataAttempts = 0
    private var dataReturns = 0
    private var outcome = "blocked"
    private(set) var didEmitResult = false
    private(set) var exitStatus: Int32 = EXIT_FAILURE

    init(admission: RecoveryAdmission) {
        self.admission = admission
        self.save = NSButton(
            title: admission.envelope.mode == .fixture ? "Save fixture value" : "Store credential",
            target: nil,
            action: nil
        )
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let isFixture = admission.envelope.mode == .fixture
        let windowHeight: CGFloat = 730
        window = DirectEntryWindow(
            contentRect: NSRect(x: 0, y: 0, width: 650, height: windowHeight),
            styleMask: [.titled, .closable],
            backing: .buffered,
            defer: false
        )
        let modeLabel = admission.envelope.mode == .fixture ? "Fixture" : "Approved Provider Key"
        window.title = "EMORAPY Secure Input — " + modeLabel
        window.delegate = self
        window.isReleasedWhenClosed = false

        let title = NSTextField(labelWithString: "Native Secure Input — " + modeLabel)
        title.font = .boldSystemFont(ofSize: 22)
        title.frame = NSRect(x: 28, y: 672, width: 594, height: 30)
        let noticeText = isFixture
            ? "Synthetic fixture only. Enter the public sentinel directly. Do not enter a real credential; no copy or paste."
            : "Enter the approved provider credential directly once. No paste, copy, reveal, drag, or undo."
        let notice = NSTextField(wrappingLabelWithString: noticeText)
        notice.frame = NSRect(x: 28, y: 615, width: 594, height: 50)
        let target = NSTextField(wrappingLabelWithString: admission.confirmationSummary)
        target.frame = NSRect(x: 28, y: 184, width: 594, height: 420)
        target.font = .monospacedSystemFont(ofSize: 11, weight: .regular)

        field.restrictInputSources()
        field.frame = NSRect(x: 28, y: 140, width: 594, height: 30)
        field.placeholderString = isFixture ? "Public fixture value only" : "Direct entry only"
        field.setAccessibilityLabel(isFixture ? "Synthetic fixture input" : "Provider credential input")
        field.isAutomaticTextCompletionEnabled = false
        field.contentType = NSTextContentType(rawValue: "")
        field.unregisterDraggedTypes()
        field.delegate = self
        field.target = self
        field.action = #selector(submit)

        save.frame = NSRect(x: 390, y: isFixture ? 80 : 82, width: 232, height: 32)
        save.target = self
        save.action = #selector(submit)
        save.isEnabled = false
        window.submitButton = save
        window.submitHandler = { [weak self] in self?.submit() }

        let cancel = NSButton(title: "Cancel and clear", target: self, action: #selector(cancelInput))
        cancel.frame = NSRect(x: 28, y: isFixture ? 80 : 82, width: 160, height: 32)
        cancel.keyEquivalent = "\u{1b}"
        status.frame = NSRect(x: 28, y: 15, width: 594, height: 53)
        for view in [title, notice, target, field, save, cancel, status] { window.contentView?.addSubview(view) }

        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        window.makeFirstResponder(field)
        guard admission.envelope.active(at: Int64(Date().timeIntervalSince1970)),
              admission.revalidate(now: Int64(Date().timeIntervalSince1970)) else {
            finish(outcome: "blocked", status: EXIT_FAILURE)
            return
        }
        save.isEnabled = true
        status.stringValue = isFixture
            ? "Ready for direct fixture entry. The input clears when this operation ends."
            : "Ready for direct provider key entry. The input clears when this operation ends."
        timer = Timer.scheduledTimer(timeInterval: 0.25, target: self, selector: #selector(expiryTick), userInfo: nil, repeats: true)
    }

    @objc private func expiryTick() {
        if !admission.envelope.active(at: Int64(Date().timeIntervalSince1970)) {
            finish(outcome: "expired", status: EXIT_FAILURE)
        }
    }

    func controlTextDidBeginEditing(_ notification: Notification) {
        secureInputObserved = secureInputObserved || IsSecureEventInputEnabled()
        guard let editor = field.currentEditor() as? NSTextView else { return }
        editor.usesFindBar = false
        editor.allowedInputSourceLocales = [NSAllRomanInputSourcesLocaleIdentifier]
        editor.allowsUndo = false
        editor.undoManager?.removeAllActions()
        editor.isAutomaticTextCompletionEnabled = false
        editor.isAutomaticSpellingCorrectionEnabled = false
        editor.isAutomaticTextReplacementEnabled = false
        editor.isAutomaticQuoteSubstitutionEnabled = false
        editor.isAutomaticDashSubstitutionEnabled = false
        editor.isContinuousSpellCheckingEnabled = false
        editor.isGrammarCheckingEnabled = false
        editor.contentType = NSTextContentType(rawValue: "")
        editor.unregisterDraggedTypes()
        if #available(macOS 14.0, *) { editor.inlinePredictionType = .no }
        if #available(macOS 15.0, *) { editor.writingToolsBehavior = .none }
    }

    func controlTextDidChange(_ notification: Notification) { receivedInput = true }

    func controlTextDidEndEditing(_ notification: Notification) {
        guard !isClearing, !isSubmitting, !didEmitResult else { return }
        stopOnFocusLoss()
    }

    func windowDidResignKey(_ notification: Notification) { stopOnFocusLoss() }

    func applicationDidResignActive(_ notification: Notification) { stopOnFocusLoss() }

    private func stopOnFocusLoss() {
        guard window != nil, !isClearing, !isSubmitting, !didEmitResult else { return }
        let hadInput = receivedInput || !field.stringValue.isEmpty || !(field.currentEditor()?.string.isEmpty ?? true)
        // AppKit may construct a visible but inactive window during direct
        // launch. Nothing can be saved until the unchanged secure-focus gate
        // passes. Empty startup transitions clear the editor without consuming
        // entry; any transition after text entry remains terminal.
        guard hadInput else { clearEntry(preserveFocus: false); return }
        finish(outcome: "focusLost", status: EXIT_FAILURE)
    }

    private func secureFocusGate() -> Bool {
        secureInputStillActive() && field.currentEditor() != nil
    }

    private func secureInputStillActive() -> Bool {
        NSApp is DirectEntryApplication && NSApp.isActive && window.isKeyWindow && IsSecureEventInputEnabled()
    }

    private func clearEntry(preserveFocus: Bool) {
        guard !isClearing else { return }
        isClearing = true
        defer { isClearing = false }
        field.currentEditor()?.string = ""
        field.stringValue = ""
        field.undoManager?.removeAllActions()
        if !preserveFocus { window.makeFirstResponder(nil) }
    }

    @objc private func submit() {
        guard !didEmitResult, !isSubmitting else { return }
        isSubmitting = true
        defer { isSubmitting = false }

        let now = Int64(Date().timeIntervalSince1970)
        guard admission.envelope.active(at: now), admission.revalidate(now: now) else {
            finish(outcome: "blocked", status: EXIT_FAILURE)
            return
        }
        guard secureFocusGate() else {
            finish(outcome: "protectionUnavailable", status: EXIT_FAILURE)
            return
        }
        secureInputObserved = true
        field.validateEditing()
        let protectedAtSubmit = secureInputObserved && secureFocusGate()
        var inputData = Data(field.stringValue.utf8)
        clearEntry(preserveFocus: true)
        guard RecoveryInput.accepts(inputData, mode: admission.envelope.mode, slotID: admission.envelope.slotID) else {
            inputData.resetBytes(in: 0..<inputData.count)
            finish(outcome: "invalidInput", status: EXIT_FAILURE)
            return
        }
        let result = RecoveryStore.add(inputData, envelope: admission.envelope) { [weak self] in
            guard let self, protectedAtSubmit, self.secureInputStillActive() else { return false }
            return self.admission.revalidate(now: Int64(Date().timeIntervalSince1970))
        }
        inputData.resetBytes(in: 0..<inputData.count)
        addAttempts = result.addAttempts
        dataAttempts = result.dataAttempts
        dataReturns = result.dataReturns
        clearEntry(preserveFocus: false)

        guard result.state == .saved else {
            finish(outcome: result.state.rawValue, status: EXIT_FAILURE)
            return
        }
        guard let receipt = result.receipt,
              receipt.matches(admission.envelope),
              admission.envelope.active(at: Int64(Date().timeIntervalSince1970)),
              admission.revalidate(now: Int64(Date().timeIntervalSince1970)),
              persist(receipt: receipt) else {
            finish(outcome: "receiptUnknown", status: EXIT_FAILURE)
            return
        }
        finish(outcome: "saved", status: EXIT_SUCCESS)
    }

    private func persist(receipt: RecoveryReceipt) -> Bool {
        do {
            var receiptData = try receipt.encode()
            defer { receiptData.resetBytes(in: 0..<receiptData.count) }
            guard let decoded = try? RecoveryReceipt.decode(receiptData), decoded.matches(admission.envelope) else { return false }
            let root = URL(fileURLWithPath: admission.scope.root)
            let rootIdentity = try admission.scope.authorization.map { try RecoveryLateBinding.rootIdentity($0) }
            try RecoveryFilePin.writeExclusive(receiptData, to: root.appendingPathComponent("capture.receipt.json"), expectedDirectory: rootIdentity)
            receiptWritten = true

            let proof: [String: Any] = [
                "mode": admission.envelope.mode.rawValue,
                "outcome": "saved",
                "secureInputObserved": secureInputObserved,
                "issuedAt": admission.envelope.issuedAt,
                "expiresAt": admission.envelope.expiresAt,
                "receiptSHA256": BridgeDigest.hex(receiptData)
            ]
            let proofData = try JSONSerialization.data(withJSONObject: proof, options: [.sortedKeys])
            try RecoveryFilePin.writeExclusive(proofData, to: root.appendingPathComponent("capture.proof.json"), expectedDirectory: rootIdentity)
            proofWritten = true
            if let intent = admission.scope.authorization {
                let now = Int64(Date().timeIntervalSince1970)
                guard now >= receipt.savedAt, now < intent.captureDeadline,
                      admission.revalidate(now: now),
                      try RecoveryFilePin(root.appendingPathComponent("capture.receipt.json")).read() == receiptData,
                      try RecoveryFilePin(root.appendingPathComponent("capture.proof.json")).read() == proofData else { return false }
                let completion: [String: Any] = ["version": 1, "captureRunID": intent.captureRunID,
                    "codeHash": receipt.codeHash, "bindingSHA256": admission.scope.bindingSHA256,
                    "receiptSHA256": BridgeDigest.hex(receiptData), "proofSHA256": BridgeDigest.hex(proofData),
                    "completedAt": now]
                try RecoveryFilePin.writeExclusive(try JSONSerialization.data(withJSONObject: completion, options: .sortedKeys),
                    to: root.appendingPathComponent("capture.completion.json"), expectedDirectory: rootIdentity)
            }
            return true
        } catch {
            return false
        }
    }

    @objc private func cancelInput() { finish(outcome: "cancelled", status: EXIT_FAILURE) }

    func windowWillClose(_ notification: Notification) {
        if !didEmitResult { finish(outcome: "cancelled", status: EXIT_FAILURE, terminate: false) }
        NSApp.terminate(nil)
    }

    func applicationWillTerminate(_ notification: Notification) {
        timer?.invalidate()
        if !didEmitResult { finish(outcome: "cancelled", status: EXIT_FAILURE, terminate: false) }
    }

    func finish(outcome: String, status: Int32, terminate: Bool = true) {
        guard !didEmitResult else { return }
        didEmitResult = true
        self.outcome = outcome
        exitStatus = status
        timer?.invalidate()
        save.isEnabled = false
        field.isEnabled = false
        clearEntry(preserveFocus: false)
        RecoveryOutput.emit(
            mode: admission.envelope.mode,
            action: "capture",
            outcome: self.outcome,
            secureInputObserved: secureInputObserved,
            addAttempts: addAttempts,
            dataAttempts: dataAttempts,
            dataReturns: dataReturns,
            codeIdentityVerified: true,
            receiptWritten: receiptWritten,
            proofWritten: proofWritten
        )
        if terminate { Darwin.exit(status) }
    }
}
