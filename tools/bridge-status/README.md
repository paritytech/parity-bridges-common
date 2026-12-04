# Bridge status page

Live on-chain state of the Polkadot <> Kusama bridge (GRANDPA clients, parachain clients and
message lanes at both BridgeHubs), the same as `node main status kusama-polkadot` from the bridge
troubleshooting scripts.

- `site/` is a static page: the browser connects to the RPC endpoints itself and refreshes every
  15 seconds. `@polkadot/api` is loaded from esm.sh, pinned to the versions in `package-lock.json`.
- `site/bridge-status.js` holds the queries and rendering, shared by the page and the CLI.
- `cli.js` prints the same status as JSON: `npm ci && node cli.js`.

To preview the page locally, serve `site/` with any static server, e.g.
`python3 -m http.server -d site 8089`.

Published to GitHub Pages by `.github/workflows/bridge-status-pages.yml` on every change to
`tools/bridge-status/site` on `master`.
