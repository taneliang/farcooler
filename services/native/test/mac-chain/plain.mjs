/// The device module's own Swift, for the stand-in UIKit beside this.

import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const app = resolve(import.meta.dirname, '../..')

/// The lines of a file of the device module's that a Mac has, or an iPhone, with what only Apple's compiler knows said in Swift's own words.
export function plain(name, mac) {
  const is = { 'targetEnvironment(macCatalyst)': mac, '!targetEnvironment(macCatalyst)': !mac, 'os(iOS)': true }
  const open = []
  return readFileSync(join(app, 'modules/fc-device/ios', name), 'utf8').split('\n').filter(line => {
    const [, word, what] = /^\s*#(if|else|endif)\b\s*(.*)/.exec(line) ?? []
    if (word === 'if') open.push(what.split(' && ').every(each => is[each]))
    else if (word === 'else') open.push(!open.pop())
    else if (word === 'endif') open.pop()
    return !word && open.every(Boolean) && !/^import (?!Foundation)/.test(line)
  }).join('\n').replaceAll('@objc ', '').replaceAll(/#selector\(([\w.]+(?:\(\w*:?\))?)\)/g, '"$1"').replaceAll('if #available(iOS 16.0, *) ', 'do ').replaceAll('public ', '').replaceAll('textDroppableView?(', 'textDroppableView(')
}
