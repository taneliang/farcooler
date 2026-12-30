// tab-frame's Metro, with React Native's own KeyboardAvoidingView in place of react-native-web's, which does nothing. What
// it imports is react-native-web's, but for what from-react-native.tsx stands in for.
const path = require('path')
const config = require('../tab-frame/metro.config.js')

const resolveRequest = config.resolver.resolveRequest
const real = path.join(__dirname, '../../node_modules/react-native/Libraries/Components/Keyboard/KeyboardAvoidingView.js')
const at = filePath => ({ type: 'sourceFile', filePath })
const web = name => at(path.join(__dirname, '../../node_modules/react-native-web/dist/exports', name, 'index.js'))
const its = {
  '../../LayoutAnimation/LayoutAnimation': at(path.join(__dirname, 'layout-animation.ts')),
  '../View/View': at(path.join(__dirname, 'from-react-native.tsx')),
  '../../StyleSheet/StyleSheet': web('StyleSheet'),
  '../../Utilities/Platform': web('Platform'),
  '../AccessibilityInfo/AccessibilityInfo': web('AccessibilityInfo'),
  './Keyboard': web('Keyboard'),
}

module.exports = { ...config, resolver: { ...config.resolver, resolveRequest: (context, name, platform) =>
  context.originModulePath === real && Object.hasOwn(its, name) ? its[name]
    : /exports\/KeyboardAvoidingView$/.test(name) ? at(real) : resolveRequest(context, name, platform) } }
