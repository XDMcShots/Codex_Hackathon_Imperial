import AppKit
import Carbon
import Foundation

// Unvalidated ID input stays masked and never enters a result/log. This is
// public metadata attestation, not proof of provider ownership of secret bytes.
@MainActor enum RecoveryBindingInput {
    static func request(summary: String, expiresAt: Int64, validate: @escaping () -> Bool) -> String? {
        guard expiresAt > Int64(Date().timeIntervalSince1970), validate(),
              let app = DirectEntryApplication.shared as? DirectEntryApplication else { return nil }
        app.setActivationPolicy(.regular)
        let session = BindingInputSession(summary: summary, expiresAt: expiresAt, validate: validate)
        RecoveryNativeLifecycle.run(app) { session.show() }
        let result = session.accepted ? session.validatedID : nil
        session.clear()
        session.window.orderOut(nil)
        session.window.close()
        return result
    }
}

@MainActor private final class BindingInputSession: NSObject, NSWindowDelegate, NSTextFieldDelegate {
    let window: DirectEntryWindow
    let field = DirectEntryField(frame: NSRect(x: 24, y: 132, width: 702, height: 30))
    private let attestation = NSButton(checkboxWithTitle: "I confirm this exact public ID belongs to the approved creation intent", target: nil, action: nil)
    private let submitButton = NSButton(title: "Validate public ID", target: nil, action: nil)
    private let idLabel = NSTextField(labelWithString: "Public ID has not been validated.")
    private let expiresAt: Int64
    private let validate: () -> Bool
    private var timer: Timer?
    private var hadInput = false, finishing = false
    private(set) var validatedID: String?
    private(set) var accepted = false

    init(summary: String, expiresAt: Int64, validate: @escaping () -> Bool) {
        self.expiresAt = expiresAt; self.validate = validate
        window = DirectEntryWindow(contentRect: NSRect(x: 0, y: 0, width: 750, height: 560),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        super.init()
        window.title = "Bind one public provider ID"
        window.isReleasedWhenClosed = false; window.delegate = self
        let heading = NSTextField(labelWithString: "Bind the single approved creation output")
        heading.font = .boldSystemFont(ofSize: 19)
        heading.frame = NSRect(x: 24, y: 510, width: 702, height: 28)
        let description = NSTextField(wrappingLabelWithString: summary)
        description.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
        description.frame = NSRect(x: 24, y: 237, width: 702, height: 260)
        idLabel.frame = NSRect(x: 24, y: 184, width: 702, height: 40)
        idLabel.maximumNumberOfLines = 2
        field.placeholderString = "Public key ID only; never enter the credential value"
        field.setAccessibilityLabel("Masked public provider ID")
        field.restrictInputSources(); field.unregisterDraggedTypes(); field.delegate = self
        field.isAutomaticTextCompletionEnabled = false; field.contentType = NSTextContentType(rawValue: "")
        attestation.frame = NSRect(x: 24, y: 93, width: 702, height: 28)
        attestation.isEnabled = false
        submitButton.frame = NSRect(x: 494, y: 30, width: 232, height: 32)
        submitButton.target = self; submitButton.action = #selector(submit)
        window.submitButton = submitButton; window.submitHandler = { [weak self] in self?.submit() }
        let cancel = NSButton(title: "Cancel and clear", target: self, action: #selector(cancel))
        cancel.frame = NSRect(x: 24, y: 30, width: 170, height: 32); cancel.keyEquivalent = "\u{1b}"
        for view in [heading, description, idLabel, field, attestation, submitButton, cancel] { window.contentView?.addSubview(view) }
    }
    func show() {
        window.center(); window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true); window.makeFirstResponder(field)
        timer = Timer(timeInterval: 0.2, target: self, selector: #selector(tick), userInfo: nil, repeats: true)
        if let timer { RunLoop.main.add(timer, forMode: .common); RunLoop.main.add(timer, forMode: .modalPanel) }
    }
    func controlTextDidBeginEditing(_ notification: Notification) {
        guard let editor = field.currentEditor() as? NSTextView else { return }
        editor.allowsUndo = false; editor.undoManager?.removeAllActions()
        editor.isAutomaticTextCompletionEnabled = false; editor.isAutomaticSpellingCorrectionEnabled = false
        editor.isAutomaticTextReplacementEnabled = false; editor.isAutomaticQuoteSubstitutionEnabled = false
        editor.isAutomaticDashSubstitutionEnabled = false; editor.isContinuousSpellCheckingEnabled = false
        editor.isGrammarCheckingEnabled = false; editor.unregisterDraggedTypes()
        editor.allowedInputSourceLocales = [NSAllRomanInputSourcesLocaleIdentifier]
        if #available(macOS 14.0, *) { editor.inlinePredictionType = .no }
        if #available(macOS 15.0, *) { editor.writingToolsBehavior = .none }
    }
    func controlTextDidChange(_ notification: Notification) { hadInput = true }
    func windowDidResignKey(_ notification: Notification) {
        if hadInput || validatedID != nil { cancel() }
    }
    func windowWillClose(_ notification: Notification) { cancel() }
    @objc private func tick() { if Int64(Date().timeIntervalSince1970) >= expiresAt { cancel() } }
    @objc private func cancel() { finish(accepted: false) }
    @objc private func submit() {
        guard !finishing, NSApp.isActive, window.isKeyWindow,
              Int64(Date().timeIntervalSince1970) < expiresAt, validate() else { cancel(); return }
        if validatedID == nil {
            guard IsSecureEventInputEnabled(), field.currentEditor() != nil else { cancel(); return }
            field.validateEditing()
            let candidate = field.stringValue
            field.currentEditor()?.string = ""; field.stringValue = ""
            guard RecoveryIDBinding.validProviderKeyID(candidate) else { cancel(); return }
            validatedID = candidate
            field.isEnabled = false
            idLabel.stringValue = "Validated public key ID: " + candidate
            attestation.isEnabled = true
            submitButton.title = "Bind public ID once"
            window.makeFirstResponder(attestation)
            return
        }
        guard attestation.state == .on else { return }
        finish(accepted: true)
    }
    private func finish(accepted: Bool) {
        guard !finishing else { return }; finishing = true
        self.accepted = accepted
        timer?.invalidate()
        if !accepted { validatedID = nil }
        field.currentEditor()?.string = ""; field.stringValue = ""
        RecoveryNativeLifecycle.stop(NSApp)
    }
    func clear() {
        timer?.invalidate(); finishing = true; validatedID = nil
        field.currentEditor()?.string = ""; field.stringValue = ""
    }
}
