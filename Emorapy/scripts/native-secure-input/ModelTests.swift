import Foundation
import Darwin

@main struct ModelTests {
 static func main() throws {
  let root=URL(fileURLWithPath:CommandLine.arguments[1]);try FileManager.default.createDirectory(at:root,withIntermediateDirectories:false)
  try FileManager.default.setAttributes([.posixPermissions:0o700],ofItemAtPath:root.path)
  let now:Int64=10000
  let id=UUID().uuidString.lowercased()
  let hash=String(repeating:"a",count:40)
  var cases=0
  func check(_ value:Bool,_ name:String)throws {if !value {throw NSError(domain:name,code:1)};cases+=1}
  func metadata(_ changes:[String:Any]=[:])throws->Data {
   var obj:[String:Any]=["version":1,"mode":"qualification","runID":id,"slotID":id,"service":"emorapy.active054.input.synthetic."+id,"account":"synthetic-"+id,"issuedAt":now,"expiresAt":now+300,"codeHash":hash]
   for(k,v) in changes{obj[k]=v};return try JSONSerialization.data(withJSONObject:obj)
  }
  func reject(_ changes:[String:Any])throws->Bool {do{_ = try Envelope.decode(try metadata(changes),now:now,actualHash:hash);return false}catch{return true}}
  let env=try Envelope.decode(try metadata(),now:now,actualHash:hash)
  try check(env.runID==id,"valid envelope")
  try check(try reject(["version":true]),"boolean version rejected")
  try check(try reject(["mode":"production"]),"production disabled")
  try check(try reject(["extra":"value"]),"unknown field")
  try check(try reject(["expiresAt":now]),"expired")
  try check(try reject(["issuedAt":now+30]),"future issue")
  try check(try reject(["expiresAt":now+601]),"overlong grant")
  try check(try reject(["service":"emorapy.active054.openai.production.r2"]),"production target")
  try check(try reject(["account":"other"]),"wrong account")
  try check(try reject(["runID":"not-a-uuid"]),"invalid run")
  try check(try reject(["codeHash":String(repeating:"b",count:40)]),"identity mismatch")
  let good="ACTIVE054_NON_SECRET_INPUT_"+id
  var calls=0
  let session=CaptureSession(envelope:env)
  session.submit(good,now:now){data in calls+=1;return .createdVerified}
  try check(session.state == .saved && calls==1,"save once")
  session.submit(good,now:now){_ in calls+=1;return .createdVerified}
  try check(calls==1,"double save")
  let expired=CaptureSession(envelope:env);expired.submit(good,now:now+301){_ in calls+=1;return .createdVerified}
  try check(expired.state == .expired && calls==1,"expires during entry")
  let bad=CaptureSession(envelope:env);bad.submit("sk-"+String(repeating:"x",count:80),now:now){_ in calls+=1;return .createdVerified}
  try check(bad.state == .invalidInput && calls==1,"real shape rejected")
  let empty=CaptureSession(envelope:env);empty.submit("",now:now){_ in calls+=1;return .createdVerified}
  try check(empty.state == .invalidInput && calls==1,"empty rejected")
  let cancelled=CaptureSession(envelope:env);cancelled.cancel();cancelled.submit(good,now:now){_ in calls+=1;return .createdVerified}
  try check(cancelled.state == .cancelled && calls==1,"cancel no write")
  for (outcome,state) in [(StoreOutcome.duplicate,Phase.duplicate),(.denied,.denied),(.unknown,.unknown),(.createdUnverified,.savedUnverified)] {
   let s=CaptureSession(envelope:env);var attempts=0;s.submit(good,now:now){_ in attempts+=1;return outcome};s.submit(good,now:now){_ in attempts+=1;return .createdVerified}
   try check(s.state==state && attempts==1,"terminal no retry")
  }
  let unprotected=CaptureSession(envelope:env);unprotected.protectionFailed();unprotected.submit(good,now:now){_ in calls+=1;return .createdVerified}
  try check(unprotected.state == .protectionUnavailable && calls==1,"unprotected input stops")
  let focus=CaptureSession(envelope:env);focus.focusLost(hadInput:false);try check(focus.state == .ready,"empty activation focus transition")
  focus.focusLost(hadInput:true);focus.submit(good,now:now){_ in calls+=1;return .createdVerified};try check(focus.state == .cancelled && calls==1,"entered input lost focus")
  let ticking=CaptureSession(envelope:env);ticking.tick(now:now+300)
  try check(ticking.state == .expired,"timer expires")
  let file=root.appendingPathComponent("authority.json");try metadata().write(to:file);try FileManager.default.setAttributes([.posixPermissions:0o600],ofItemAtPath:file.path)
  let data=try EnvelopeFile.load(file.path)
  try check(data==metadata(),"private file admitted")
  let alias=root.appendingPathComponent("alias.json");try FileManager.default.createSymbolicLink(at:alias,withDestinationURL:file)
  var deniedLink=false;do{_ = try EnvelopeFile.load(alias.path)}catch{deniedLink=true};try check(deniedLink,"symlink rejected")
  try FileManager.default.setAttributes([.posixPermissions:0o644],ofItemAtPath:file.path)
  var deniedMode=false;do{_ = try EnvelopeFile.load(file.path)}catch{deniedMode=true};try check(deniedMode,"readable file rejected")
  var won=0;let lock=NSLock()
  DispatchQueue.concurrentPerform(iterations:8){_ in do{try OnceClaim.create(directory:root,runID:id);lock.lock();won+=1;lock.unlock()}catch{}}
  try check(won==1,"atomic launch claim")
  var replay=false;do{try OnceClaim.create(directory:root,runID:id)}catch{replay=true};try check(replay,"relaunch refused")
  print("PASS: \(cases) native model/file/replay cases; no Keychain calls")
 }
}
