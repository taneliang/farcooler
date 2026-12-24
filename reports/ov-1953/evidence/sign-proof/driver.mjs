// The real release() and askTerminal() of services/native/local/sign.mjs.
import { askTerminal, release } from '../../../../services/native/local/sign.mjs'
const [repo, keyPath, store] = process.argv.slice(2)
const r = await release({ repo, rev: 'HEAD', keyPath, store, origin: 'https://updates.example', platform: 'ios', exporter: new URL('hostile-export.mjs', import.meta.url).pathname, ask: askTerminal })
console.log('SIGNED', JSON.stringify(r))
