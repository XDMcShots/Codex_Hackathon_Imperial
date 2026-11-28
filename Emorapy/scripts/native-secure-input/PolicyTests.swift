import AppKit
import Foundation

@MainActor final class PasteReceiver: NSObject {
 var calls=0
 @objc func paste(_ sender:Any?) {calls+=1}
 @objc func pasteAsPlainText(_ sender:Any?) {calls+=1}
 @objc func pasteAsRichText(_ sender:Any?) {calls+=1}
 @objc func pasteAndMatchStyle(_ sender:Any?) {calls+=1}
 @objc func pasteAsQuotation(_ sender:Any?) {calls+=1}
 @objc func pasteFont(_ sender:Any?) {calls+=1}
 @objc func pasteRuler(_ sender:Any?) {calls+=1}
 @objc func readSelectionFromPasteboard(_ sender:Any?) {calls+=1}
 @objc func copy(_ sender:Any?) {calls+=1}
 @objc func copyFont(_ sender:Any?) {calls+=1}
 @objc func copyRuler(_ sender:Any?) {calls+=1}
 @objc func cut(_ sender:Any?) {calls+=1}
 @objc func complete(_ sender:Any?) {calls+=1}
 @objc func showGuessPanel(_ sender:Any?) {calls+=1}
 @objc func performFindPanelAction(_ sender:Any?) {calls+=1}
 @objc func ping(_ sender:Any?) {calls+=1}
}
@main struct PolicyTests {
 @MainActor static func main() throws {
  let app=DirectEntryApplication.shared
  guard app is DirectEntryApplication else {throw NSError(domain:"wrong native application class",code:1)}
  let field=DirectEntryField(frame:.zero);field.restrictInputSources()
  guard (field.cell as? NSTextFieldCell)?.allowedInputSourceLocales == [NSAllRomanInputSourcesLocaleIdentifier] else {throw NSError(domain:"Roman field policy missing",code:1)}
  let receiver=PasteReceiver()
  // Independent contract list: each receiver method exists and would run if routed.
  let required=["paste:", "pasteAsPlainText:", "pasteAsRichText:", "pasteAndMatchStyle:", "pasteAsQuotation:", "pasteFont:", "pasteRuler:", "readSelectionFromPasteboard:", "copy:", "copyFont:", "copyRuler:", "cut:", "complete:", "showGuessPanel:", "performFindPanelAction:"]
  for name in required {
   if app.sendAction(NSSelectorFromString(name),to:receiver,from:nil) {throw NSError(domain:"unblocked responder action",code:1)}
  }
  guard receiver.calls==0 else {throw NSError(domain:"clipboard responder invoked",code:1)}
  guard app.sendAction(NSSelectorFromString("ping:"),to:receiver,from:nil),receiver.calls==1 else {throw NSError(domain:"positive responder control failed",code:1)}
  print("PASS: native identity/Roman field policy,15 independent responder rejections and1 positive control; no windows/clipboard/Keychain")
 }
}
