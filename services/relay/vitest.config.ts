import { accessSync, constants, mkdtempSync, rmSync } from 'node:fs'
import { Server } from 'node:http'
import { fileURLToPath } from 'node:url'

import { defineWorkersConfig, readD1Migrations } from '@cloudflare/vitest-pool-workers/config'
import { configDefaults } from 'vitest/config'

// Tests run INSIDE workerd, against a real D1, not against mocks.
//
// The alternative — hand-written fakes for D1 and the analytics binding — would
// let a query that SQLite rejects pass the suite, which is most of what these
// tests are for: the account scoping on the revoke routes and the expiry
// predicate on notify are SQL, and SQL is the part worth actually running.
//
// The schema comes from the migration files themselves rather than a CREATE
// TABLE copied into the test. A copy drifts, and it drifts silently in the one
// direction that matters here: this service's rule is that migrations are
// additive, and a test that builds the final shape in one statement can never
// catch an ALTER that does not apply on top of what is already deployed.
//
// Two runs, one config. Every suite but one runs with isolated storage, each
// test starting from the database the one before it found. The exception is
// `test/signal.test.ts` (ov-1534): a runner's signaling lives in a
// SQLite-backed Durable Object holding a hibernating WebSocket, and this pool
// can't pop isolated storage under either ("Expected .sqlite, got
// ….sqlite-shm"; see the pool's known issues). That suite runs alone, from
// `vitest.signal.config.ts`, with isolation off; every test in it builds its
// own runners, so none reads another's. `npm test` runs both.
export const SIGNAL_SUITE = 'test/signal.test.ts'

// The pool pushes and pops each test's storage over HTTP, from workerd to a
// server miniflare runs in this process. Node closes a connection that server
// has had idle for 5 s, and a test that kept workerd busy for longer than that
// sent its pop on the closed one: "Network connection lost", on a test whose
// body had passed (ov-1805; `test/storage-pop.test.ts` fails without this).
// The pool has no option for it, so every HTTP server in the test process
// keeps idle connections for longer than any test runs.
const listen = Server.prototype.listen
Server.prototype.listen = function (this: Server, ...args: Parameters<typeof listen>) {
  this.keepAliveTimeout = 10 * 60 * 1000
  return listen.apply(this, args)
} as typeof listen

/// How long a server here keeps an idle connection, for `test/storage-pop.test.ts`.
async function idleConnectionMs(): Promise<number> {
  const server = new Server()
  await new Promise<void>(done => void server.listen(0, '127.0.0.1', done))
  const ms = server.keepAliveTimeout
  server.close()
  return ms
}

const TEST_TIMEOUT_MS = 30_000

// The pool keeps each test's D1 and Durable Object storage in SQLite files under
// TMPDIR, and pushes and pops them around every test. SQLite waits for the disk
// on each commit, so the suite's time was the disk's: `test/directory.test.ts`
// took 18 s on a busy host's disk and 3 s on a RAM disk, and tests that do
// nothing slow hit the 30 s timeout when other work was writing (ov-1806). Where
// Linux has one, the files go to `/dev/shm`; macOS keeps TMPDIR.
function keepStorageInMemory() {
  try {
    accessSync('/dev/shm', constants.W_OK)
  } catch {
    return
  }
  const dir = mkdtempSync('/dev/shm/farcooler-relay-test-')
  process.env.TMPDIR = dir
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }))
}
keepStorageInMemory()

export async function relayTestConfig({ isolated }: { isolated: boolean }) {
  const migrations = await readD1Migrations(fileURLToPath(new URL('./migrations', import.meta.url)))

  return {
    // The suite reads shared fixtures from the repository's `test/fixtures`.
    // Vite refuses an import above the project root unless told otherwise.
    server: { fs: { allow: [fileURLToPath(new URL('../..', import.meta.url))] } },
    test: {
      ...(isolated ? { exclude: [...configDefaults.exclude, SIGNAL_SUITE] } : { include: [SIGNAL_SUITE] }),
      setupFiles: ['./test/migrations.ts'],
      // vitest's 5 s caught load, not hangs: on a busy runner a different test
      // that does a few seconds of real requests went over it each time (ov-1726).
      testTimeout: TEST_TIMEOUT_MS,
      poolOptions: {
        workers: {
          singleWorker: true,
          isolatedStorage: isolated,
          // The entry module, so workerd can find the `Signal` Durable Object
          // class it exports (ov-1534): a binding to a class in this worker
          // needs the worker named. Tests still import `../src/index` and call
          // its `fetch` with `env`, exactly as before.
          main: './src/index.ts',
          miniflare: {
            // Not the real wrangler.toml: that one names a D1 database by id and
            // declares a rate-limit binding, neither of which exists locally. The
            // absent limiter is deliberate — `withinRate` fails open without one,
            // and these tests are about the routes, not the throttle.
            compatibilityDate: '2026-01-15',
            // SCRATCH is for `test/migrations.test.ts`, which applies the
            // migrations to it one file at a time and compares the schema after
            // each, which DB (migrated once, up front) can't show. Each test
            // there empties it first (`freshScratch`) rather than trusting
            // isolated storage to have rolled the last one back (ov-1788).
            d1Databases: ['DB', 'SCRATCH'],
            // One object per runner, its WebRTC signaling (`src/signal.ts`).
            // No TURN key in the suite's bindings: a relay without one is the
            // default, and `test/signal.test.ts` hands its routes a key, and a
            // fake Cloudflare, per test.
            durableObjects: { SIGNAL: 'Signal' },
            analyticsEngineDatasets: { METRICS: { dataset: 'farcooler_events' } },
            bindings: {
              TEST_MIGRATIONS: migrations,
              TEST_TIMEOUT_MS,
              IDLE_CONNECTION_MS: await idleConnectionMs(),
              WORKOS_CLIENT_ID: 'client_test',
              // The `iss` every token in this suite carries, in the shape a real
              // AuthKit access token carries it: the path form, ending in this
              // environment's client id. It said `https://api.workos.com` here
              // and in all four blocks of wrangler.toml until 2026-08-19, on the
              // strength of a docs sample, and every session route 401'd on
              // every channel for two days. A decoded live token settled it; see
              // the WORKOS_ISSUER comment in wrangler.toml.
              //
              // The suite does not take this on trust — `the issuer this relay
              // accepts` in relay.test.ts reads wrangler.toml and checks all
              // four values against a literal recorded from that token, because
              // fixtures minted from the same binding the verifier compares
              // against agree with any value at all, including the wrong one.
              WORKOS_ISSUER: 'https://api.workos.com/user_management/client_test',
              WORKOS_API_KEY: 'sk_test_do_not_use',
              ANALYTICS_SALT: 'salt',
              // A throwaway P-256 key, generated for this file and used nowhere
              // else. It has to be a real one: the APNs path signs a JWT with
              // `crypto.subtle`, so an empty string means every test that
              // touches push dies in importKey instead of testing the thing it
              // was written for — which is how the sandbox-host bug survived.
              APNS_KEY_P8: [
                '-----BEGIN PRIVATE KEY-----',
                'MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg7vuAkIVf+IvkRxSY',
                'ZTS7sgGxbchvLkTrJnVc8Yo76CGhRANCAARyPTz7pwNEaAeA78IggdkQuC9ZC3JB',
                '0R5Emi7GlaiIWfFm/xhNWog3wT70VXKApJa6gQyLFTM74ODLT1QmYlkV',
                '-----END PRIVATE KEY-----',
              ].join('\n'),
              APNS_KEY_ID: 'KEYID00000',
              APNS_TEAM_ID: 'TEAMID0000',
              APNS_TOPIC: 'com.farcooler.ios',
              // Which channel this deployment IS, and the CORRECT pairing with
              // the topic above: stable's bundle id carries no suffix.
              //
              // Unlike the absences described here it was simply missing, and
              // that made `notify`'s misconfiguration arm unreachable rather
              // than merely unexercised — `topicMismatch` returns early when
              // either half is absent, so no request through any route in this
              // suite could produce the 500 it guards. Every deployed
              // environment declares one; see the four blocks of wrangler.toml.
              // A test that wants the WRONG pairing overrides this per request,
              // because it is a fact about the deployment and not about the
              // call. See `postAs`.
              CHANNEL: 'stable',
              // A throwaway service account, generated for this file and used
              // nowhere else — there is no Firebase project in this repository and
              // this names none. It was the empty string until now, so `sendFcm`
              // died in `JSON.parse` before it built anything and the Android half
              // of push had NO test at all: the missing `data` key that made the
              // high-importance channel unreachable was invisible to this suite by
              // construction. The RSA key has to be real for the same reason
              // `APNS_KEY_P8` does — `googleAccessToken` signs its assertion with
              // `crypto.subtle`, and a fake one dies in `importKey`.
              FCM_SERVICE_ACCOUNT: JSON.stringify({
                project_id: 'farcooler-test',
                client_email: 'relay@farcooler-test.iam.gserviceaccount.com',
                private_key: [
                  '-----BEGIN PRIVATE KEY-----',
                  'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQCUGNmNtGrfm4QA',
                  '9TlAN4pCy/hw1eJNuVUI3uJxAzJj4btXyNh5p7fGQa2esH0ERAzJgIsZ/P4lddTk',
                  'XNMZfHkMC1OQkZSqg7OicLdLUkrAuDosjGNFGmxohyYw85CW2ZoYYe6yFAhAnBES',
                  'mn+LMe7HEefLQ5np9Qipy3JtjKK+VxT7uPHgUWMZamKTilUwxi2mRTPA0AEn2Pyv',
                  '6sv/YQ+3e9GANH9xBjtQv1zVTz3tAbPbq5FacLSq+uU4LClVKappv5DAFeYXboYW',
                  'TaPMYDoD0e40NZeID4Xp4D8a+0PGU0DqCRfr2nW/98Iho8iizwd70aGMfuMV7cuH',
                  'b6EfHvJZAgMBAAECggEAHFxC4yxa8A3Jwl4zk7zfFQoW/lKzNvOoGV4HaqF0V6TN',
                  'edLcQ7XOz2BZ9YLyOewnL7pWSQiGCdnuBjpRcbbAvoH3w35hhCLa9l9T9pBggNX2',
                  'y/upcf0MqBrDgUnPVVf/9q3gZklISEkqys9738XU5lnjM+1y7tbuDQgJFnoBW2Yq',
                  'qnjbyFfYl5PB6Kim18Oq76uxw6vIZjqO7jpue5QnUcUITH0adkoApzjr1UnmBfHo',
                  'ftSG9lM+bFBdzfEpTjSN0eJV4pxnVxD3fK2yiqhvcMaINv7Of+hvjOekiPyiY01V',
                  'fYqtDSClHuHjJLQ+y8i1hihzNdI+L+pH/4uh6T/21QKBgQDEIDP7VGpmBauQj7HU',
                  'IvwA1pkDaqV68zis2jceCEymhPWS/taC2iEq5ytq/1m1EZ2BJpQ1d70vW8m9iMCR',
                  '8osU5UnNsEnpmeimLiMyL6yiwaYgmYCEcYCzRdmHUnFa621CT9Cj5Cw8TTWZF7Rs',
                  'VtpmJEsyUw4/Dka5ZHn27GRurQKBgQDBTxA4WfciiiS/3M1+iAT6d5dk9gjTR3hA',
                  'hS2w5F3sG7Jrc6/qj0603y5Z7sTAY35MbKW0nBL2iEkDXtlP7wrLgIKD8j/g5xOK',
                  '8j5mFHqjO5+4Vr7v5a42CdA8bxr2WtCZ7O+lUhfzzxb+vJFSFj9fV368pk9oOY6V',
                  'tlkKKGjj3QKBgBVHxTwlCbJuNRJndQ0mip9wqYOkY7Y2g9TFjKt2jRKYZKkBe7cR',
                  'Af5MvPpMIKiz85oa3IP8rQthcz9cgkCTx6GJy3tFAJAXQhYd9XWxlJLIXkU1Qquc',
                  'QTGyh4rWWDRcTSufy2ytClu0qPcmik4jEml40KvyNR6EZwogq9cuCSu1AoGBAKxg',
                  '3ZzylM+nEnhI5LJlhtL3G/j68Qm+3LvkRsdMDXkDhcoN4pwu6MefkUy+/5Jz5mcu',
                  'J2H0H3DaPQmVZgHCrwSjdz9EIbRjOukXdY8/ydCP1bDjIeb5EK29eIS7qvZuK0Bn',
                  'qZfpqdRPIjlMW+YwUpiphCmjwIG3ea+FaMcHG+m9AoGAEd0+gLPeXXsogXXEDYcy',
                  'lvtybDzkuaiAcHoJtkk08Re6xZMNz0YXJZtM6cZXOsFTlBObT+9JDIxdK57RVrKd',
                  'AhggZ9p0Ygz8HbssjeoPcSbcoPvE317jxceGs1DGRBaF2E+BN3lapzJsY1cPTc4/',
                  'hRNhsv5iMzAFjsfCBGl2kTI=',
                  '-----END PRIVATE KEY-----',
                ].join('\n'),
              }),
            },
          },
        },
      },
    },
  }
}

export default defineWorkersConfig(() => relayTestConfig({ isolated: true }))
