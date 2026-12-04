#!/usr/bin/env node
// Prints the Polkadot <> Kusama bridge status as JSON, using the same code as the page
// (site/bridge-status.js). Handy for checking the collector without a browser.
//
// Usage: npm ci && node cli.js

const { ApiPromise, WsProvider } = require("@polkadot/api");
const { blake2AsHex } = require("@polkadot/util-crypto");
const BridgeStatus = require("./site/bridge-status.js");

async function main() {
	const apis = await BridgeStatus.connect({ ApiPromise, WsProvider });
	try {
		const status = await BridgeStatus.collect(apis, { blake2AsHex });
		console.log(JSON.stringify(status, null, 2));
	} finally {
		await BridgeStatus.disconnect(apis);
	}
}

main()
	.then(() => process.exit(0))
	.catch((e) => {
		console.error(e);
		process.exit(1);
	});
