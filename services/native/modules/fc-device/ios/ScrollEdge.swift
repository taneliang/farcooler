import ExpoModulesCore
#if os(iOS)
import UIKit

/// A bar of the app's own that floats over the conversation (ov-2255, src/screens/behind.tsx): the chat's head, and the
/// message box with what is said over it. From iOS 26 the system draws its scroll edge effect under what is in it, as under
/// its own bars.
///
/// An inverted list is a scroll view drawn upside down, so the edge of the scroll view that is at the top of the screen is
/// its bottom one. Which way up it is is asked of the view, not assumed.
public class ScrollEdge: ExpoView {
  /// The end of the screen this is at: `top` or `bottom`.
  var end = "top" { didSet { attach() } }
  /// Counts the conversations made, as this bar may be there before its one is.
  var thread = 0 { didSet { attach() } }
  private var held: UIInteraction?

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    attach()
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    attach()
  }

  private func attach() {
    guard #available(iOS 26.0, *), window != nil, let scroll = conversation() else { return }
    let flipped = scroll.convert(CGPoint(x: 0, y: 1), to: nil).y < scroll.convert(CGPoint.zero, to: nil).y
    let edge: UIRectEdge = (end == "top") != flipped ? .top : .bottom
    let interaction = held as? UIScrollEdgeElementContainerInteraction ?? UIScrollEdgeElementContainerInteraction()
    if interaction.scrollView !== scroll || interaction.edge != edge {
      interaction.scrollView = scroll
      interaction.edge = edge
      scroll.topEdgeEffect.style = .soft
      scroll.bottomEdgeEffect.style = .soft
    }
    if held == nil {
      held = interaction
      addInteraction(interaction)
    }
  }

  /// The conversation in the chat this bar is of, and no list of the work behind it.
  private func conversation() -> UIScrollView? {
    var box: UIView? = superview
    while let at = box, !(at is UIWindow) {
      if let found = KeyboardFollow.conversation(in: at) { return found }
      if at is ChatSlide { return nil }
      box = at.superview
    }
    return nil
  }
}
#endif
