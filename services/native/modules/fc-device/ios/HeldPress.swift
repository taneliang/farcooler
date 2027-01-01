import Foundation
#if canImport(UIKit)
import UIKit
#endif

/// Takes back the press that a view's menu came up on (ov-2285), so that only the menu has it.
///
/// A control-click is a press of the button as well. React Native's touch handler, on a view far above, went on holding it
/// while the menu was up, and the row opened as the menu closed: in run 53076514347 the row is drawn pressed under its
/// menu, and then a ticket lies over the list with no key pressed. On main it opened beside the list, where nothing looked.
///
/// A recognizer that is turned off and on again gives up what it holds, and React Native then tells the row that its press was
/// cancelled. Every such handler above is asked, as the library may give a column of a split view one of its own.
@MainActor func takeBackPress(from view: UIView) {
  var above: UIView? = view
  while let at = above {
    for recognizer in at.gestureRecognizers ?? [] where String(describing: type(of: recognizer)) == "RCTSurfaceTouchHandler" {
      recognizer.isEnabled = false
      recognizer.isEnabled = true
    }
    above = at.superview
  }
}
