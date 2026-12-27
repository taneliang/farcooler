import Foundation
import Network

/// Says when the phone has a network again after having none (ov-2116).
final class NetworkReturn {
  private let monitor = NWPathMonitor()
  /// Read and written on the monitor's queue alone.
  private var gone = false

  func start(_ back: @escaping () -> Void) {
    monitor.pathUpdateHandler = { [weak self] path in
      guard let self else { return }
      let has = path.status == .satisfied
      if has && self.gone { back() }
      self.gone = !has
    }
    monitor.start(queue: DispatchQueue(label: "dev.farcooler.network"))
  }

  func stop() { monitor.cancel() }
}
