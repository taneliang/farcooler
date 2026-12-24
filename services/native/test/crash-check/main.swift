// A MetricKit diagnostic's JSON in, the signature the app keeps of it out, or
// null, for crash-swift.test.mjs. Compiled with modules/fc-device/ios/CrashSignature.swift.
import Foundation

let read = CrashSignature.read(diagnostic: FileHandle.standardInput.readDataToEndOfFile(), ownBinary: "FarCooler")
let out = JSONEncoder()
FileHandle.standardOutput.write(try read.map { try out.encode($0) } ?? Data("null".utf8))
