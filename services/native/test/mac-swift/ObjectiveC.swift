// What the Mac's own Swift uses of Objective-C (test/mac-swift.test.mjs).
public struct Selector: ExpressibleByStringLiteral {
  public init(_ name: String) {}
  public init(stringLiteral name: String) {}
}
open class NSObject {
  public required init() {}
  open func perform(_ selector: Selector) -> Unmanaged<AnyObject>? { nil }
}
