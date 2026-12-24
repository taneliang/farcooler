# The app's update server

A Worker at `updates.farcooler.com/native/*` that hands out the app's signed
over-the-air updates from the R2 bucket `farcooler-native-updates`. It holds no
key and signs nothing. `services/native/README.md` ("Over-the-air updates are
signed") says how an update is made, and `src/index.mjs` what this answers.

    npm ci && npm test      in workerd, with a throwaway key

- **The rest of that host is the runner feed**, another bucket. Keep this a route
  on `/native/*`, never a custom domain, which would take the whole host.
- **Deploy** with the "Update server" workflow, which waits for the owner's
  approval on GitHub (`reports/ov-2106/README.md`). A landing deploys nothing.
- **What it can do wrong:** hold an update back, or serve an old one. It can't
  make the app run code the owner didn't sign.
