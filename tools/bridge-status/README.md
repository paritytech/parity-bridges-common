# Bridge status page

Live on-chain state of the Polkadot <> Kusama bridge (GRANDPA clients, parachain clients and
message lanes at both BridgeHubs), the same as `node main status kusama-polkadot` from the bridge
troubleshooting scripts.

- `site/` is a static page: the browser connects to the RPC endpoints itself and refreshes every
  15 seconds. `@polkadot/api` is loaded from esm.sh, pinned (with its util dependencies) to the versions in `package-lock.json`.
- The page shows the new messages (sent, received, confirmed) per lane: since the previous
  refresh, per day over the last 14 days and per hour over the last 24 hours. They are read from the
  chain: the lane counters (nonces) at the block at the start and end of each day and hour, found by
  their timestamps, in parallel over up to 4 endpoints of each BridgeHub's list (the custom ones if
  given). State that old needs archive endpoints (nearly all listed ones are): an endpoint that
  doesn't serve it is left out, and where none does, the page says why, retries every few minutes
  and still shows the live counters.
  Past days and hours don't change, so their counters are read once and kept in the browser's
  `localStorage`; a refresh reads only the ones not read yet, about one per hour. "Read history
  again" forgets them.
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
