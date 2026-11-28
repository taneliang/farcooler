/// What the web client's Worker reads from wrangler.toml, per channel.

import type { AppEnv } from '../../common/relay'

export interface WebEnv extends AppEnv {
  /// build.sh's output (wrangler.toml `[assets]`).
  ASSETS: Fetcher
  /// The one host this Worker answers on, e.g. app.canary.farcooler.com.
  /// Empty answers nothing.
  APP_HOST?: string
  /// Who gets the client: "" (no one), "owner" (the ids in WEB_ACCOUNTS), or
  /// "everyone" (any signed-in account). Any other value is no one.
  /// `admitted` in flag.ts reads both.
  WEB_CLIENT?: string
  /// Account ids, separated by commas or spaces. Read only for "owner".
  WEB_ACCOUNTS?: string
  /// The TURN servers' hostnames, separated by spaces, for the shell's CSP.
  TURN_HOSTS?: string
}
