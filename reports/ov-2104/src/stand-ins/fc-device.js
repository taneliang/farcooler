// The module's calls answer at once, so each is a synchronous request to the walk's phone (services/native/test/phone.mjs).
const ask = (name, args) => {
  const request = new XMLHttpRequest()
  request.open('POST', `/walk-device/${name}`, false)
  request.send(JSON.stringify(args))
  const said = JSON.parse(request.responseText)
  if (said.error) throw Object.assign(new Error(said.error), said.code ? { code: said.code } : {})
  return said.value
}
export const FcDevice = Object.fromEntries(
  ['sessionKey', 'signBytes', 'forgetSessionKey', 'makeNoticeKey', 'forgetNoticeKey', 'forgetNoticeKeys'].map(name => [name, (...args) => ask(name, args)]))
for (const name of ['passkeyCreate', 'passkeyGet']) FcDevice[name] = async (...args) => ask(name, args)
