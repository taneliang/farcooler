Pod::Spec.new do |s|
  s.name           = 'FcSplit'
  s.version        = '0.0.1'
  s.summary        = 'The split view trial\'s native part (ov-2274)'
  s.description    = s.summary
  s.license        = 'UNLICENSED'
  s.author         = 'Far Cooler'
  s.homepage       = 'https://farcooler.dev'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = "**/*.{h,m,swift}"
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
