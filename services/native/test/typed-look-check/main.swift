// Runs TypedLook.swift at 60 frames a second, for test/typed-look.test.mjs (ov-2333). Each argument is a number of seconds from
// the last key until the box is one line again, or `never`; `steps:<s>` has it go halfway at once; `words:<s>` leaves words, and
// the box settles at two lines; `unrested:<s>` has keys before the box was ever seen at rest. Prints what is said and when.
import Foundation

let one = 44.0, tall = 200.0
for argument in CommandLine.arguments.dropFirst() {
  let parts = argument.split(separator: ":").map(String.init), what = parts.count > 1 ? parts[0] : "", late = Double(parts.last!) ?? .infinity
  var look = TypedLook(), said: [[String: Any]] = [], keys = 0
  // At rest for a second, ten keys a twentieth of a second apart, and then twelve seconds.
  let first = what == "unrested" ? 0.1 : 1.0, last = first + 0.45, left = what == "words" ? 9 : 0
  for frame in 0...Int((last + 12) * 60) {
    let at = Double(frame) / 60
    while keys < 10, first + Double(keys) * 0.05 <= at { look.key(at: first + Double(keys) * 0.05, left: left + 9 - keys); keys += 1 }
    let height = at < first ? one : at >= last + late ? (left > 0 ? 64 : one) : what == "steps" && at >= last ? 120 : tall
    if var now = look.frame(at: at, height: height, words: keys > 0 && (keys < 10 || left > 0)) { now["at"] = at - last; said.append(now) }
  }
  print(String(decoding: try! JSONSerialization.data(withJSONObject: said, options: .sortedKeys), as: UTF8.self))
}
