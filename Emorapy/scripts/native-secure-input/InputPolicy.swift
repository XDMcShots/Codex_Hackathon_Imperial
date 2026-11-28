import AppKit

@objc(EMORAPYDirectEntryApplication) final class DirectEntryApplication: NSApplication {
    static let blockedActions = ["paste:", "pasteAsPlainText:", "pasteAsRichText:", "pasteAndMatchStyle:", "pasteAsQuotation:", "pasteFont:", "pasteRuler:", "readSelectionFromPasteboard:", "copy:", "copyFont:", "copyRuler:", "cut:", "complete:", "showGuessPanel:", "performFindPanelAction:"]
    override func sendAction(_ action: Selector, to target: Any?, from sender: Any?) -> Bool {
        if Self.blockedActions.contains(NSStringFromSelector(action)) { return false }
        return super.sendAction(action, to: target, from: sender)
    }
}

final class DirectEntryField: NSSecureTextField {
    func restrictInputSources() {
        (cell as? NSTextFieldCell)?.allowedInputSourceLocales = [NSAllRomanInputSourcesLocaleIdentifier]
    }
    override func menu(for event: NSEvent) -> NSMenu? { nil }
    override func validRequestor(forSendType sendType: NSPasteboard.PasteboardType?, returnType: NSPasteboard.PasteboardType?) -> Any? { nil }
    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation { [] }
    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool { false }
}

final class DirectEntryWindow: NSWindow {
    weak var submitButton: NSButton?
    var submitHandler: (() -> Void)?
    override func sendEvent(_ event: NSEvent) {
        if event.type == .rightMouseDown || (event.type == .leftMouseDown && event.modifierFlags.contains(.control)) { return }
        if event.type == .keyDown, event.modifierFlags.contains(.command),
           let chars = event.charactersIgnoringModifiers?.lowercased(), ["c", "x", "v", "z"].contains(chars) { return }
        if event.type == .keyDown, [36, 76].contains(Int(event.keyCode)), submitButton?.isEnabled == true {
            submitHandler?(); return
        }
        if event.type == .leftMouseDown, let button = submitButton, button.isEnabled, button.frame.contains(event.locationInWindow) {
            submitHandler?(); return
        }
        super.sendEvent(event)
    }
}
