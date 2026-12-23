// The iPhone app's notification extension, as an Xcode target (ov-2075): what
// opens a runner's sealed notice on the phone and puts its words on the push.
// Its Swift is modules/fc-device/notify/ and ios/NoticeKeys.swift, compiled from
// where they are; this writes its Info.plist and entitlements into ios/ and
// adds it to the project `expo prebuild` makes.
//
// It has one entitlement: the Keychain group the app keeps the notice keys in.
// The app gets that group too, after its own, which stays the default for
// everything else it keeps. A Keychain group needs nothing turned on at Apple,
// where an App Group would.
const { IOSConfig, withDangerousMod, withEntitlementsPlist, withXcodeProject } = require('expo/config-plugins')
const plist = require('@expo/plist').default
const { mkdirSync, writeFileSync } = require('fs')
const { join } = require('path')

const NAME = 'FarCoolerNotify'
const SOURCES = ['notify/Notice.swift', 'notify/NotificationService.swift', 'ios/NoticeKeys.swift'].map(file => `../modules/fc-device/${file}`)
/// Xcode fills in the team.
const TEAM = '$(AppIdentifierPrefix)'
/// iOS 16.4, as the app (FcDevice.podspec).
const IOS = '16.4'

const bundleId = app => `${app}.notify`
/// The group both read: NoticeKeys.swift `sharedGroup` makes the same name.
const group = (app, prefix = TEAM) => `${prefix}${app}.notices`
/// What each of the two may claim of the Keychain. testflight.mjs signs with these.
const appGroups = (app, prefix = TEAM) => [`${prefix}${app}`, group(app, prefix)]
const extensionEntitlements = (app, prefix = TEAM) => ({ 'keychain-access-groups': [group(app, prefix)] })

const info = version => ({
  CFBundleDevelopmentRegion: 'en',
  CFBundleDisplayName: 'Far Cooler',
  CFBundleExecutable: '$(EXECUTABLE_NAME)',
  CFBundleIdentifier: '$(PRODUCT_BUNDLE_IDENTIFIER)',
  CFBundleInfoDictionaryVersion: '6.0',
  CFBundleName: '$(PRODUCT_NAME)',
  CFBundlePackageType: '$(PRODUCT_BUNDLE_PACKAGE_TYPE)',
  CFBundleShortVersionString: version,
  CFBundleVersion: '1',
  NSExtension: {
    NSExtensionPointIdentifier: 'com.apple.usernotifications.service',
    NSExtensionPrincipalClass: '$(PRODUCT_MODULE_NAME).NotificationService',
  },
})

const withFiles = config => withDangerousMod(config, ['ios', mod => {
  const dir = join(mod.modRequest.platformProjectRoot, NAME)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${NAME}-Info.plist`), plist.build(info(mod.version ?? '1.0')))
  writeFileSync(join(dir, `${NAME}.entitlements`), plist.build(extensionEntitlements(mod.ios.bundleIdentifier)))
  return mod
}])

const withTarget = config => withXcodeProject(config, mod => {
  const project = mod.modResults
  if (project.pbxTargetByName(NAME)) return mod
  // `addTarget` makes the app wait for the extension only if the project has these already.
  const { objects } = project.hash.project
  objects.PBXTargetDependency ??= {}
  objects.PBXContainerItemProxy ??= {}
  const target = project.addTarget(NAME, 'app_extension', NAME, bundleId(mod.ios.bundleIdentifier))
  project.addBuildPhase([], 'PBXSourcesBuildPhase', 'Sources', target.uuid)
  project.addBuildPhase([], 'PBXFrameworksBuildPhase', 'Frameworks', target.uuid)
  const files = project.addPbxGroup([], NAME, '""')
  project.addToPbxGroup(files.uuid, project.getFirstProject().firstProject.mainGroup)
  for (const source of SOURCES) project.addSourceFile(source, { target: target.uuid }, files.uuid)
  const list = project.pbxXCConfigurationList()[target.pbxNativeTarget.buildConfigurationList]
  for (const { value } of list.buildConfigurations) {
    Object.assign(project.pbxXCBuildConfigurationSection()[value].buildSettings, {
      APPLICATION_EXTENSION_API_ONLY: 'YES',
      CODE_SIGN_ENTITLEMENTS: `${NAME}/${NAME}.entitlements`,
      CODE_SIGN_STYLE: 'Automatic',
      GENERATE_INFOPLIST_FILE: 'NO',
      IPHONEOS_DEPLOYMENT_TARGET: IOS,
      SWIFT_VERSION: '5.0',
      TARGETED_DEVICE_FAMILY: '"1,2"',
    })
  }
  return mod
})

const withGroups = config => withEntitlementsPlist(config, mod => {
  mod.modResults['keychain-access-groups'] = appGroups(mod.ios.bundleIdentifier)
  return mod
})

module.exports = config => withTarget(withFiles(withGroups(config)))
Object.assign(module.exports, { NAME, bundleId, appGroups, extensionEntitlements })
