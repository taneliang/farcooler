// The app's key commands reach UIKit through the AppDelegate (ov-2262, modules/fc-device/ios/Keys.swift): the menu bar is
// built there, and it is the last in every responder chain, so a command is its to answer wherever the keys are.
// Prebuild writes AppDelegate.swift, so this adds to it, and stops the prebuild where its text has changed.
const { withAppDelegate } = require('expo/config-plugins')

const CLASS = /^class AppDelegate: ExpoAppDelegate.*\{\n/m

const ADDED = `  // The app's key commands (keys-plugin.js).
  override func buildMenu(with builder: UIMenuBuilder) {
    super.buildMenu(with: builder)
    FcKeys.shared.build(builder)
  }

  override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
    if action == #selector(fcKeyCommand(_:)) { return FcKeys.shared.can(sender) }
    return super.canPerformAction(action, withSender: sender)
  }

  override func validate(_ command: UICommand) {
    super.validate(command)
    FcKeys.shared.name(command)
  }

  @objc func fcKeyCommand(_ sender: UICommand) { FcKeys.shared.perform(sender) }

`

function keys(source) {
  if (source.includes('FcKeys')) return source
  if (!CLASS.test(source)) throw new Error("keys-plugin.js: AppDelegate.swift has no `class AppDelegate: ExpoAppDelegate`. Read what changed there, then change the plugin.")
  return source.replace(CLASS, line => `${line}${ADDED}`).replace(/^(internal )?import Expo\n/m, line => `${line}internal import FcDevice\n`)
}

module.exports = config => withAppDelegate(config, mod => {
  if (mod.modResults.language !== 'swift') throw new Error(`keys-plugin.js: AppDelegate is ${mod.modResults.language}, not Swift`)
  mod.modResults.contents = keys(mod.modResults.contents)
  return mod
})
module.exports.keys = keys
