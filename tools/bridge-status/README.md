# Bridge status page

Live on-chain state of the Polkadot <> Kusama bridge (GRANDPA clients, parachain clients and
message lanes at both BridgeHubs), the same as `node main status kusama-polkadot` from the bridge
troubleshooting scripts.

- `site/` is a static page: the browser connects to the RPC endpoints itself and refreshes every
  15 seconds. `@polkadot/api` is loaded from esm.sh, pinned (with its util dependencies) to the versions in `package-lock.json`.
- The page counts the new messages (sent, received, confirmed) between its refreshes, and shows
  them per lane: since the previous refresh, per hour over the last 24 hours and per day over the
  last 7 days. The counts are kept in the browser's `localStorage` for 7 days (nothing is sent
  anywhere); as the on-chain counters are totals, messages that arrived while the page was closed
  are counted at the first refresh after it.
- `site/bridge-status.js` holds the queries and rendering, shared by the page and the CLI.
- RPC endpoints are read when connecting, per chain from the first list that has it:
  [polkadot-fellows/rpc-endpoints](https://github.com/polkadot-fellows/rpc-endpoints/tree/main/rpc)
  (`rpc/<chain>.json`), then [polkadot-js apps](https://github.com/polkadot-js/apps/tree/master/packages/apps-config/src/endpoints)
  (`productionRelay{Polkadot,Kusama}.ts`). One endpoint is picked at random, with failover to the
  others. Custom endpoints: "Custom endpoints" in the page's Endpoints section (or `?polkadot=wss://..&bhp=..&kusama=..&bhk=..`),
  or `node cli.js bhk=wss://..`.
- `cli.js` prints the same status as JSON: `npm ci && node cli.js`.

To preview the page locally, serve `site/` with any static server, e.g.
`python3 -m http.server -d site 8089`.

Published to GitHub Pages by `.github/workflows/bridge-status-pages.yml` on every change to
`tools/bridge-status/site` on `master`.
