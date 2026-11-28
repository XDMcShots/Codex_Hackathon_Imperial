import AppKit
import Foundation

@MainActor final class BridgeDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    var window: NSWindow!
    let adopt = NSButton(title: "Forward public value to local sink", target: nil, action: nil)
    let status = NSTextField(wrappingLabelWithString: "")
    var session: AdoptionSession?
    var directory: URL?, authorityPath: String?, authorityBytes: Data?, receiptBytes: Data?, captureResultBytes: Data?, sink: URL?
    var timer: Timer?, emitted = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 710, height: 340), styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.title = "EMORAPY — Local consumer qualification"; window.delegate = self; window.isReleasedWhenClosed = false
        let title = NSTextField(labelWithString: "Retained-item reader and private pipe")
        title.font = .boldSystemFont(ofSize: 21); title.frame = NSRect(x: 24, y: 285, width: 662, height: 30)
        let target = NSTextField(wrappingLabelWithString: "Authorization unavailable.")
        target.frame = NSRect(x: 24, y: 145, width: 662, height: 130)
        adopt.frame = NSRect(x: 310, y: 90, width: 376, height: 32); adopt.target = self; adopt.action = #selector(submit); adopt.isEnabled = false
        let cancel = NSButton(title: "Cancel", target: self, action: #selector(cancelInput)); cancel.frame = NSRect(x: 24, y: 90, width: 140, height: 32)
        status.frame = NSRect(x: 24, y: 20, width: 662, height: 55)
        for view in [title, target, adopt, cancel, status] { window.contentView?.addSubview(view) }
        do {
            guard CommandLine.arguments.count == 3, CommandLine.arguments[1] == "--adopt-authorization" else { throw CaptureError.invalidEnvelope }
            let path = CommandLine.arguments[2], raw = try EnvelopeFile.load(path)
            let env = try BridgeEnvelope.decode(raw, now: Int64(Date().timeIntervalSince1970), actualHash: NativeIdentity.currentHash())
            let folder = URL(fileURLWithPath: path).deletingLastPathComponent()
            let receipt = try EnvelopeFile.load(folder.appendingPathComponent("custody-" + env.captureRunID + ".json").path)
            guard BridgeDigest.hex(receipt) == env.receiptSHA256 else { throw CaptureError.invalidEnvelope }
            _ = try CustodyReceipt.decode(receipt, envelope: env)
            let captureResult = try EnvelopeFile.load(folder.appendingPathComponent("capture-" + env.captureRunID + ".result.json").path)
            guard CaptureEvidence.accepts(captureResult) else { throw CaptureError.invalidEnvelope }
            let program = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/QualificationSink")
            try NativeIdentity.validateSink(program, digest: env.sinkSHA256, codeHash: env.sinkCodeHash)
            try OnceClaim.create(directory: folder, runID: env.runID)
            directory = folder; authorityPath = path; authorityBytes = raw; receiptBytes = receipt; captureResultBytes = captureResult; sink = program
            session = AdoptionSession(envelope: env)
            let expiry = ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: TimeInterval(env.expiresAt)))
            target.stringValue = "Qualification only — local bundled sink; no Railway request.\nItem: synthetic-" + env.slotID + "\nTarget contract: Production app OPENAI_API_KEY; stdin, skip-deploys.\nExpires " + expiry + ". One narrow read and one child; no retry/export."
            status.stringValue = "Ready. The retained public value is never displayed."
            adopt.isEnabled = true
            timer = Timer.scheduledTimer(timeInterval: 0.25, target: self, selector: #selector(tick), userInfo: nil, repeats: true)
        } catch { status.stringValue = "Blocked: invalid, changed, expired, unsafe or already used metadata. No item data read. Close this window." }
        window.center(); window.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true)
    }
    @objc func tick() {
        session?.expire(now: Int64(Date().timeIntervalSince1970)); render()
    }
    @objc func submit() {
        guard let session, session.state == .ready, NSApp.isActive, window.isKeyWindow else { return }
        guard let path = authorityPath, let raw = authorityBytes, let originalReceipt = receiptBytes, let originalCaptureResult = captureResultBytes, let folder = directory,
              let current = try? EnvelopeFile.load(path), current == raw,
              let receipt = try? EnvelopeFile.load(folder.appendingPathComponent("custody-" + session.envelope.captureRunID + ".json").path), receipt == originalReceipt,
              let captureResult = try? EnvelopeFile.load(folder.appendingPathComponent("capture-" + session.envelope.captureRunID + ".result.json").path), captureResult == originalCaptureResult,
              let sink, (try? NativeIdentity.validateSink(sink, digest: session.envelope.sinkSHA256, codeHash: session.envelope.sinkCodeHash)) != nil else {
            session.protectionFailed(); render(); return
        }
        adopt.isEnabled = false; timer?.invalidate()
        session.run(receiptData: receipt, now: { Int64(Date().timeIntervalSince1970) }, read: { KeychainStore.readCreated($0, envelope: session.envelope) },
            consume: { ConsumerBridge.forward($0, envelope: session.envelope, sink: sink) })
        render()
    }
    @objc func cancelInput() { session?.cancel(); render() }
    func render() {
        guard let session, session.state != .ready else { return }
        adopt.isEnabled = false; timer?.invalidate()
        status.stringValue = session.state == .forwarded ? "Local pipe verified. No Railway adoption occurred. Close this window." : "Stopped: " + session.state.rawValue + ". No retry; close this window."
        emit()
    }
    func emit() {
        guard !emitted, let session, let directory else { return }; emitted = true
        let result: [String: Any] = ["mode": "qualification", "outcome": session.state.rawValue, "readerAttempted": session.readerAttempted, "consumerAttempted": session.consumerAttempted, "railwayRequest": false]
        guard let data = try? JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]) else { return }
        do { try SafeMetadata.write(data, to: directory.appendingPathComponent("adoption-" + session.envelope.runID + ".result.json").path) }
        catch { FileHandle.standardOutput.write(Data("{\"outcome\":\"receiptUnknown\",\"mode\":\"qualification\"}\n".utf8)); return }
        FileHandle.standardOutput.write(data); FileHandle.standardOutput.write(Data([10]))
    }
    func windowWillClose(_ notification: Notification) { session?.cancel(); emit(); NSApp.terminate(nil) }
    func applicationWillTerminate(_ notification: Notification) { timer?.invalidate(); session?.cancel(); emit() }
}
