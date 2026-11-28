import Foundation
import Testing

@testable import AgentKit

/// `PlanViewPresenter.call`, how every `farcooler_client_*` answer is read: the
/// bridge says how long its answer is, and writes it only into a buffer that
/// holds it.
struct BridgeCallTests {
    /// Longer than the first buffer.
    private static let long = 200_000

    @Test("an answer longer than the first buffer is asked for again, and read whole")
    func aLongAnswerIsReadWhole() {
        let bridge: PlanViewPresenter.Bridge = { _, buffer, capacity in
            let needed = 200_000
            if let buffer, needed <= capacity {
                for i in 0..<needed { buffer[i] = UInt8(ascii: "a") }
                buffer[needed - 1] = UInt8(ascii: "z")
            }
            return needed
        }
        let answer = PlanViewPresenter.call(bridge, "{}")
        #expect(answer?.utf8.count == Self.long)
        #expect(answer?.hasSuffix("az") == true)
    }

    @Test("no answer, or one that outgrows each buffer offered, is nil and never a cut one")
    func noAnswerIsNil() {
        let silent: PlanViewPresenter.Bridge = { _, _, _ in 0 }
        #expect(PlanViewPresenter.call(silent, "{}") == nil)
        let growing: PlanViewPresenter.Bridge = { _, _, capacity in capacity + 1 }
        #expect(PlanViewPresenter.call(growing, "{}") == nil)
    }
}
