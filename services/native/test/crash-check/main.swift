// A MetricKit diagnostic's JSON in, and its exception's name as the argument if it has one, the signature the app keeps of it out, or
// null, for crash-swift.test.mjs. Compiled with modules/fc-device/ios/CrashSignature.swift.
//
// With FC_THROWN, process 41 of build 1093 wrote down an exception of that name as it ended: thrown in this program, and with FC_UNDER
// that many frames of the system's over it. FC_PID is the process MetricKit says crashed.
import Foundation

let env = ProcessInfo.processInfo.environment
var thrown: [CrashSignature.Throw] = []
if let name = env["FC_THROWN"] {
  // Any address in a library will do.
  let system = UInt(bitPattern: dlsym(dlopen(nil, RTLD_NOW), "malloc"))
  let addresses = Array(repeating: system, count: env["FC_UNDER"].flatMap { Int($0) } ?? 0) + Thread.callStackReturnAddresses.map(\.uintValue)
  let one = CrashSignature.Throw(name: name, addresses: addresses, ownBinary: "check", pid: 41, appBuild: "1093")
  // As it is kept, in a file, between the two launches.
  thrown = try JSONDecoder().decode([CrashSignature.Throw].self, from: JSONEncoder().encode([one]))
}
let read = CrashSignature.read(diagnostic: FileHandle.standardInput.readDataToEndOfFile(), exceptionName: CommandLine.arguments.dropFirst().first, ownBinary: "FarCooler",
                               pid: env["FC_PID"].flatMap { Int32($0) }, thrown: thrown)
let out = JSONEncoder()
FileHandle.standardOutput.write(try read.map { try out.encode($0) } ?? Data("null".utf8))
