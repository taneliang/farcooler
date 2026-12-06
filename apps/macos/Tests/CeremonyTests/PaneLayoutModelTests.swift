import Foundation
import Testing

@testable import Far_Cooler

/// The layout model the Mac draws from (`Layout.swift`): where a divider sits
/// and how far it moves, which pane lies in a direction, which edge a drop
/// takes, and the one drag in progress. tmux reports panes as rectangles of
/// cells; everything here is arithmetic over those rectangles, so each case
/// is a plain grid and the answer is worked out by hand.
struct PaneLayoutModelTests {
    private static func pane(
        _ id: String, left: Int, top: Int, columns: Int, rows: Int, focused: Bool = false, zoomed: Bool = false
    ) -> PaneRect {
        PaneRect(
            id: id, short: id, title: nil, left: left, top: top, columns: columns, rows: rows,
            focused: focused, zoomed: zoomed)
    }

    private static func group(columns: Int, rows: Int, _ panes: [PaneRect], active: Bool = true) -> PaneGroup {
        PaneGroup(id: "@1", name: "w", active: active, columns: columns, rows: rows, layout: "l", panes: panes)
    }

    /// Two panes side by side, a cell between them for the divider.
    private static let sideBySide = group(
        columns: 81, rows: 24,
        [
            pane("a", left: 0, top: 0, columns: 40, rows: 24),
            pane("b", left: 41, top: 0, columns: 40, rows: 24),
        ])

    /// Two panes stacked.
    private static let stacked = group(
        columns: 80, rows: 49,
        [
            pane("a", left: 0, top: 0, columns: 80, rows: 24),
            pane("b", left: 0, top: 25, columns: 80, rows: 24),
        ])

    /// Four panes in a grid.
    private static let grid = group(
        columns: 81, rows: 49,
        [
            pane("tl", left: 0, top: 0, columns: 40, rows: 24),
            pane("tr", left: 41, top: 0, columns: 40, rows: 24),
            pane("bl", left: 0, top: 25, columns: 40, rows: 24),
            pane("br", left: 41, top: 25, columns: 40, rows: 24),
        ])

    // MARK: Dividers

    @Test func aDividerBetweenSideBySidePanesIsAStripOnTheLeftOnesRightEdge() throws {
        // 810 x 240 points over 81 x 24 cells: ten points a column.
        let dividers = Self.sideBySide.dividers(in: CGSize(width: 810, height: 240))
        #expect(dividers.count == 1, "the right-hand pane has nothing to its right")
        let divider = try #require(dividers.first)
        #expect(divider.terminal == "a" && divider.side == .right)
        #expect(divider.rect == CGRect(x: 400 - 7, y: 0, width: 14, height: 240))
    }

    @Test func aDividerBetweenStackedPanesIsAStripUnderTheUpperOnesBottomEdge() throws {
        // 800 x 490: ten points a column and ten a row.
        let dividers = Self.stacked.dividers(in: CGSize(width: 800, height: 490))
        let divider = try #require(dividers.first)
        #expect(dividers.count == 1)
        #expect(divider.terminal == "a" && divider.side == .bottom)
        #expect(divider.rect == CGRect(x: 0, y: 240 - 7, width: 800, height: 14))
    }

    @Test func theStripIsAsThickAsAsked() throws {
        let divider = try #require(Self.sideBySide.dividers(in: CGSize(width: 810, height: 240), thickness: 6).first)
        #expect(divider.rect == CGRect(x: 400 - 3, y: 0, width: 6, height: 240))
    }

    @Test func aZoomedLayoutHasNoDividers() {
        var panes = Self.sideBySide.panes
        panes[1].zoomed = true
        let zoomed = Self.group(columns: 81, rows: 24, panes)
        #expect(zoomed.dividers(in: CGSize(width: 810, height: 240)).isEmpty)
    }

    @Test func theLastPaneOfARowHasNoDividerOutward() {
        let row = Self.group(
            columns: 122, rows: 24,
            [
                Self.pane("a", left: 0, top: 0, columns: 40, rows: 24),
                Self.pane("b", left: 41, top: 0, columns: 40, rows: 24),
                Self.pane("c", left: 82, top: 0, columns: 40, rows: 24),
            ])
        #expect(Set(row.dividers(in: CGSize(width: 1220, height: 240)).map(\.id)) == ["a-right", "b-right"])
    }

    @Test func aGridHasOneDividerBesideAndBelowEachPaneThatHasANeighbour() {
        let dividers = Self.grid.dividers(in: CGSize(width: 810, height: 490))
        let ids = Set(dividers.map(\.id))
        #expect(ids == ["tl-right", "tl-bottom", "tr-bottom", "bl-right"])
        #expect(dividers.first { $0.id == "tl-right" }?.isVertical == true)
        #expect(dividers.first { $0.id == "tl-bottom" }?.isVertical == false)
    }

    @Test func aDividerSaysHowFarToMoveForItsTwoPanesToBeTheSameSize() throws {
        let uneven = Self.group(
            columns: 81, rows: 24,
            [
                Self.pane("a", left: 0, top: 0, columns: 30, rows: 24),
                Self.pane("b", left: 31, top: 0, columns: 50, rows: 24),
            ])
        let divider = try #require(uneven.dividers(in: CGSize(width: 810, height: 240)).first)
        #expect(divider.evenBy == 10, "(30 + 50) / 2 - 30")
    }

    @Test func aDividerBetweenEqualPanesMovesNothing() throws {
        let divider = try #require(Self.sideBySide.dividers(in: CGSize(width: 810, height: 240)).first)
        #expect(divider.evenBy == 0)
    }

    @Test func aBorderMovesTowardTheNeighbourItSharesTheMostEdgeWith() throws {
        // A tall pane on the left, three of different widths stacked on the
        // right. The long border of A is shared mostly with the bottom one.
        let layout = Self.group(
            columns: 91, rows: 24,
            [
                Self.pane("a", left: 0, top: 0, columns: 40, rows: 24),
                Self.pane("b", left: 41, top: 0, columns: 30, rows: 7),
                Self.pane("c", left: 41, top: 8, columns: 40, rows: 7),
                Self.pane("d", left: 41, top: 16, columns: 50, rows: 8),
            ])
        let divider = try #require(layout.dividers(in: CGSize(width: 910, height: 240)).first { $0.id == "a-right" })
        #expect(divider.evenBy == 5, "(40 + 50) / 2 - 40 against the bottom pane, not the top one")
    }

    // MARK: Neighbours

    @Test func theNeighbourInADirectionIsThePaneYouCanSeeThere() {
        let grid = Self.grid
        #expect(grid.neighbour(of: "tl", .right)?.id == "tr")
        #expect(grid.neighbour(of: "tl", .bottom)?.id == "bl")
        #expect(grid.neighbour(of: "br", .left)?.id == "bl")
        #expect(grid.neighbour(of: "br", .top)?.id == "tr")
    }

    @Test func thereIsNoNeighbourPastTheEdge() {
        #expect(Self.grid.neighbour(of: "tl", .left) == nil)
        #expect(Self.grid.neighbour(of: "tl", .top) == nil)
        #expect(Self.grid.neighbour(of: "br", .right) == nil)
        #expect(Self.grid.neighbour(of: "br", .bottom) == nil)
    }

    @Test func aTerminalNotInTheLayoutHasNoNeighbour() {
        #expect(Self.grid.neighbour(of: "gone", .right) == nil)
    }

    @Test func aTallPaneMovesTowardTheNeighbourItIsLevelWith() {
        // From the tall pane, both right-hand panes are as far along as each
        // other; the one level with the tall pane's middle wins.
        let layout = Self.group(
            columns: 81, rows: 49,
            [
                Self.pane("tall", left: 0, top: 0, columns: 40, rows: 49),
                Self.pane("upper", left: 41, top: 0, columns: 40, rows: 12),
                Self.pane("lower", left: 41, top: 13, columns: 40, rows: 36),
            ])
        #expect(layout.neighbour(of: "tall", .right)?.id == "lower", "lower is centered at 31, tall at 24.5")
    }

    @Test func theNearerPaneWinsOverOneFurtherAlong() {
        let row = Self.group(
            columns: 122, rows: 24,
            [
                Self.pane("a", left: 0, top: 0, columns: 40, rows: 24),
                Self.pane("b", left: 41, top: 0, columns: 40, rows: 24),
                Self.pane("c", left: 82, top: 0, columns: 40, rows: 24),
            ])
        #expect(row.neighbour(of: "a", .right)?.id == "b")
        #expect(row.neighbour(of: "c", .left)?.id == "b")
    }

    @Test func aPaneKnowsItsCenterInCells() {
        let pane = Self.pane("a", left: 10, top: 4, columns: 20, rows: 6)
        #expect(pane.midX == 20 && pane.midY == 7)
    }

    // MARK: Drops

    @Test func aDropNearAnEdgeTakesThatEdge() {
        let size = CGSize(width: 100, height: 100)
        #expect(TileDirection.drop(at: CGPoint(x: 5, y: 50), in: size) == .left)
        #expect(TileDirection.drop(at: CGPoint(x: 95, y: 50), in: size) == .right)
        #expect(TileDirection.drop(at: CGPoint(x: 50, y: 5), in: size) == .top)
        #expect(TileDirection.drop(at: CGPoint(x: 50, y: 95), in: size) == .bottom)
    }

    @Test func aDropAtTheCenterIsAlwaysRight() {
        let size = CGSize(width: 100, height: 100)
        #expect(TileDirection.drop(at: CGPoint(x: 50, y: 50), in: size) == .right)
        #expect(TileDirection.drop(at: CGPoint(x: 62, y: 38), in: size) == .right, "still inside the fifth each way")
    }

    @Test func aDropJustOutsideTheDeadZoneTakesTheNearestEdge() {
        let size = CGSize(width: 100, height: 100)
        // 30 across and level: the left edge is nearest, though the point is not close to it.
        #expect(TileDirection.drop(at: CGPoint(x: 29, y: 50), in: size) == .left)
        #expect(TileDirection.drop(at: CGPoint(x: 50, y: 71), in: size) == .bottom)
    }

    @Test func aDropInACornerTakesTheNearerOfItsTwoEdges() {
        let size = CGSize(width: 100, height: 100)
        #expect(TileDirection.drop(at: CGPoint(x: 10, y: 20), in: size) == .left)
        #expect(TileDirection.drop(at: CGPoint(x: 20, y: 10), in: size) == .top)
    }

    @Test func aDropInAPaneWithNoSizeIsRight() {
        #expect(TileDirection.drop(at: CGPoint(x: 5, y: 5), in: .zero) == .right)
        #expect(TileDirection.drop(at: CGPoint(x: 5, y: 5), in: CGSize(width: 50, height: 0)) == .right)
    }

    @Test func aDirectionIsSpelledAsTheCLISpellsIt() {
        #expect(TileDirection.allCases.map(\.rawValue) == ["left", "right", "top", "bottom"])
    }

    // MARK: Layouts as tmux sends them

    @Test func aLayoutDecodesFromTheRunnersJSON() throws {
        let json = """
            {"worktree":"w-1","groups":[
              {"id":"@3","name":"fish","active":false,"columns":81,"rows":24,"layout":"x",
               "panes":[{"id":"t1","short":"t1","left":0,"top":0,"columns":40,"rows":24,"focused":true,"zoomed":false},
                        {"id":"t2","short":"t2","title":"build","left":41,"top":0,"columns":40,"rows":24,"focused":false,"zoomed":false}]},
              {"id":"@4","name":"zsh","active":true,"columns":80,"rows":24,"layout":"y","panes":[]}]}
            """
        let list = try JSONDecoder().decode(PaneGroupList.self, from: Data(json.utf8))
        #expect(list.worktree == "w-1" && list.groups.count == 2)
        let first = list.groups[0]
        #expect(first.terminals == ["t1", "t2"])
        #expect(first.panes[0].title == nil, "the pushed form carries no title")
        #expect(first.panes[1].title == "build")
        #expect(list.active?.id == "@4", "the one the runner calls active, not the first")
    }

    @Test func aGroupFindsItsFocusedAndZoomedPanes() {
        var panes = Self.sideBySide.panes
        panes[1].focused = true
        let focused = Self.group(columns: 81, rows: 24, panes)
        #expect(focused.focused == "b" && focused.zoomed == nil)
        panes[0].zoomed = true
        let zoomed = Self.group(columns: 81, rows: 24, panes)
        #expect(zoomed.zoomed == "a")
        #expect(zoomed.pane("b")?.left == 41 && zoomed.pane("gone") == nil)
    }

    @Test func theListsActiveLayoutFallsBackToTheFirst() {
        let none = PaneGroupList(
            worktree: "w",
            groups: [Self.group(columns: 80, rows: 24, [], active: false)])
        #expect(none.active?.id == "@1")
        #expect(PaneGroupList(worktree: "w", groups: []).active == nil)
    }

    @Test func thePresetsAreNamedAsTmuxNamesThem() {
        #expect(
            TilePreset.allCases.map(\.rawValue)
                == ["even-horizontal", "even-vertical", "main-vertical", "main-horizontal", "tiled"])
        #expect(TilePreset(rawValue: "main-vertical") == .mainVertical)
        #expect(TilePreset(rawValue: "bogus") == nil)
    }

    // MARK: Cell geometry

    @Test func panesDeepCountsDistinctStartsNotPanes() {
        let row = Self.group(
            columns: 122, rows: 24,
            [
                Self.pane("a", left: 0, top: 0, columns: 40, rows: 24),
                Self.pane("b", left: 41, top: 0, columns: 40, rows: 24),
                Self.pane("c", left: 82, top: 0, columns: 40, rows: 24),
            ])
        #expect(TileGeometry.depth(of: row.panes) == (across: 3, down: 1))
        #expect(TileGeometry.depth(of: Self.stacked.panes) == (across: 1, down: 2))
        #expect(TileGeometry.depth(of: Self.grid.panes) == (across: 2, down: 2))
        #expect(TileGeometry.depth(of: []) == (across: 1, down: 1))
    }

    @Test func aPanesFrameIsItsCellsScaledToTheView() {
        let frame = TileGeometry.frame(
            of: Self.pane("b", left: 41, top: 0, columns: 40, rows: 24),
            in: PaneGrid(columns: 81, rows: 24), size: CGSize(width: 810, height: 240))
        #expect(frame == CGRect(x: 410, y: 0, width: 400, height: 240))
    }

    @Test func aFrameIsNeverLessThanAPointAndAnEmptyGridFillsTheView() {
        let sliver = TileGeometry.frame(
            of: Self.pane("a", left: 0, top: 0, columns: 0, rows: 0),
            in: PaneGrid(columns: 80, rows: 24), size: CGSize(width: 800, height: 240))
        #expect(sliver.width == 1 && sliver.height == 1)
        let filled = TileGeometry.frame(
            of: Self.pane("a", left: 5, top: 5, columns: 10, rows: 10),
            in: PaneGrid(columns: 0, rows: 0), size: CGSize(width: 800, height: 240))
        #expect(filled == CGRect(x: 0, y: 0, width: 800, height: 240))
    }

    // MARK: The drag in progress

    @MainActor @Test func hoveringWithNothingDraggedLandsNowhere() {
        let drag = PaneDrag()
        drag.hover("a", .left)
        #expect(drag.landing == nil)
    }

    @MainActor @Test func aPaneDraggedOverItselfLandsNowhere() {
        let drag = PaneDrag()
        drag.begin("a")
        drag.hover("a", .left)
        #expect(drag.landing == nil)
    }

    @MainActor @Test func hoveringAnotherPaneNamesItsEdge() {
        let drag = PaneDrag()
        drag.begin("a")
        drag.hover("b", .top)
        #expect(drag.landing == PaneDrag.Landing(pane: "b", side: .top))
        #expect(drag.landing(on: "b") == .top)
        #expect(drag.landing(on: "c") == nil)
    }

    @MainActor @Test func leavingAPaneItWasNotOverKeepsTheLanding() {
        let drag = PaneDrag()
        drag.begin("a")
        drag.hover("b", .top)
        drag.leave("c")
        #expect(drag.landing(on: "b") == .top)
        drag.leave("b")
        #expect(drag.landing == nil)
    }

    @MainActor @Test func endingOrRestartingADragClearsWhereItWouldLand() {
        let drag = PaneDrag()
        drag.begin("a")
        drag.hover("b", .left)
        drag.end()
        #expect(drag.terminal == nil && drag.landing == nil)
        drag.hover("b", .left)
        #expect(drag.landing == nil, "a late hover from a finished drag is a no-op")
        drag.begin("a")
        drag.hover("b", .left)
        drag.begin("c")
        #expect(drag.terminal == "c" && drag.landing == nil)
    }
}
