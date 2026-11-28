import AppKit
import Foundation
import Security
import Carbon

@MainActor final class InputDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, NSTextFieldDelegate {
    var window: DirectEntryWindow!
    let field = DirectEntryField(frame: NSRect(x: 28, y: 133, width: 594, height: 30))
    let save = NSButton(title: "Save synthetic value", target: nil, action: nil)
    let status = NSTextField(wrappingLabelWithString: "")
    var session: CaptureSession?
    var timer: Timer?
    var receivedInput = false
    var observedSecureInput = false
    var isClearing = false
    var isSubmitting = false
    var emitted = false
    var authorityDirectory: URL?
    var authorityPath: String?
    var authorityBytes: Data?

    func applicationDidFinishLaunching(_ notification: Notification) {
        window = DirectEntryWindow(contentRect: NSRect(x: 0, y: 0, width: 650, height: 330), styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.title = "EMORAPY Secure Input — Synthetic qualification"
        window.delegate = self
        window.isReleasedWhenClosed = false
        let title = NSTextField(labelWithString: "Native Secure Input")
        title.font = .boldSystemFont(ofSize: 22); title.frame = NSRect(x: 28, y: 276, width: 594, height: 30)
        let notice = NSTextField(wrappingLabelWithString: "Synthetic qualification only. Do not enter a real key. Direct entry; no paste, reveal or copy.")
        notice.frame = NSRect(x: 28, y: 223, width: 594, height: 45)
        let target = NSTextField(wrappingLabelWithString: "Authorization unavailable.")
        target.frame = NSRect(x: 28, y: 177, width: 594, height: 40)
        field.restrictInputSources()
        field.placeholderString = "Public synthetic value only"
        field.setAccessibilityLabel("Synthetic secure input")
        field.isAutomaticTextCompletionEnabled = false
        field.contentType = NSTextContentType(rawValue: "")
        field.unregisterDraggedTypes()
        field.delegate = self
        field.target = self; field.action = #selector(submit)
        save.frame = NSRect(x: 390, y: 80, width: 232, height: 32)
        save.target = self; save.action = #selector(submit); save.isEnabled = false
        window.submitButton = save; window.submitHandler = { [weak self] in self?.submit() }
        let cancel = NSButton(title: "Cancel and clear", target: self, action: #selector(cancelInput))
        cancel.frame = NSRect(x: 28, y: 80, width: 160, height: 32); cancel.keyEquivalent = "\u{1b}"
        status.frame = NSRect(x: 28, y: 15, width: 594, height: 53)
        for view in [title, notice, target, field, save, cancel, status] { window.contentView?.addSubview(view) }
        do {
            guard CommandLine.arguments.count == 1 || (CommandLine.arguments.count == 3 && CommandLine.arguments[1] == "--authorization") else { throw CaptureError.invalidEnvelope }
            var code: SecCode?
            guard SecCodeCopySelf([], &code) == errSecSuccess, let code,
                  SecCodeCheckValidity(code, [], nil) == errSecSuccess else { throw CaptureError.invalidEnvelope }
            var staticCode: SecStaticCode?
            guard SecCodeCopyStaticCode(code, [], &staticCode) == errSecSuccess, let staticCode else { throw CaptureError.invalidEnvelope }
            var info: CFDictionary?
            guard SecCodeCopySigningInformation(staticCode, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess,
                  let signing = info as? [String: Any], let hash = signing[kSecCodeInfoUnique as String] as? Data else { throw CaptureError.invalidEnvelope }
            let codeHash = hash.map { String(format: "%02x", $0) }.joined()
            let path = CommandLine.arguments.count == 3 ? CommandLine.arguments[2] : Bundle.main.bundleURL.deletingLastPathComponent().appendingPathComponent("authorization.json").path
            authorityDirectory = URL(fileURLWithPath: path).deletingLastPathComponent()
            let rawAuthority = try EnvelopeFile.load(path)
            let envelope = try Envelope.decode(rawAuthority, now: Int64(Date().timeIntervalSince1970), actualHash: codeHash)
            let scope = try HttpRunScope.current()
            if authorityDirectory?.lastPathComponent.hasPrefix("http-op-") == true ||
                envelope.runID == scope.captureRunID || envelope.slotID == scope.slotID {
                guard envelope.runID == scope.captureRunID, envelope.slotID == scope.slotID,
                      envelope.issuedAt >= scope.notBefore,
                      scope.admitsCaptureDirectory(URL(fileURLWithPath: path).deletingLastPathComponent()) else { throw CaptureError.invalidEnvelope }
            }
            try OnceClaim.create(directory: URL(fileURLWithPath: path).deletingLastPathComponent(), runID: envelope.runID)
            authorityPath = path; authorityBytes = rawAuthority
            session = CaptureSession(envelope: envelope)
            let expiry = ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: TimeInterval(envelope.expiresAt)))
            target.stringValue = "login Keychain · " + envelope.service + "\nExpires " + expiry + "; one add, no overwrite."
            save.isEnabled = true
            status.stringValue = "Ready for public synthetic input. No provider request is made."
            timer = Timer.scheduledTimer(timeInterval: 0.25, target: self, selector: #selector(expiryTick), userInfo: nil, repeats: true)
        } catch {
            field.isEnabled = false
            status.stringValue = "Blocked: invalid, expired, changed, unsafe or already used authorization. No Keychain operation."
        }
        window.center(); window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        if session != nil { window.makeFirstResponder(field) }
    }

    @objc func expiryTick() {
        guard let session else { return }; session.tick(now: Int64(Date().timeIntervalSince1970)); render()
    }

    func controlTextDidBeginEditing(_ obj: Notification) {
        observedSecureInput = observedSecureInput || IsSecureEventInputEnabled()
        if let editor = field.currentEditor() as? NSTextView {
            editor.usesFindBar = false
            editor.allowedInputSourceLocales = [NSAllRomanInputSourcesLocaleIdentifier]
            editor.allowsUndo = false; editor.undoManager?.removeAllActions()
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
    }

    func controlTextDidChange(_ obj: Notification) { receivedInput = true }
    func controlTextDidEndEditing(_ obj: Notification) {
        guard !isClearing, !isSubmitting, session?.state == .ready else { return }
        stopOnFocusLoss()
    }
    func windowDidResignKey(_ notification: Notification) { stopOnFocusLoss() }
    func stopOnFocusLoss() {
        guard !isClearing, !isSubmitting, session?.state == .ready else { return }
        let hadInput = receivedInput || !field.stringValue.isEmpty || !(field.currentEditor()?.string.isEmpty ?? true)
        session?.focusLost(hadInput: hadInput); clearInput(); render()
    }
    func clearInput() {
        guard !isClearing else { return }; isClearing = true
        defer { isClearing = false }
        field.currentEditor()?.string = ""
        window.makeFirstResponder(nil)
        field.stringValue = ""
        field.undoManager?.removeAllActions()
    }

    @objc func submit() {
        guard let session, session.state == .ready else { return }
        isSubmitting = true; defer { isSubmitting = false }
        guard let path = authorityPath, let original = authorityBytes,
              let current = try? EnvelopeFile.load(path), current == original else {
            session.protectionFailed(); clearInput(); render(); return
        }
        guard NSApp is DirectEntryApplication, NSApp.isActive, window.isKeyWindow,
              field.currentEditor() != nil, IsSecureEventInputEnabled() else {
            session.protectionFailed(); clearInput(); render(); return
        }
        observedSecureInput = true
        // NSControl commits its native secure editor into the cell; do not read
        // the secure editor's presentation string as the credential value.
        field.validateEditing()
        let value = field.stringValue
        save.isEnabled = false
        session.submit(value, now: Int64(Date().timeIntervalSince1970)) { bytes in
            self.clearInput()
            guard let directory = self.authorityDirectory else { return .denied }
            return KeychainStore(envelope: session.envelope).add(bytes, receiptDirectory: directory)
        }
        clearInput()
        render()
    }

    @objc func cancelInput() { session?.cancel(); clearInput(); render() }
    func applicationDidResignActive(_ notification: Notification) {
        stopOnFocusLoss()
    }
    func windowWillClose(_ notification: Notification) { session?.cancel(); clearInput(); emitResult(); NSApp.terminate(nil) }
    func applicationWillTerminate(_ notification: Notification) { timer?.invalidate(); session?.cancel(); clearInput(); emitResult() }

    func render() {
        guard let session, session.state != .ready else { return }
        timer?.invalidate(); clearInput(); field.isEnabled = false; save.isEnabled = false
        switch session.state {
        case .saved: status.stringValue = "Saved and verified. Input cleared. Close this window."
        case .savedUnverified: status.stringValue = "Created; readback unverified. Input cleared. Stop; do not retry."
        case .duplicate: status.stringValue = "Stopped: item already exists. It was not read or overwritten."
        case .cancelled: status.stringValue = "Cancelled. Input cleared. No store attempt."
        case .expired: status.stringValue = "Expired. Input cleared. No store attempt."
        case .protectionUnavailable: status.stringValue = "Stopped: secure input protection was not observed. Input cleared; no store attempt."
        case .invalidInput: status.stringValue = "Stopped: only the bound public synthetic value is accepted. Input cleared."
        default: status.stringValue = "Stopped. Input cleared. Do not retry; operator review required."
        }
        emitResult()
    }

    func emitResult() {
        guard !emitted else { return }; emitted = true
        let obj: [String: Any] = ["mode": "qualification", "outcome": session?.state.rawValue ?? "blocked", "attempted": session?.attempted ?? false, "secureInputObserved": observedSecureInput]
        if let data = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]) {
            if let directory = authorityDirectory, let session {
                let path = directory.appendingPathComponent("capture-" + session.envelope.runID + ".result.json").path
                do { try SafeMetadata.write(data, to: path) }
                catch { FileHandle.standardOutput.write(Data("{\"mode\":\"qualification\",\"outcome\":\"receiptUnknown\"}\n".utf8)); return }
                if session.state == .saved {
                    do {
                        let receipt = try EnvelopeFile.load(directory.appendingPathComponent("custody-" + session.envelope.runID + ".json").path)
                        let proof = try CaptureProof.make(capture: session.envelope, receiptData: receipt, resultData: data)
                        try SafeMetadata.write(proof, to: directory.appendingPathComponent("capture-" + session.envelope.runID + ".http-proof.json").path)
                    } catch {
                        status.stringValue = "Saved; HTTP capture proof unavailable. Stop; no retry."
                        FileHandle.standardOutput.write(Data("{\"mode\":\"qualification\",\"outcome\":\"receiptUnknown\"}\n".utf8)); return
                    }
                }
            }
            FileHandle.standardOutput.write(data); FileHandle.standardOutput.write(Data([10]))
        }
    }
}

@main struct NativeSecureInput {
    @MainActor static func main() {
        let arguments = CommandLine.arguments
        guard arguments.count == 1 || (arguments.count == 3 && ["--authorization", "--adopt-authorization", "--http-authorization"].contains(arguments[1])) else {
            FileHandle.standardOutput.write(Data("{\"mode\":\"qualification\",\"outcome\":\"blocked\"}\n".utf8)); return
        }
        let app = DirectEntryApplication.shared
        app.setActivationPolicy(.regular)
        guard app is DirectEntryApplication else { return }
        let delegate: NSObject & NSApplicationDelegate
        if arguments.count == 3 && arguments[1] == "--http-authorization" { delegate = HttpDelegate() }
        else if arguments.count == 3 && arguments[1] == "--adopt-authorization" { delegate = BridgeDelegate() }
        else { delegate = InputDelegate() }
        app.delegate = delegate
        let menu = NSMenu(); let root = NSMenuItem(); menu.addItem(root)
        let actions = NSMenu(); actions.addItem(withTitle: "Quit Secure Input", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        root.submenu = actions; app.mainMenu = menu
        withExtendedLifetime(delegate) { app.run() }
    }
}
