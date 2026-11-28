import AppKit
import Foundation

@MainActor enum RecoveryNativeLifecycle {
    static func run(_ app: NSApplication, present: @escaping () -> Void) {
        let delegate = RecoveryPresentationDelegate(present: present)
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
        app.delegate = nil
    }
    static func stop(_ app: NSApplication) {
        app.stop(nil)
        // Wake nextEvent after timer-driven cancellation. This application-
        // defined event is not a key/mouse event and cannot confirm an action.
        if let wake = NSEvent.otherEvent(with: .applicationDefined, location: .zero,
            modifierFlags: [], timestamp: 0, windowNumber: 0, context: nil,
            subtype: 0, data1: 0, data2: 0) { app.postEvent(wake, atStart: true) }
    }
}

@MainActor private final class RecoveryPresentationDelegate: NSObject, NSApplicationDelegate {
    private let present: () -> Void
    init(present: @escaping () -> Void) { self.present = present }
    func applicationDidFinishLaunching(_ notification: Notification) { present() }
}

@MainActor enum RecoveryConfirmation {
    private(set) static var outcome: RecoveryConsentState = .awaiting
    static func request(summary: String, expiresAt: Int64, validate: @escaping () -> Bool) -> Bool {
        outcome = .awaiting
        guard validSummary(summary) else { return false }
        let now = Int64(Date().timeIntervalSince1970)
        guard expiresAt > now, validate() else { return false }

        guard let application = DirectEntryApplication.shared as? DirectEntryApplication else { return false }
        application.setActivationPolicy(.regular)

        let window = RecoveryConfirmationWindow(
            contentRect: NSRect(x: 0, y: 0, width: 700, height: 500),
            styleMask: [.titled, .closable],
            backing: .buffered,
            defer: false
        )
        window.title = "Confirm bounded adoption"
        window.isReleasedWhenClosed = false
        window.defaultButtonCell = nil

        let heading = NSTextField(labelWithString: "Review and explicitly adopt this operation")
        heading.font = .boldSystemFont(ofSize: 18)
        heading.frame = NSRect(x: 24, y: 450, width: 652, height: 28)

        let disclosure = NSTextField(wrappingLabelWithString:
            "Adopt starts the single bounded operation. Cancel or expiry stops before auth contents, Keychain item resolution, or network requests."
        )
        disclosure.frame = NSRect(x: 24, y: 395, width: 652, height: 44)

        let expiry = NSTextField(labelWithString: "Expires (UTC): " + utcTimestamp(expiresAt))
        expiry.frame = NSRect(x: 24, y: 368, width: 652, height: 20)

        let scroll = NSScrollView(frame: NSRect(x: 24, y: 80, width: 652, height: 270))
        scroll.borderType = .bezelBorder
        scroll.hasVerticalScroller = true
        scroll.hasHorizontalScroller = false
        scroll.autohidesScrollers = true

        let summaryView = NSTextView(frame: NSRect(origin: .zero, size: scroll.contentSize))
        summaryView.string = summary
        summaryView.isEditable = false
        summaryView.isSelectable = true
        summaryView.isRichText = false
        summaryView.importsGraphics = false
        summaryView.allowsUndo = false
        summaryView.usesFontPanel = false
        summaryView.isVerticallyResizable = true
        summaryView.isHorizontallyResizable = false
        summaryView.autoresizingMask = [.width]
        summaryView.minSize = NSSize(width: 0, height: scroll.contentSize.height)
        summaryView.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
        summaryView.font = .monospacedSystemFont(ofSize: 12, weight: .regular)
        summaryView.setAccessibilityLabel("Read-only operation summary")
        summaryView.textContainerInset = NSSize(width: 10, height: 10)
        summaryView.textContainer?.containerSize = NSSize(width: scroll.contentSize.width, height: CGFloat.greatestFiniteMagnitude)
        summaryView.textContainer?.widthTracksTextView = true
        scroll.documentView = summaryView

        let cancel = NSButton(title: "Cancel", target: nil, action: nil)
        cancel.frame = NSRect(x: 24, y: 24, width: 120, height: 32)
        cancel.keyEquivalent = "\u{1b}"

        let adopt = NSButton(title: "Adopt", target: nil, action: nil)
        adopt.frame = NSRect(x: 556, y: 24, width: 120, height: 32)
        adopt.keyEquivalent = ""
        adopt.isEnabled = true

        for view in [heading, disclosure, expiry, scroll, cancel, adopt] {
            window.contentView?.addSubview(view)
        }

        let session = RecoveryConfirmationSession(
            application: application,
            window: window,
            expiresAt: expiresAt,
            consent: RecoveryConsent(expiresAt: expiresAt),
            validate: validate
        )
        window.delegate = session
        cancel.target = session
        cancel.action = #selector(RecoveryConfirmationSession.cancel)
        adopt.target = session
        adopt.action = #selector(RecoveryConfirmationSession.adopt)

        window.center()
        window.initialFirstResponder = cancel
        let expiryTimer = Timer(
            timeInterval: 0.2,
            target: session,
            selector: #selector(RecoveryConfirmationSession.expire),
            userInfo: nil,
            repeats: true
        )
        session.expiryTimer = expiryTimer
        RunLoop.main.add(expiryTimer, forMode: .common)
        RunLoop.main.add(expiryTimer, forMode: .modalPanel)

        RecoveryNativeLifecycle.run(application) {
            window.makeKeyAndOrderFront(nil)
            application.activate(ignoringOtherApps: true)
            window.makeFirstResponder(cancel)
        }
        session.expiryTimer?.invalidate()
        window.orderOut(nil)
        window.close()
        let accepted = session.didAccept && session.admits(now: Int64(Date().timeIntervalSince1970))
        outcome = session.decision
        return accepted
    }

    private static func validSummary(_ summary: String) -> Bool {
        guard !summary.isEmpty, summary.utf8.count <= 4096 else { return false }
        return summary.unicodeScalars.allSatisfy { scalar in
            scalar == "\n" || scalar == "\t" || !CharacterSet.controlCharacters.contains(scalar)
        }
    }

    private static func utcTimestamp(_ seconds: Int64) -> String {
        ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: TimeInterval(seconds)))
    }
}

@MainActor private final class RecoveryConfirmationWindow: NSWindow {
    override func sendEvent(_ event: NSEvent) {
        if event.type == .keyDown, [36, 76].contains(Int(event.keyCode)) { return }
        super.sendEvent(event)
    }
}

@MainActor private final class RecoveryConfirmationSession: NSObject, NSWindowDelegate {
    var decision: RecoveryConsentState { consent.state }
    private let application: DirectEntryApplication
    private weak var window: NSWindow?
    private let expiresAt: Int64
    private let validate: () -> Bool
    private var consent: RecoveryConsent
    var expiryTimer: Timer?
    private(set) var didAccept = false
    private var finished = false
    private var hasBecomeKey = false

    init(application: DirectEntryApplication, window: NSWindow, expiresAt: Int64,
         consent: RecoveryConsent, validate: @escaping () -> Bool) {
        self.application = application
        self.window = window
        self.expiresAt = expiresAt
        self.consent = consent
        self.validate = validate
        super.init()
    }

    @objc func cancel() {
        guard !finished else { return }
        consent.cancel()
        stopModal()
    }

    @objc func adopt() {
        guard !finished,
              application.isActive,
              window?.isKeyWindow == true else { return }
        let now = Int64(Date().timeIntervalSince1970)
        guard now < expiresAt else {
            consent.expire(now: now)
            stopModal()
            return
        }
        guard validate() else {
            consent.cancel()
            stopModal()
            return
        }
        didAccept = consent.confirm(now: now, expiresAt: expiresAt)
        stopModal()
    }

    func windowWillClose(_ notification: Notification) { cancel() }

    func windowDidBecomeKey(_ notification: Notification) { hasBecomeKey = true }

    func windowDidResignKey(_ notification: Notification) {
        guard hasBecomeKey else { return }
        cancel()
    }

    @objc func expire() {
        let now = Int64(Date().timeIntervalSince1970)
        guard now >= expiresAt else { return }
        consent.expire(now: now)
        stopModal()
    }

    func admits(now: Int64) -> Bool {
        consent.expire(now: now)
        return didAccept && consent.admits(now: now)
    }

    private func stopModal() {
        guard !finished else { return }
        finished = true
        expiryTimer?.invalidate()
        RecoveryNativeLifecycle.stop(application)
    }
}
