// ov-1584: DaemonClient.runProbe's shape with timestamps, and blockers that
// hold the thread pool the deadline kill and the caller's resume need.
//   swiftc -parse-as-library -Onone starved-probe.swift -o probe
//   ./probe pool 0      # deadline kill at 2 s, child alive
//   ./probe pool 40     # kill never fires; returns when the fake exits at 20 s

import Foundation
import Darwin

nonisolated(unsafe) let t0 = Date()
func stamp(_ s: String) { FileHandle.standardError.write("\(String(format: "%7.2f", Date().timeIntervalSince(t0))) \(s)\n".data(using: .utf8)!) }

func drain(_ fd: Int32) -> Data {
    _ = fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK)
    var data = Data(); var buffer = [UInt8](repeating: 0, count: 16_384)
    while true { let n = read(fd, &buffer, buffer.count); guard n > 0 else { break }; data.append(buffer, count: n) }
    return data
}

// Same shape as DaemonClient.runProbe, with stamps.
func runProbe(script: String, deadline: TimeInterval) async -> Bool {
    await Task.detached {
        stamp("probe task started")
        let ssh = Process()
        ssh.executableURL = URL(fileURLWithPath: "/bin/sh"); ssh.arguments = [script]
        let err = Pipe(); ssh.standardError = err
        ssh.standardOutput = FileHandle.nullDevice; ssh.standardInput = FileHandle.nullDevice
        try! ssh.run()
        stamp("fake started")
        let pid = ssh.processIdentifier
        let kill = DispatchWorkItem { stamp("deadline kill fires"); Darwin.kill(pid, SIGKILL) }
        DispatchQueue.global().asyncAfter(deadline: .now() + deadline, execute: kill)
        ssh.waitUntilExit()
        stamp("waitUntilExit returned")
        kill.cancel()
        _ = drain(err.fileHandleForReading.fileDescriptor)
        return ssh.terminationReason == .uncaughtSignal
    }.value
}

@main struct Main { static func main() async {
    let args = CommandLine.arguments
    let mode = args[1]; let n = Int(args[2])!
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("probe-\(getpid())")
    try! FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let script = dir.appendingPathComponent("ssh.sh").path
    try! "sleep 20 >&2 &\necho $! > '\(dir.path)/child.pid'\nexec sleep 20\n".write(toFile: script, atomically: true, encoding: .utf8)
    DispatchQueue.global(qos: .userInteractive).asyncAfter(deadline: .now() + 1) {
        stamp("starting \(n) \(mode) blockers")
        for _ in 0..<n {
            if mode == "pool" { Task.detached(priority: .high) { usleep(15_000_000) } }
            else { DispatchQueue.global().async { usleep(15_000_000) } }
        }
    }
    stamp("calling runProbe")
    let killed = await runProbe(script: script, deadline: 2)
    stamp("test resumed, killed=\(killed)")
    let pid = Int32((try! String(contentsOfFile: dir.path + "/child.pid")).trimmingCharacters(in: .whitespacesAndNewlines))!
    stamp("child alive: \(kill(pid, 0) == 0)"); kill(pid, SIGKILL)
} }
