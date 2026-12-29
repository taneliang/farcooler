import ExpoModulesCore
#if os(iOS)
import UIKit

/// Says where the window's fold is (ov-2216): UIKit's own reserved region of the `division` kind, which iPhone Duo's
/// inner display has. It covers the window and draws nothing. The columns are laid out by it in JavaScript
/// (services/glacier-core's select/layout.ts, `columnsOf`), so no size of any phone is written down.
///
/// The region is asked for flat as well as folded, so nothing moves as the display is folded: `active` says which.
/// Its frame already has the margin the system wants kept clear.
public class FoldView: ExpoView {
  let onFold = EventDispatcher()
  private var told: [String: Double]?
  private var said = false

  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    if #available(iOS 27.1, *) {
      // UIKit asks for a layout again when a region it was asked for in one changes. The hinge says so as well.
      addInteraction(UIHingeInteraction { [weak self] _, _ in self?.setNeedsLayout() })
    }
  }

  /// Every touch is the app's under it.
  public override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? { nil }

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    setNeedsLayout()
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    guard window != nil, bounds.width > 0 else { return }
    var now: [String: Double]?
    if #available(iOS 27.1, *), let fold = reservedRegions(kind: .division, options: .includeInactive).first {
      let at = fold.frame
      now = ["x": Double(at.minX), "y": Double(at.minY), "width": Double(at.width), "height": Double(at.height), "active": fold.isActive ? 1 : 0]
    }
    guard !said || now != told else { return }
    said = true
    told = now
    onFold(now.map { ["fold": $0] } ?? [:])
  }
}
#endif
