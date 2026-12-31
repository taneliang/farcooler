import ExpoModulesCore
#if os(iOS)
import UIKit

/// The chat over the work, moved by UIKit (ov-2271, src/wiring/slide.tsx): after a finger, on the main thread, and by itself
/// with a spring that iOS's render server draws. JavaScript has no part in either, so what it does meanwhile holds up no
/// frame, and nor does the main thread once the spring has begun.
///
/// Down, the chat is hidden and not taken out of the layout: it opens as it is, with nothing to lay out first. A hidden
/// view isn't drawn or read aloud.
public class ChatSlide: ExpoView {
  /// `what` is `touched`, a finger is on what moves it; `moves`, it is being dragged; `let`, it was let go and goes `up` or
  /// down; and `rests`, it is there, with the frames where they are counted.
  let onSlide = EventDispatcher()
  /// The one in the window, for the grips: iOS keeps the strip in the tab bar's own tree.
  static weak var shown: ChatSlide?

  /// Where JavaScript says it is. What it says of anything else moves nothing: it may not have heard yet that the chat was let go.
  var up = true { didSet { if up != oldValue { heard = true } } }
  private var heard = false
  /// Reduce Motion: it is where it goes at once. It still follows a finger.
  var still = false
  /// A test build's: the frames of each move are counted.
  var counts = false

  private static let spring = "slide"
  /// By then it is within a point of its end, on any display.
  private static let seconds = 0.5
  /// Where it is, or is going; nil before JavaScript has said.
  private var goes: Bool?
  private var dragged = false
  private var moving = false
  /// Which spring this is: one that a finger or another took over says nothing as it ends.
  private var turn = 0
  private var away = false { didSet { super.isHidden = away || told } }
  /// What React Native says of it, which it says again as it lays it out.
  private var told = false
  public override var isHidden: Bool {
    get { super.isHidden }
    set { told = newValue; super.isHidden = away || newValue }
  }

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil { Self.shown = self }
  }

  /// JavaScript has said all it has to.
  func settle() {
    guard !dragged else { return }
    if goes == nil {
      goes = up
      away = !up
      transform = place(up)
    } else if heard, goes != up {
      go(up, since: CACurrentMediaTime())
    }
    heard = false
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    guard let goes, !dragged, !moving else { return }
    transform = place(goes)
  }

  // MARK: A finger

  func touched() { onSlide(["what": "touched"]) }

  private var from: CGFloat = 0
  func began() {
    from = now()
    stop()
    dragged = true
    away = false
    transform = CGAffineTransform(translationX: 0, y: from)
    if counts { Frames.shared.start() }
    onSlide(["what": "moves"])
  }

  func moved(by: CGFloat) {
    guard dragged else { return }
    transform = CGAffineTransform(translationX: 0, y: min(max(0, from + by), bounds.height))
  }

  /// `on`, it goes on to where `way` says, or it goes back. `speed` is the finger's, in points a second.
  func ended(_ way: Bool, on: Bool, speed: CGFloat) {
    guard dragged else { return }
    dragged = false
    let to = on ? way : up
    onSlide(["what": "let", "up": to])
    go(to, since: nil, speed: speed)
  }

  // MARK: By itself

  private func go(_ to: Bool, since: CFTimeInterval?, speed: CGFloat = 0) {
    let start = now(), end = place(to)
    stop()
    goes = to
    away = false
    transform = end
    guard !still, abs(end.ty - start) > 0.5 else { return rest() }
    moving = true
    if counts, let since { Frames.shared.start(since: since) }
    let spring = CASpringAnimation(keyPath: "transform.translation.y")
    (spring.mass, spring.stiffness, spring.damping) = (1, 380, 40)
    (spring.fromValue, spring.toValue) = (start, end.ty)
    // As fast as the finger left it. Any faster than this it would pass its end, and over the top show the work under it.
    spring.initialVelocity = min(24, max(0, speed / (end.ty - start)))
    spring.duration = Self.seconds
    // All that the display has: for an animation that doesn't ask, iOS chooses the rate.
    let most = Float((window?.windowScene?.screen ?? UIScreen.main).maximumFramesPerSecond)
    spring.preferredFrameRateRange = CAFrameRateRange(minimum: min(80, most), maximum: most, preferred: most)
    let mine = turn
    CATransaction.begin()
    CATransaction.setCompletionBlock { [weak self] in
      guard let self, self.turn == mine else { return }
      self.moving = false
      self.rest()
    }
    layer.add(spring, forKey: Self.spring)
    CATransaction.commit()
  }

  private func rest() {
    guard let goes else { return }
    away = !goes
    transform = place(goes) // the window may have turned meanwhile
    var said: [String: Any] = ["what": "rests", "up": goes]
    if counts { said.merge(Frames.shared.stop()) { was, _ in was } }
    onSlide(said)
  }

  private func stop() {
    turn += 1
    moving = false
    layer.removeAnimation(forKey: Self.spring)
  }

  /// How far down it shows.
  private func now() -> CGFloat {
    moving ? layer.presentation()?.affineTransform().ty ?? transform.ty : transform.ty
  }

  private func place(_ up: Bool) -> CGAffineTransform { up ? .identity : CGAffineTransform(translationX: 0, y: bounds.height) }
}

/// What a finger takes the chat by (ov-2271): the strip, which takes it up, and the chat's own head, down.
public class ChatGrip: ExpoView, UIGestureRecognizerDelegate {
  /// It takes the chat up, or down.
  var up = false
  var on = false { didSet { pan.isEnabled = on } }
  private lazy var pan = UIPanGestureRecognizer(target: self, action: #selector(panned(_:)))

  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    pan.delegate = self
    pan.maximumNumberOfTouches = 1
    pan.isEnabled = false
    addGestureRecognizer(pan)
  }

  public func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    ChatSlide.shown?.touched()
    return true
  }

  /// Up or down, as this goes, and not to a side.
  public override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    guard gestureRecognizer === pan else { return super.gestureRecognizerShouldBegin(gestureRecognizer) }
    let by = pan.translation(in: window)
    return (up ? -by.y : by.y) > 0 && abs(by.y) > 2 * abs(by.x)
  }

  @objc private func panned(_ pan: UIPanGestureRecognizer) {
    guard let slide = ChatSlide.shown, let window else { return }
    let by = pan.translation(in: window).y, speed = pan.velocity(in: window).y
    switch pan.state {
    case .began:
      letGoOfTouches()
      // From where the finger is now, and not from where it went down: the chat doesn't jump.
      pan.setTranslation(.zero, in: window)
      slide.began()
    case .changed: slide.moved(by: by)
    case .ended:
      let way: CGFloat = up ? -1 : 1
      slide.ended(up, on: Self.goesOn(by * way / max(1, slide.bounds.height), speed * way), speed: speed)
    default: slide.ended(up, on: false, speed: 0)
    }
  }

  /// slide.tsx's `goesOn`, with points a second for its points a millisecond.
  private static func goesOn(_ far: CGFloat, _ fast: CGFloat) -> Bool { fast > 500 || (far > 0.25 && fast > -500) }

  /// The press that the finger began is over: React Native's own recognizer would go on with it. Turned off and on it lets
  /// go, as react-native-screens has it do for a swipe back.
  private func letGoOfTouches() {
    var at: UIView? = self
    while let view = at {
      for each in view.gestureRecognizers ?? [] where NSStringFromClass(type(of: each)).contains("SurfaceTouchHandler") && each.isEnabled {
        each.isEnabled = false
        each.isEnabled = true
      }
      at = view.superview
    }
  }
}
#endif
