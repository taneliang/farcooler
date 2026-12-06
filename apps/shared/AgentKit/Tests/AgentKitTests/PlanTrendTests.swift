import Foundation
import Testing

@testable import AgentKit

/// A theme's seven days as bars, each against the busiest day.
struct PlanTrendTests {
    @Test func theBusiestDayIsFullHeightAndTheRestAreItsShare() {
        let trend = PlanTrend(days: [0, 50, 100, 25])
        #expect(trend.peak == 100)
        #expect(trend.total == 175)
        #expect(trend.heights() == [0, 0.5, 1, 0.25])
    }

    @Test func aDayWithAnythingInItKeepsASliver() {
        let heights = PlanTrend(days: [1, 1000]).heights(sliver: 0.08)
        #expect(heights[0] == 0.08)
        #expect(heights[1] == 1)
    }

    @Test func aWeekOfNothingHasNoPeakAndDrawsNoBars() {
        let trend = PlanTrend(days: [0, 0, 0])
        #expect(trend.peak == 0)
        #expect(trend.total == 0)
        #expect(trend.heights() == [0, 0, 0])
        #expect(PlanTrend(days: []).peak == 0)
    }
}
