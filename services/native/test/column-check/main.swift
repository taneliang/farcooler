// Lays one column in a window and says the safe area a list in it reads (test/column-insets.test.mjs). Each line in:
// minX maxX width systemLeft systemRight ownLeft ownRight. Out: the list's left and right, and what the column added.
// UIKit's part is the one line of it: a column's safe area is the window's, with what it adds.
while let line = readLine() {
  let n = line.split(separator: " ").map { Double($0)! }
  let system = (left: n[3], right: n[4])
  var own = (left: n[5], right: n[6])
  // As often as the page is laid out again, which it is until nothing changes.
  for _ in 0..<3 {
    own = columnInsets(minX: n[0], maxX: n[1], width: n[2], safe: (system.left + own.left, system.right + own.right), own: own)
  }
  print(system.left + own.left, system.right + own.right, own.left, own.right)
}
