import ExpoModulesCore
#if os(iOS)
import UIKit

/// Keeps its foot on the keyboard (ov-2314): a conversation and its message box go up, down and after a finger with it, as
/// Messages' do, at the keyboard's own pace (KeyboardLine.swift). React Native lays out nothing for that, and the system draws
/// every frame of it, so nothing the app is busy with can hold the move up.
///
/// It is moved and not made shorter. What the page can't know by itself it is told (src/screens/follows.tsx): `covers`, how
/// much of this the keyboard takes, as a move begins; and once it `rests`, so that the page is laid out that much higher.
/// React Native finds what a finger is on by its own layout, and a press on Send would be let go of without that. The page
/// says how far it has done so in `lifted`, and this is then moved by that much less: what is on the screen stays.
public class KeyboardFollow: ExpoView {
  let onCover = EventDispatcher()
  /// How much higher the page has laid this out.
  var lifted: CGFloat = 0 { didSet { if lifted != oldValue { place() } } }

  private var line: KeyboardLine?
  private var covers: CGFloat = 0
  private var told: CGFloat = 0
  /// Which move this is: only the last one says that it rests.
  private var turn = 0

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    line?.removeFromSuperview()
    line = nil
    line = window.map { KeyboardLine(in: $0) { [weak self] in self?.follow() } }
    place()
  }

  public override var center: CGPoint { didSet { if center != oldValue { place() } } }
  public override var bounds: CGRect { didSet { if bounds != oldValue { place() } } }

  /// With the keyboard, in the animation it has, if any.
  private func follow() {
    guard look(), !ride() else { return }
    transform = CGAffineTransform(translationX: 0, y: lifted - covers)
  }

  /// After the page was laid out: at once, where it showed.
  private func place() {
    guard look(), !ride() else { return }
    let to = lifted - covers, by = to - transform.ty
    guard by != 0 else { return }
    UIView.performWithoutAnimation { transform = CGAffineTransform(translationX: 0, y: to) }
    shift(by)
  }

  /// Goes the keyboard's way from where that reaches this, and not a shorter one in as long (KeyboardCurve.swift, ov-2322).
  /// Asked again in the middle of a move, it goes on from there. False where the keyboard is in no animation, or in one that
  /// isn't known: then this is moved as UIKit does.
  ///
  /// The chat is asked again in every move, as its head is shorter with the keyboard up and the page under it is laid out for that
  /// (wiring/chat.tsx's `compact`, ov-2333). An animation that doesn't say when it begins does so once this turn of the main
  /// thread ends. The keyboard's had gone on for all that turn by then, and this was as far behind for the rest of the way.
  ///
  /// It begins at the instant that its way was worked out from, and not at one read after. The sums between the two take about a
  /// millisecond, in which the keyboard goes up to 2.2 points, and this was that far behind it (ov-2338).
  private func ride() -> Bool {
    layer.removeAnimation(forKey: Self.riding)
    let now = CACurrentMediaTime()
    guard let line, let moves = line.moves(at: now), let page = pageMoves(foot: Double(laidOutFoot + lifted), lifted: Double(lifted), top: Double(line.top), moves) else { return false }
    layer.removeAnimation(forKey: "transform")
    UIView.performWithoutAnimation { transform = CGAffineTransform(translationX: 0, y: lifted - covers) }
    let ride = CAKeyframeAnimation(keyPath: "transform.translation.y")
    ride.values = page.by
    ride.duration = page.seconds
    // The keyboard's own begins as this turn ends only if it was added in it, and then so does this.
    if moves.allSatisfy({ $0.elapsed > 0 }) { ride.beginTime = layer.convertTime(now, from: nil) }
    layer.add(ride, forKey: Self.riding)
    return true
  }
  private static let riding = "keyboard"

  /// How much the keyboard takes of this, as it was laid out with none. False out of a window.
  private func look() -> Bool {
    guard let line else { return false }
    covers = max(0, laidOutFoot + lifted - line.top)
    tell()
    return true
  }

  private func tell() {
    // Laid out in the middle of a move, this is in no animation of UIKit's, and the keyboard's still has some way to go.
    let seconds = max(UIView.inheritedAnimationDuration, line?.moves(at: CACurrentMediaTime())?.map(\.left).max() ?? 0)
    // A finger's every step is not worth a word: where it ends is.
    if seconds > 0, abs(covers - told) > 0.5 { say(rests: false) }
    turn += 1
    let mine = turn
    DispatchQueue.main.asyncAfter(deadline: .now() + seconds + 0.1) { [weak self] in
      guard let self, self.turn == mine, self.window != nil else { return }
      if abs(self.covers - self.told) > 0.5 || abs(self.covers - self.lifted) > 0.5 { self.say(rests: true) }
    }
  }

  private func say(rests: Bool) {
    told = covers
    onCover(["covers": Double(covers), "rests": rests])
  }

  /// A move that is under way goes on from where it was, when the page is laid out in the middle of one: an animation that
  /// says where it starts would otherwise start from `by` away.
  private func shift(_ by: CGFloat) {
    guard let move = layer.animation(forKey: "transform")?.copy() as? CABasicAnimation, !move.isAdditive else { return }
    func moved(_ value: Any?) -> Any? {
      (value as? NSValue).map { NSValue(caTransform3D: CATransform3DConcat($0.caTransform3DValue, CATransform3DMakeTranslation(0, by, 0))) }
    }
    move.fromValue = moved(move.fromValue)
    move.toValue = moved(move.toValue)
    layer.add(move, forKey: "transform")
  }

  static func conversation(in view: UIView) -> UIScrollView? {
    // The message box is a scroll view too, but not one of this kind.
    if let found = view as? UIScrollView, found.keyboardDismissMode == .interactive { return found }
    for child in view.subviews {
      if let found = conversation(in: child) { return found }
    }
    return nil
  }
}

/// Keeps a field that is in a page which scrolls over the keyboard (ov-2314, src/screens/reveal.tsx): a reply on Needs you.
/// As the keyboard comes, the page is scrolled by all that would be behind it, in the keyboard's own animation. React
/// Native's scroll view does the same for the text alone, which left the box's own edge for a second step at the end.
public class KeyboardReveal: ExpoView {
  /// What is kept clear under the field, and what of the page's own foot isn't seen through.
  var gap: CGFloat = 0
  var fade: CGFloat = 0
  private var line: KeyboardLine?

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    line?.removeFromSuperview()
    line = nil
    line = window.map { KeyboardLine(in: $0) { [weak self] in self?.reveal() } }
  }

  private func reveal() {
    guard let line, hasFirstResponder, let page = page() else { return }
    let behind = (laidOutFoot + gap - min(line.top, page.laidOutFoot - fade + gap)).rounded(.up)
    if behind > 0, line.top < line.bounds.maxY { page.contentOffset.y += behind }
  }

  private func page() -> UIScrollView? {
    var box = superview
    while let at = box {
      if let found = at as? UIScrollView { return found }
      box = at.superview
    }
    return nil
  }
}
#endif
