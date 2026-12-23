/// The one relay, sign-in and app host this app belongs to (ov-2022): canary's,
/// as its bundle ID is. The WorkOS client ID is public: every sign-in page's
/// address carries it. services/web/wrangler.toml has the same for the web,
/// and test/account.test.mjs holds the two together.

export interface Channel {
  /// Every relay call goes here and nowhere else.
  relay: string
  workosClient: string
  /// Where the sign-in page hands back its code. The sheet catches it on an
  /// iPhone; on Android the app answers the scheme (app.json).
  redirect: string
  /// The RP ID of the passkeys, crates/web's `rpId()` for this channel.
  appHost: string
}

export const CANARY: Channel = {
  relay: 'https://relay-canary.farcooler.com',
  workosClient: 'client_01M03MZKRH5ZPR160DATT149WX',
  redirect: 'farcooler-canary://auth',
  appHost: 'app.canary.farcooler.com',
}
