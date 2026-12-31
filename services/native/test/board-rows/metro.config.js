// The app's Metro, with a phone's or a Mac's look in place of the web's (theme.ts). The theme itself reads the web's.
const path = require('path')
const config = require('../../metro.config.js')

const resolveRequest = config.resolver.resolveRequest
module.exports = { ...config, resolver: { ...config.resolver, resolveRequest: (context, name, platform) =>
  /^\.\.?\/(shared\/)?theme$/.test(name) && !context.originModulePath.startsWith(__dirname)
    ? { type: 'sourceFile', filePath: path.join(__dirname, 'theme.ts') } : resolveRequest(context, name, platform) } }
