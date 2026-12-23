// Runs one of FrameTests' tests on the stand-ins, by name.
import XCTest

@main struct Run {
  @MainActor static func main() throws {
    let tests = FrameTests(), name = CommandLine.arguments[1]
    switch name {
    case "testPictures": try tests.testPictures()
    case "testTurningKeepsThePlace": try tests.testTurningKeepsThePlace()
    case "testTurningKeepsWhatIsTyped": tests.testTurningKeepsWhatIsTyped()
    default: fatalError("no test \(name)")
    }
    print("Test Case '-[Frame.FrameTests \(name)]' passed")
  }
}
