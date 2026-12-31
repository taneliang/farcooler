// The Mac app is the iPhone app built with Mac Catalyst (ov-2260): the same project, the same JavaScript, no screen of its
// own. FC_MAC=1 adds this plugin (app.config.js), and scripts/mac.sh sets it. Without it nothing here runs, so the
// iPhone's, the iPad's and Android's builds are what they were.
//
// `expo prebuild` writes the iPhone's project. For a Mac it needs:
//
// - The app and its notification extension offered for the Mac, under the iPhone app's own bundle ID: the passkeys' list
//   (services/web/src/apple-apps.json), the Keychain groups and Apple's record of the app all go by it.
// - Expo's modules compiled here. Their prebuilt archives have an iPhone and a Simulator part, and none for a Mac.
// - React Native compiled here too. Its prebuilt archives do have a Mac part, but with folders where a framework needs
//   links (Versions/Current), which codesign refuses as "bundle format is ambiguous". An unsigned app would run with
//   it, and nobody could sign that app. Hermes's archive is right, and is used.
// - The app's name with its space in the menu bar (ov-2302, `named` below).
// - React Native's own Mac settings, which its Podfile hook has behind a flag.
// - The Mac's idiom (device family 6, ov-2280). Without it the app is the iPad's, drawn at 77% of its size, and soft.
// - A scene delegate that gives the window its least size and its place back (ov-2263, `SCENE` below).
// - Each pod built for the app's iOS or later. Many ask for 15.1, for which Xcode takes a macOS it no longer builds for.
// - One file of react-native-screens without a sheet's background effect, which UIKit has not got on a Mac
//   (`SCREENS`, below).
const { IOSConfig, withDangerousMod, withFinalizedMod, withPodfile, withXcodeProject } = require('expo/config-plugins')
const { mkdirSync, readFileSync, writeFileSync } = require('fs')
const { dirname, join } = require('path')

/// iOS 16.4, as the app (FcDevice.podspec): macOS 13.3.
const IOS = '16.4'

/// 4.31.0 sets `UISheetPresentationController.backgroundEffect` for any iOS 26.1 SDK. Expo's draft for Expo Go on a Mac
/// leaves it out the same way (expo/expo#55531). The Mac's project compiles a copy: node_modules is the iPhone's too.
const SCREENS = {
  from: 'ios/RNSScreen.mm',
  copy: 'MacCatalyst/RNSScreen.mm',
  guard: '#if !TARGET_OS_TV && !TARGET_OS_VISION && RNS_IPHONE_OS_VERSION_AVAILABLE(26_1)\n',
  mac: '#if !TARGET_OS_TV && !TARGET_OS_VISION && !TARGET_OS_MACCATALYST && RNS_IPHONE_OS_VERSION_AVAILABLE(26_1)\n',
  /// The effect's own state, its method, and the call to it.
  times: 3,
}

/// Each edit stops the prebuild where the text it is for has changed: a project that only looks like the Mac's would
/// fail an hour later, in Xcode.
function swap(text, from, to, times, where) {
  const parts = text.split(from)
  if (parts.length !== times + 1) throw new Error(`mac-catalyst.js: ${where} has "${from.trim()}" ${parts.length - 1} times, not ${times}. Read what changed there, then change the plugin.`)
  return parts.join(to)
}

const screens = source => swap(source, SCREENS.guard, SCREENS.mac, SCREENS.times, `react-native-screens' ${SCREENS.from}`)

const HOOK = `      :ccache_enabled => ccache_enabled?(podfile_properties),
    )
`
const PODS = `
    # The Mac's (mac-catalyst.js).
    installer.pods_project.targets.each do |target|
      target.build_configurations.each do |config|
        least = config.build_settings['IPHONEOS_DEPLOYMENT_TARGET']
        config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = '${IOS}' if least.nil? || Gem::Version.new(least) < Gem::Version.new('${IOS}')
      end
    end
    screens = installer.pods_project.targets.find { |target| target.name == 'RNScreens' }
    screen = screens.source_build_phase.files.map(&:file_ref).select { |file| file.real_path.basename.to_s == 'RNSScreen.mm' }
    raise "mac-catalyst.js: react-native-screens has #{screen.length} files named RNSScreen.mm" unless screen.length == 1
    screen.first.set_path(File.join(__dir__, '${SCREENS.copy}'))
`

function podfile(text) {
  const enabled = swap(text, ':mac_catalyst_enabled => false', ':mac_catalyst_enabled => true', 1, "Expo's Podfile")
  return swap(enabled, HOOK, HOOK + PODS, 1, "Expo's Podfile")
}

const withScreens = config => withDangerousMod(config, ['ios', mod => {
  const { projectRoot, platformProjectRoot } = mod.modRequest
  const from = join(dirname(require.resolve('react-native-screens/package.json', { paths: [projectRoot] })), SCREENS.from)
  const to = join(platformProjectRoot, SCREENS.copy)
  mkdirSync(dirname(to), { recursive: true })
  writeFileSync(to, screens(readFileSync(from, 'utf8')))
  return mod
}])

/// expo-build-properties writes both settings, and after this plugin would: so they are its own options (app.config.js).
const FROM_SOURCE = { usePrecompiledModules: false, buildReactNativeFromSource: true }
const fromSource = plugin => Array.isArray(plugin) && plugin[0] === 'expo-build-properties'
  ? [plugin[0], { ...plugin[1], ios: { ...plugin[1].ios, ...FROM_SOURCE } }]
  : plugin

/// The app's config as the Mac's build has it.
const mac = config => ({ ...config, ios: { ...config.ios, infoPlist: { ...config.ios?.infoPlist, ...named(config.name) } }, plugins: [...config.plugins.map(fromSource), './mac-catalyst'] })

/// The menu bar, the app's menu and its About, Hide and Quit say CFBundleName, which the template takes from the
/// target's name, without its space (ov-2302). The folder, the program and the bundle ID keep theirs.
const named = name => ({ CFBundleName: name })

const withPods = config => withPodfile(config, mod => {
  mod.modResults.contents = podfile(mod.modResults.contents)
  return mod
})

/// On the project, which both targets take what they don't say from, whichever plugin adds one first.
const SETTINGS = { SUPPORTS_MACCATALYST: 'YES', SUPPORTS_MAC_DESIGNED_FOR_IPHONE_IPAD: 'NO', DERIVE_MACCATALYST_PRODUCT_BUNDLE_IDENTIFIER: 'NO' }
const withMac = config => withXcodeProject(config, mod => {
  const project = mod.modResults
  const list = project.pbxXCConfigurationList()[project.getFirstProject().firstProject.buildConfigurationList]
  for (const { value } of list.buildConfigurations) Object.assign(project.pbxXCBuildConfigurationSection()[value].buildSettings, SETTINGS)
  return mod
})

/// The Mac's window (ov-2263), in place of the template's scene delegate: it is 480 by 500 or larger (docs/mac-app.md),
/// opens at 1280 by 800, and then as it was left. There is one, as the template's Info.plist has it.
const SCENE = `internal import Expo
import UIKit

private let frameKey = "fc.window.main"

@objc(SceneDelegate)
class SceneDelegate: ExpoAppSceneDelegate {
  override func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
    super.scene(scene, willConnectTo: session, options: connectionOptions)
    guard let windows = scene as? UIWindowScene else { return }
    windows.sizeRestrictions?.minimumSize = CGSize(width: 480, height: 500)
    windows.titlebar?.titleVisibility = .hidden
    let screen = windows.screen.bounds.size
    let size = CGSize(width: 1280, height: 800)
    let first = CGRect(x: max(0, (screen.width - size.width) / 2), y: max(0, (screen.height - size.height) / 2), width: size.width, height: size.height)
    let left = UserDefaults.standard.string(forKey: frameKey).map(NSCoder.cgRect(for:))
    let frame = left.flatMap { $0.width >= 480 && $0.height >= 500 ? $0 : nil } ?? first
    windows.requestGeometryUpdate(UIWindowScene.GeometryPreferences.Mac(systemFrame: frame), errorHandler: nil)
  }

  private func keep(_ scene: UIScene) {
    guard let frame = (scene as? UIWindowScene)?.effectiveGeometry.systemFrame, !frame.isEmpty, !frame.isNull else { return }
    UserDefaults.standard.set(NSCoder.string(for: frame), forKey: frameKey)
  }

  override func sceneWillResignActive(_ scene: UIScene) {
    keep(scene)
    super.sceneWillResignActive(scene)
  }

  override func sceneDidDisconnect(_ scene: UIScene) {
    keep(scene)
    super.sceneDidDisconnect(scene)
  }
}
`

const scene = source => {
  if (!/^class SceneDelegate: ExpoAppSceneDelegate \{\n  \/\/ Extension point for config plugins\.\n\}$/m.test(source)) throw new Error("mac-catalyst.js: Expo's SceneDelegate.swift is not the empty one it was. Read what changed there, then change the plugin.")
  return SCENE
}

const withScene = config => withDangerousMod(config, ['ios', mod => {
  const { platformProjectRoot, projectName } = mod.modRequest
  const path = join(platformProjectRoot, projectName, 'SceneDelegate.swift')
  writeFileSync(path, scene(readFileSync(path, 'utf8')))
  return mod
}])

/// The iPhone's, the iPad's and the Mac's own idiom (ov-2280), on each target that says which devices it is for: a
/// target's own value wins over the project's. After every other plugin, since notify-extension.js writes its own.
function idiom(text) {
  const own = /TARGETED_DEVICE_FAMILY = "?[0-9,]+"?;/g
  if (!own.test(text)) throw new Error('mac-catalyst.js: the project says no TARGETED_DEVICE_FAMILY. Read what changed, then change the plugin.')
  return text.replace(own, 'TARGETED_DEVICE_FAMILY = "1,2,6";')
}
const withIdiom = config => withFinalizedMod(config, ['ios', mod => {
  const path = IOSConfig.Paths.getPBXProjectPath(mod.modRequest.projectRoot)
  writeFileSync(path, idiom(readFileSync(path, 'utf8')))
  return mod
}])

module.exports = config => withIdiom(withMac(withPods(withScreens(withScene(config)))))
Object.assign(module.exports, { mac, podfile, scene, screens, SETTINGS })
