// Runs one of FrameTests' tests on the stand-ins, by name.
import XCTest

@main struct Run {
  @MainActor static func main() throws {
    let tests = FrameTests(), name = CommandLine.arguments[1]
    afterFailure = { tests.keepFailure() }
    switch name {
    case "testPictures": try tests.testPictures()
    case "testTurningKeepsThePlace": try tests.testTurningKeepsThePlace()
    case "testTurningKeepsWhatIsTyped": tests.testTurningKeepsWhatIsTyped()
    case "testTabsKeepThePlace": try tests.testTabsKeepThePlace()
    case "testTabsKeepWhatIsTyped": try tests.testTabsKeepWhatIsTyped()
    case "testRowsStayFew": try tests.testRowsStayFew()
    case "testTheChatSlides": try tests.testTheChatSlides()
    case "testTheBoxGrows": try tests.testTheBoxGrows()
    case "testTheBoxPastes": try tests.testTheBoxPastes()
    case "testTheBoxRises": try tests.testTheBoxRises()
    case "testSplitView": try tests.testSplitView()
    default: fatalError("no test \(name)")
    }
    print("Test Case '-[Frame.FrameTests \(name)]' passed")
  }
}
