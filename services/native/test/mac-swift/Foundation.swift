// What the Mac's own Swift uses of Foundation (test/mac-swift.test.mjs).
@_exported import ObjectiveC

public struct Data { public init<S: Sequence>(_ bytes: S) where S.Element == UInt8 {} }
public struct URL { public func appendingPathComponent(_ name: String) -> URL { self } }
open class JSONDecoder {
  public init() {}
  open func decode<T: Decodable>(_ type: T.Type, from data: Data) throws -> T { fatalError() }
}
open class Bundle: NSObject {
  public static var main: Bundle { fatalError() }
  public required init() {}
  public init?(url: URL) { nil }
  open func object(forInfoDictionaryKey key: String) -> Any? { nil }
  open var builtInPlugInsURL: URL? { nil }
  open func load() -> Bool { false }
  open var principalClass: AnyClass? { nil }
}
public func NSSelectorFromString(_ name: String) -> Selector { Selector(name) }
