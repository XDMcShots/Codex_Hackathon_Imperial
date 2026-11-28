import AppKit
import Foundation

@MainActor final class HttpDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    var window: NSWindow!
    let send = NSButton(title: "Send public fixture request", target: nil, action: nil)
    let status = NSTextField(wrappingLabelWithString: "")
    var admission: HttpAdmission?, session: HttpSession?, timer: Timer?
    var emitted = false
    var dataQueryAttempted = false
    func applicationDidFinishLaunching(_ notification: Notification) {
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 750, height: 380), styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.title = "EMORAPY — Synthetic HTTPS qualification"; window.delegate = self; window.isReleasedWhenClosed = false
        let title = NSTextField(labelWithString: "Native reader, synthetic auth and local HTTPS")
        title.font = .boldSystemFont(ofSize: 20); title.frame = NSRect(x: 24, y: 325, width: 702, height: 30)
        let target = NSTextField(wrappingLabelWithString: "Authorization unavailable.")
        target.frame = NSRect(x: 24, y: 145, width: 702, height: 170)
        send.frame = NSRect(x: 360, y: 90, width: 366, height: 32); send.target = self; send.action = #selector(submit); send.isEnabled = false
        let cancel = NSButton(title: "Cancel", target: self, action: #selector(cancelInput)); cancel.frame = NSRect(x: 24, y: 90, width: 140, height: 32)
        status.frame = NSRect(x: 24, y: 20, width: 702, height: 55)
        for view in [title, target, send, cancel, status] { window.contentView?.addSubview(view) }
        do {
            guard CommandLine.arguments.count == 3, CommandLine.arguments[1] == "--http-authorization" else { throw CaptureError.invalidEnvelope }
            let opened = try HttpAdmission.open(path: CommandLine.arguments[2], actualHash: NativeIdentity.currentHash(),
                now: Int64(Date().timeIntervalSince1970), scope: HttpRunScope.current())
            admission = opened; session = HttpSession(envelope: opened.envelope)
            let expiry = ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: TimeInterval(opened.envelope.expiresAt)))
            target.stringValue = "Qualification only — no real token, key or Railway request.\nEndpoint: " + opened.envelope.endpoint +
                "\nItem: synthetic-" + opened.envelope.slotID + "\nAuth: synthetic-auth.json, public fixture only.\nContract: one OPENAI_API_KEY upsert, skip-deploys; expires " + expiry + "."
            status.stringValue = "Ready. One narrow read and local curl child; no retry or raw output."
            send.isEnabled = true
            timer = Timer.scheduledTimer(timeInterval: 0.25, target: self, selector: #selector(tick), userInfo: nil, repeats: true)
        } catch { status.stringValue = "Blocked: invalid, changed, expired, unsafe or used operation. No item data read. Close this window." }
        window.center(); window.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true)
    }
    @objc func tick() { session?.expire(now: Int64(Date().timeIntervalSince1970)); render() }
    @objc func submit() {
        guard let session, let admission, session.state == .ready, NSApp.isActive, window.isKeyWindow else { return }
        guard (try? NativeIdentity.currentHash()) == admission.envelope.codeHash,
              admission.revalidate(now: Int64(Date().timeIntervalSince1970)) else { session.protectionFailed(); render(); return }
        send.isEnabled = false; timer?.invalidate()
        session.run(receiptData: admission.receiptData, authData: admission.authData,
            now: { Int64(Date().timeIntervalSince1970) }, read: { receipt in
                KeychainStore.readCreated(receipt, authorizationActive: { admission.revalidate(now: Int64(Date().timeIntervalSince1970)) },
                    creationWindow: admission.creationWindow, onDataQuery: { self.dataQueryAttempted = true })
            }, consume: { value, auth in HttpTransport.forward(value, auth: auth, admission: admission) })
        render()
    }
    @objc func cancelInput() { session?.cancel(); render() }
    func render() {
        guard let session, session.state != .ready else { return }
        timer?.invalidate(); send.isEnabled = false
        status.stringValue = session.state == .fixtureAccepted ? "Local HTTPS fixture accepted. No Railway adoption occurred. Close this window." : "Stopped: " + session.state.rawValue + ". No retry; close this window."
        emit()
    }
    func emit() {
        guard !emitted, let session, let admission else { return }; emitted = true
        let object: [String: Any] = ["mode": "qualification", "operation": "loopback-http", "outcome": session.state.rawValue,
            "readerAttempted": session.readerAttempted, "consumerAttempted": session.consumerAttempted,
            "dataQueryAttempted": dataQueryAttempted,
            "childLaunched": session.childLaunched, "railwayRequest": false]
        guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else { return }
        do { try SafeMetadata.write(data, to: admission.directory.appendingPathComponent("http-" + admission.envelope.runID + ".result.json").path) }
        catch {
            status.stringValue = "Result receipt unavailable. Stop; no retry."
            FileHandle.standardOutput.write(Data("{\"mode\":\"qualification\",\"outcome\":\"receiptUnknown\",\"railwayRequest\":false}\n".utf8)); return
        }
        FileHandle.standardOutput.write(data); FileHandle.standardOutput.write(Data([10]))
    }
    func windowWillClose(_ notification: Notification) { session?.cancel(); emit(); NSApp.terminate(nil) }
    func applicationWillTerminate(_ notification: Notification) { timer?.invalidate(); session?.cancel(); emit() }
}
