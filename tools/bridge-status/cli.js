#!/usr/bin/env node
// Prints the Polkadot <> Kusama bridge status as JSON, using the same code as the page
// (site/bridge-status.js). Handy for checking the collector without a browser.
//
// Usage: npm ci && node cli.js [polkadot=wss://..] [bhp=wss://..] [kusama=wss://..] [bhk=wss://..]
//
// Endpoints are read from the Fellows / polkadot-js lists unless given as arguments.

const { ApiPromise, WsProvider } = require("@polkadot/api");
const BridgeStatus = require("./site/bridge-status.js");

async function main() {
	// `bhk=wss://a,wss://b` -> { bhk: "wss://a,wss://b" }
	const custom = Object.fromEntries(
		process.argv.slice(2).map((arg) => [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)]),
	);
	const conns = await BridgeStatus.connect({ ApiPromise, WsProvider }, custom);
	try {
		const status = await BridgeStatus.collect(conns);
		console.log(JSON.stringify(status, null, 2));
	} finally {
		await BridgeStatus.disconnect(conns);
	}
}

main()
	.then(() => process.exit(0))
	.catch((e) => {
		console.error(e);
		process.exit(1);
	});
