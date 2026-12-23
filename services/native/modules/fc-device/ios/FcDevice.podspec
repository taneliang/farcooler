Pod::Spec.new do |s|
  s.name           = 'FcDevice'
  s.version        = '0.0.1'
  s.summary        = 'The device\'s own keys and passkeys (ov-1945, ov-2053)'
  s.description    = s.summary
  s.license        = 'UNLICENSED'
  s.author         = 'Far Cooler'
  s.homepage       = 'https://farcooler.dev'
  s.platforms      = { :ios => '16.4', :osx => '13.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = "**/*.{h,m,swift}"
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES', 'SWIFT_COMPILATION_MODE' => 'wholemodule' }
end
