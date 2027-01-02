#if os(iOS) && !targetEnvironment(macCatalyst)
import ExpoModulesCore
import UIKit
import UniformTypeIdentifiers

/// The room round a message box's words (ov-2385), on an iPhone and an iPad. It lies under the text view, as large as the
/// part of the field the words are in, and draws nothing.
///
/// - A touch there is the text view's. That is one line tall in a taller field, so a long press a few points off the words
///   brought no menu. UIKit's own gestures then do with it as with any on the words.
/// - With `takes`, the text view accepts pictures as well as words, by its own paste configuration. So the system offers Paste for
///   a copied picture, in its menu and wherever a keyboard has it, and asks here what each becomes: a picture is
///   copied and said by `onFiles`, and nothing is put into the words.
public class WordsRoom: ExpoView, UITextPasteDelegate {
  let onFiles = EventDispatcher()
  var takes = false { didSet { settle() } }

  private weak var words: UITextView?
  /// What the text view accepted before: React Native may give it to another field later.
  private var own: UIPasteConfiguration?
  private var taking: TakenFiles?

  public override func layoutSubviews() {
    super.layoutSubviews()
    settle()
  }

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    settle()
  }

  public override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    settle()
    guard let hit = super.hitTest(point, with: event) else { return nil }
    return words?.isUserInteractionEnabled == true ? words : hit
  }

  /// Finds the text view, which can be made after this, and has it accept what it is to.
  private func settle() {
    let now = window == nil || !takes ? nil : superview.flatMap(Self.text)
    if let was = words, was !== now, was.pasteDelegate === self {
      was.pasteDelegate = nil
      was.pasteConfiguration = own
    }
    words = window == nil ? nil : superview.flatMap(Self.text)
    guard let now, now.pasteDelegate !== self else { return }
    own = now.pasteConfiguration
    now.pasteConfiguration = UIPasteConfiguration(acceptableTypeIdentifiers: [UTType.text, .url, .image].map(\.identifier))
    now.pasteDelegate = self
  }

  private static func text(in view: UIView) -> UITextView? {
    view as? UITextView ?? view.subviews.lazy.compactMap(text).first
  }

  /// Each thing pasted, in turn. Text copied from a page with pictures in it has words, and is pasted as them.
  public func textPasteConfigurationSupporting(_ textPasteConfigurationSupporting: UITextPasteConfigurationSupporting, transform item: UITextPasteItem) {
    guard Self.isPicture(item.itemProvider) else { return item.setDefaultResult() }
    item.setNoResult()
    let taking = self.taking ?? TakenFiles()
    if self.taking == nil {
      self.taking = taking
      // All of one paste are asked about at once, and are said together.
      DispatchQueue.main.async { [weak self] in
        self?.taking = nil
        taking.tell { self?.onFiles($0) }
      }
    }
    taking.add(item.itemProvider, picture: true)
  }

  private static func isPicture(_ provider: NSItemProvider) -> Bool {
    let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
    // An SVG is text too.
    return types.contains { $0.conforms(to: .image) } && !types.contains { $0.conforms(to: .text) && !$0.conforms(to: .image) }
  }
}
#endif
