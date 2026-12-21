// On-chain state of the Polkadot <> Kusama bridge: GRANDPA clients, parachain clients and message
// lanes at both BridgeHubs. Port of `node main status kusama-polkadot` from the bridge
// troubleshooting scripts.
//
// Runs both in the browser (`window.BridgeStatus`, used by index.html) and in node (`cli.js`).
// `@polkadot/api` is injected, so this file has no imports.

(function (root, factory) {
	if (typeof module === "object" && module.exports) {
		module.exports = factory();
	} else {
		root.BridgeStatus = factory();
	}
})(typeof self !== "undefined" ? self : this, function () {
	const RECENTLY_IMPORTED_DEPTH = 10;
	// A finality client further behind its source chain than this is highlighted red.
	const MAX_LAG_SECONDS = 10 * 60;
	// Giving up on connecting to a chain (it is retried on the next refresh) / on one card's queries.
	const CONNECT_TIMEOUT_MS = 30000;
	const QUERY_TIMEOUT_MS = 30000;

	const KUSAMA = {
		name: "Kusama",
		grandpaPalletName: "bridgePolkadotGrandpa",
		parachainsPalletName: "bridgePolkadotParachains",
		messagesPalletName: "bridgePolkadotMessages",
		avgBlocksInSession: 600,
		bridgedBridgeHubParaId: 1002,
		messagesLaneId: [0x00, 0x00, 0x00, 0x01],
	};

	const POLKADOT = {
		name: "Polkadot",
		grandpaPalletName: "bridgeKusamaGrandpa",
		parachainsPalletName: "bridgeKusamaParachains",
		messagesPalletName: "bridgeKusamaMessages",
		avgBlocksInSession: 2400,
		bridgedBridgeHubParaId: 1002,
		messagesLaneId: [0x00, 0x00, 0x00, 0x01],
	};

	// RPC endpoints are read from these lists when connecting (the first one that has the chain
	// wins), unless custom endpoints are given. `fallback` is used only if no list can be loaded.
	//
	// State is read at the best bridged headers: fine for pruned nodes (last ~256 blocks) while the
	// bridge is healthy, while reading further back (a stalled bridge) needs archive nodes.
	const FELLOWS_RPC = "https://raw.githubusercontent.com/polkadot-fellows/rpc-endpoints/main/rpc/";
	const POLKADOT_JS_RPC =
		"https://raw.githubusercontent.com/polkadot-js/apps/master/packages/apps-config/src/endpoints/";

	// `rpc/<chain>.json` of polkadot-fellows/rpc-endpoints: enabled endpoints
	const fellows = (chain) => ({
		name: "Fellows list",
		url: `${FELLOWS_RPC}${chain}.json`,
		parse: (text) =>
			JSON.parse(text)
				.filter((e) => !e.disabled)
				.map((e) => ({ name: e.name, url: e.rpc })),
	});

	// polkadot-js/apps endpoint config: the `Name: 'wss://..'` providers of the first
	// `providers: { .. }` block after `anchor`, skipping commented-out ones
	const polkadotJs = (file, anchor) => ({
		name: "polkadot-js apps",
		url: `${POLKADOT_JS_RPC}${file}`,
		parse: (text) => {
			const at = text.indexOf(anchor);
			const open = at < 0 ? -1 : text.indexOf("providers: {", at);
			if (open < 0) return [];
			return text
				.slice(open, text.indexOf("}", open))
				.split("\n")
				.filter((line) => !line.trim().startsWith("//"))
				.flatMap((line) => {
					const m = line.match(/^\s*'?([^':]+?)'?\s*:\s*'(wss:\/\/[^']+)'/);
					return m ? [{ name: m[1], url: m[2] }] : [];
				});
		},
	});

	// `label` is how the chain is shown, `side` its network (colors), `param` the name used for
	// custom endpoints (`?bhk=wss://..` on the page, `bhk=wss://..` in the CLI)
	const ENDPOINTS = [
		{
			key: "polkadot",
			label: "Polkadot",
			side: "polkadot",
			param: "polkadot",
			lists: [fellows("polkadot"), polkadotJs("productionRelayPolkadot.ts", "export const prodRelayPolkadot")],
			fallback: "wss://rpc-polkadot.luckyfriday.io",
		},
		{
			key: "polkadotBh",
			label: "BHP",
			side: "polkadot",
			param: "bhp",
			lists: [fellows("bridge-hub-polkadot"), polkadotJs("productionRelayPolkadot.ts", "paraId: 1002,")],
			fallback: "wss://rpc-bridge-hub-polkadot.luckyfriday.io",
		},
		{
			key: "kusama",
			label: "Kusama",
			side: "kusama",
			param: "kusama",
			lists: [fellows("kusama"), polkadotJs("productionRelayKusama.ts", "export const prodRelayKusama")],
			fallback: "wss://rpc-kusama.luckyfriday.io",
		},
		{
			key: "kusamaBh",
			label: "BHK",
			side: "kusama",
			param: "bhk",
			lists: [fellows("bridge-hub-kusama"), polkadotJs("productionRelayKusama.ts", "paraId: 1002,")],
			fallback: "wss://rpc-bridge-hub-kusama.luckyfriday.io",
		},
	];
	const endpoint = (key) => ENDPOINTS.find((e) => e.key === key);

	function shuffled(list) {
		const urls = [...list];
		for (let i = urls.length - 1; i > 0; --i) {
			const j = Math.floor(Math.random() * (i + 1));
			[urls[i], urls[j]] = [urls[j], urls[i]];
		}
		return urls;
	}

	// each list file is downloaded once (both relay and BridgeHub come from the same polkadot-js file)
	const downloads = new Map();
	function download(url) {
		if (!downloads.has(url)) {
			downloads.set(
				url,
				fetch(url)
					.then((r) => (r.ok ? r.text() : null))
					.catch(() => null),
			);
		}
		return downloads.get(url);
	}

	// endpoints of `e` (custom, else from the first list that has them, else the fallback),
	// shuffled to spread visitors across providers, and where they came from
	// `{ source, endpoints: [{ name, url }] }` from the first of `e.lists` that has the chain,
	// null if none can be loaded
	async function listedEndpoints(e) {
		for (const list of e.lists) {
			const text = await download(list.url);
			let endpoints = [];
			try {
				endpoints = text ? list.parse(text) : [];
			} catch (err) {
				endpoints = [];
			}
			if (endpoints.length) {
				return { source: list.name, endpoints };
			}
		}
		return null;
	}

	async function endpointsOf(e, custom) {
		if (custom.length) {
			return { urls: custom, source: "custom" };
		}
		const listed = await listedEndpoints(e);
		if (listed) {
			const urls = listed.endpoints.map((x) => x.url);
			return { urls: shuffled(urls), source: `${listed.source}, ${urls.length} endpoints` };
		}
		return { urls: [e.fallback], source: "fallback, lists unavailable" };
	}

	// `"wss://a, wss://b"` -> `["wss://a", "wss://b"]`
	const splitUrls = (value) =>
		String(value || "")
			.split(/[\s,]+/)
			.filter(Boolean);

	// rejects with `message` if `promise` doesn't settle within `ms`
	function withTimeout(promise, ms, message) {
		let timer;
		return Promise.race([
			promise,
			new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(message)), ms))),
		]).finally(() => clearTimeout(timer));
	}

	const errorMessage = (e) => String((e && e.message) || e);

	// ---------------------------------------------------------------------------------------------
	// Connections
	// ---------------------------------------------------------------------------------------------

	// Connects every chain of `ENDPOINTS` that isn't connected in `conns` yet, each on its own: a
	// chain that doesn't answer within `CONNECT_TIMEOUT_MS` is left out (`api: null`, with the
	// error) and retried by the next call. Returns `{ [key]: { api, provider, source, error } }`.
	//
	// `custom`: `{ [param]: "wss://a, wss://b" }`, e.g. from the page URL or the CLI arguments.
	async function connect({ ApiPromise, WsProvider }, custom = {}, conns = {}) {
		const entries = await Promise.all(
			ENDPOINTS.map(async (e) => {
				if (conns[e.key] && conns[e.key].api) {
					return [e.key, conns[e.key]];
				}
				const { urls, source } = await endpointsOf(e, splitUrls(custom[e.param]));
				const provider = new WsProvider(urls);
				const creating = ApiPromise.create({ provider, noInitWarn: true });
				try {
					const api = await withTimeout(creating, CONNECT_TIMEOUT_MS, "connection timed out");
					return [e.key, { api, provider, source, urls, error: null }];
				} catch (err) {
					// stop the provider's reconnect attempts, and a late connection
					creating.then((api) => api.disconnect()).catch(() => {});
					provider.disconnect().catch(() => {});
					return [e.key, { api: null, provider, source, urls, error: errorMessage(err) }];
				}
			}),
		);
		return Object.fromEntries(entries);
	}

	async function disconnect(conns) {
		await Promise.all(Object.values(conns).map((c) => c.api && c.api.disconnect()));
	}

	// ---------------------------------------------------------------------------------------------
	// Queries
	// ---------------------------------------------------------------------------------------------

	// `Option<T>` -> T | null; plain values pass through
	function opt(value) {
		if (value && typeof value.isNone === "boolean") {
			return value.isNone ? null : value.unwrap();
		}
		return value;
	}

	// `promise`, or null if it fails (e.g. a header unknown to the node)
	const orNull = (promise) => promise.catch(() => null);

	// `api.query[name]` / `api.consts[name]` of a bridge pallet; a clear error if the chain lacks it
	// (e.g. a custom endpoint of the wrong chain)
	function bridgePallet(api, name, key) {
		if (!api.query[name]) {
			throw new Error(`no ${name} pallet at the ${endpoint(key).label} endpoint (wrong chain?)`);
		}
		return { query: api.query[name], consts: api.consts[name] };
	}

	// ring buffer positions of the `RECENTLY_IMPORTED_DEPTH` most recent entries before `pointer`
	function recentPositions(pointer, ringSize) {
		const count = Math.min(RECENTLY_IMPORTED_DEPTH, ringSize);
		return Array.from({ length: count }, (_, i) => (((pointer - 1 - i) % ringSize) + ringSize) % ringSize);
	}

	// seconds between the source chain's best block and the block `atHash`, from the on-chain
	// timestamps (`timestamp.now`, in ms); null if `atHash` is unknown to the node
	async function lagSeconds(sourceApi, atHash) {
		const [best, at] = await Promise.all([
			sourceApi.query.timestamp.now(),
			orNull(sourceApi.at(atHash).then((api) => api.query.timestamp.now())),
		]);
		return at ? Math.max(0, Math.round((best.toNumber() - at.toNumber()) / 1000)) : null;
	}

	// Runs one card's queries over the chains `keys`, turning a missing connection, a failure or a
	// timeout into an `{ title, error }` card instead of failing the whole refresh.
	async function card(title, conns, keys, fn) {
		const missing = keys.filter((key) => !conns[key].api).map((key) => endpoint(key).label);
		if (missing.length) {
			return { title, error: `not connected: ${missing.join(", ")}` };
		}
		try {
			return await withTimeout(
				fn(...keys.map((key) => conns[key].api)),
				QUERY_TIMEOUT_MS,
				"queries timed out",
			);
		} catch (e) {
			return { title, error: errorMessage(e) };
		}
	}

	// state of the on-chain GRANDPA client of the `sourceRelay` chain at `target`
	function grandpaClientStatus(conns, sourceRelay, target, cfg) {
		const title = `GRANDPA client of ${endpoint(sourceRelay).label} at ${endpoint(target).label}`;
		return card(title, conns, [sourceRelay, target], async (sourceRelayApi, targetApi) => {
			const { query: pallet, consts } = bridgePallet(targetApi, cfg.grandpaPalletName, target);
			const best = opt(await pallet.bestFinalized());
			if (!best) {
				return { title, initialized: false };
			}

			const bestNumber = best[0].toNumber();
			const bestHash = best[1].toHex();
			const [actualHashRaw, sourceHeader, authoritySet, bestSetIdAtSource, pointer] =
				await Promise.all([
					sourceRelayApi.rpc.chain.getBlockHash(bestNumber),
					sourceRelayApi.rpc.chain.getHeader(),
					pallet.currentAuthoritySet(),
					sourceRelayApi.query.grandpa.currentSetId(),
					pallet.importedHashesPointer(),
				]);
			const actualHash = actualHashRaw.toHex();
			const sourceBest = sourceHeader.number.toNumber();
			const missing = sourceBest - bestNumber;
			const setIdAtTarget = authoritySet.setId.toNumber();
			// the header may be unknown to the source node (e.g. a fork): still report the mismatch
			const [setIdAtSourceAtBest, lagSecs] = await Promise.all([
				orNull(
					sourceRelayApi
						.at(actualHash)
						.then((api) => api.query.grandpa.currentSetId())
						.then((id) => id.toNumber()),
				),
				lagSeconds(sourceRelayApi, actualHash),
			]);

			const ringSize = consts.headersToKeep.toNumber();
			const recent = await Promise.all(
				recentPositions(pointer.toNumber(), ringSize).map(async (pos) => {
					const hash = opt(await pallet.importedHashes(pos));
					if (!hash) return null;
					const header = opt(await pallet.importedHeaders(hash));
					return { number: header ? header.number.toNumber() : null, hash: hash.toHex() };
				}),
			);

			return {
				title,
				initialized: true,
				bestNumber,
				sourceBest,
				missing,
				missingSessions: Math.round(missing / cfg.avgBlocksInSession),
				lagSeconds: lagSecs,
				bestHash,
				actualHash,
				hashMatch: bestHash === actualHash,
				setIdAtTarget,
				setIdAtSourceAtBest,
				bestSetIdAtSource: bestSetIdAtSource.toNumber(),
				setIdMatch: setIdAtTarget === setIdAtSourceAtBest,
				recent: recent.filter(Boolean),
			};
		});
	}

	// state of the on-chain parachain (bridged BridgeHub) client of `sourcePara` at `target`
	function parachainClientStatus(conns, sourceRelay, sourcePara, target, cfg) {
		const title = `Parachain client of ${endpoint(sourcePara).label} at ${endpoint(target).label}`;
		return card(
			title,
			conns,
			[sourceRelay, sourcePara, target],
			async (sourceRelayApi, sourceParaApi, targetApi) => {
				const { query: pallet, consts } = bridgePallet(targetApi, cfg.parachainsPalletName, target);
				const paraId = cfg.bridgedBridgeHubParaId;

				const info = opt(await pallet.parasInfo(paraId));
				if (!info) {
					return { title, initialized: false };
				}

				const bestHash = info.bestHeadHash.headHash.toHex();
				const atRelayBlock = info.bestHeadHash.atRelayBlockNumber.toNumber();
				// the head may be unknown to the source node (e.g. a fork): still report the mismatch
				const [relayHash, bestHeader, sourceHeader, lagSecs] = await Promise.all([
					sourceRelayApi.rpc.chain.getBlockHash(atRelayBlock),
					orNull(sourceParaApi.rpc.chain.getHeader(bestHash)),
					sourceParaApi.rpc.chain.getHeader(),
					lagSeconds(sourceParaApi, bestHash),
				]);
				const headAtRelay = opt(
					await orNull(sourceRelayApi.at(relayHash).then((api) => api.query.paras.heads(paraId))),
				);
				// `registry.hash` is blake2-256, the parachain header hash
				const actualHash = headAtRelay ? sourceRelayApi.registry.hash(headAtRelay).toHex() : null;
				const bestNumber = bestHeader ? bestHeader.number.toNumber() : null;
				const sourceBest = sourceHeader.number.toNumber();

				const ringSize = (consts.headsToKeep || consts.headersToKeep).toNumber();
				const recent = await Promise.all(
					recentPositions(info.nextImportedHashPosition.toNumber(), ringSize).map(async (pos) => {
						const hash = opt(await pallet.importedParaHashes(paraId, pos));
						if (!hash) return null;
						const header = await orNull(sourceParaApi.rpc.chain.getHeader(hash));
						return {
							number: header ? header.number.toNumber() : null,
							hash: hash.toHex(),
							bytes: header ? header.encodedLength : null,
						};
					}),
				);

				return {
					title,
					initialized: true,
					atRelayBlock,
					bestNumber,
					sourceBest,
					missing: bestNumber === null ? null : sourceBest - bestNumber,
					lagSeconds: lagSecs,
					bestHash,
					actualHash,
					hashMatch: bestHash === actualHash,
					recent: recent.filter(Boolean),
				};
			},
		);
	}

	// message counters of an outbound lane (`OutboundLaneData`): queued and confirmed messages
	const outboundCounters = (outbound) => ({
		sent: outbound.latestGeneratedNonce.toNumber(),
		confirmed: outbound.latestReceivedNonce.toNumber(),
	});

	// messages received by an inbound lane (`InboundLaneData`)
	function deliveredOf(inbound) {
		const relayers = inbound.relayers;
		return relayers.length === 0
			? inbound.lastConfirmedNonce.toNumber()
			: relayers[relayers.length - 1].messages.end.toNumber();
	}

	// state of the message lane from `source` to `target`
	function messageLaneStatus(conns, source, target, sourceCfg, targetCfg) {
		const title = `Messages from ${endpoint(source).label} to ${endpoint(target).label}`;
		return card(title, conns, [source, target], async (sourceApi, targetApi) => {
			const outboundLanes = bridgePallet(sourceApi, sourceCfg.messagesPalletName, source).query.outboundLanes;
			const inboundLanes = bridgePallet(targetApi, targetCfg.messagesPalletName, target).query.inboundLanes;
			const [outboundRaw, inboundRaw] = await Promise.all([
				outboundLanes(sourceCfg.messagesLaneId),
				inboundLanes(targetCfg.messagesLaneId),
			]);
			const outbound = opt(outboundRaw);
			const inbound = opt(inboundRaw);
			if (!outbound || !inbound) {
				return { title, initialized: false };
			}

			const { sent, confirmed } = outboundCounters(outbound);
			const delivered = deliveredOf(inbound);

			return {
				title,
				initialized: true,
				sent,
				delivered,
				confirmed,
				undelivered: Math.max(0, sent - delivered),
				pendingConfirmation: Math.max(0, delivered - confirmed),
				laneState: outbound.state ? outbound.state.toString() : null,
			};
		});
	}

	// Everything needed to relay one direction: the message lane from the source to the target
	// BridgeHub, and the GRANDPA + parachain clients of the source at the target BridgeHub.
	async function directionStatus(conns, sourceRelay, sourceBh, targetBh, sourceCfg, targetCfg) {
		const [messages, grandpa, parachain] = await Promise.all([
			messageLaneStatus(conns, sourceBh, targetBh, sourceCfg, targetCfg),
			grandpaClientStatus(conns, sourceRelay, targetBh, targetCfg),
			parachainClientStatus(conns, sourceRelay, sourceBh, targetBh, targetCfg),
		]);
		return {
			from: sourceCfg.name,
			to: targetCfg.name,
			source: endpoint(sourceBh),
			target: endpoint(targetBh),
			messages,
			grandpa,
			parachain,
		};
	}

	async function collect(conns) {
		return {
			endpoints: ENDPOINTS.map((e) => {
				const c = conns[e.key];
				return {
					label: e.label,
					url: c.provider.endpoint,
					source: c.source,
					specVersion: c.api ? c.api.runtimeVersion.specVersion.toNumber() : null,
					genesisHash: c.api ? c.api.genesisHash.toHex() : null,
					connected: Boolean(c.api && c.api.isConnected),
					error: c.error,
				};
			}),
			directions: await Promise.all([
				directionStatus(conns, "kusama", "kusamaBh", "polkadotBh", KUSAMA, POLKADOT),
				directionStatus(conns, "polkadot", "polkadotBh", "kusamaBh", POLKADOT, KUSAMA),
			]),
		};
	}

	// ---------------------------------------------------------------------------------------------
	// Message counters history, read from the chain
	// ---------------------------------------------------------------------------------------------

	const HOUR_MS = 60 * 60 * 1000;
	// what the charts show: the last hours, one bar each, and the last days
	const CHART_HOURS = 24;
	const HISTORY_DAYS = 14;
	const COUNTERS = ["sent", "delivered", "confirmed"];
	const noMessages = () => Object.fromEntries(COUNTERS.map((c) => [c, 0]));
	// a first guess for finding blocks by time (BridgeHubs produce a block every ~12s)
	const AVG_BLOCK_MS = 12000;
	// reading the history of one chain: giving up (what was read is kept), retrying after a failure
	const HISTORY_TIMEOUT_MS = 120000;
	// the history is read in parallel over up to this many endpoints of a chain (the connected one
	// and others of its list), with this many lookups at a time each; an endpoint that doesn't answer
	// a request in time (e.g. not an archive node) is left to the others
	const HISTORY_ENDPOINTS = 4;
	const LOOKUPS_PER_ENDPOINT = 2;
	const HISTORY_REQUEST_TIMEOUT_MS = 15000;
	// `twox128("Timestamp") ++ twox128("Now")`
	const TIMESTAMP_NOW_KEY = "0xf0c365c3cf59d671eb72da0e7a4113c49f1f0515f462cdcf84e0f1d6045dfcbb";
	const HISTORY_RETRY_MS = 5 * 60 * 1000;
	// counters at blocks this much older than the best one don't change (BridgeHub blocks are final
	// within a minute or so): newer ones are read again on every refresh until then
	const SETTLED_MS = 5 * 60 * 1000;
	// the BridgeHubs whose lanes are charted, with their config (pallet and lane names)
	const HISTORY_CHAINS = [
		["kusamaBh", { ...KUSAMA, bridgeHub: "kusamaBh" }],
		["polkadotBh", { ...POLKADOT, bridgeHub: "polkadotBh" }],
	];

	// The hours and days charted at `now` (ms): `{ hours, days }`, `[{ t, end }]` each, the current
	// one last, by clock hour / calendar day in local time (days are not always 24 hours).
	function chartBuckets(now) {
		const thisHour = new Date(now).setMinutes(0, 0, 0);
		const hours = Array.from({ length: CHART_HOURS }, (_, i) => {
			const t = thisHour - (CHART_HOURS - 1 - i) * HOUR_MS;
			return { t, end: t + HOUR_MS };
		});
		const day = (back) => {
			const date = new Date(now);
			date.setHours(0, 0, 0, 0);
			date.setDate(date.getDate() - back);
			return date.getTime();
		};
		const days = Array.from({ length: HISTORY_DAYS }, (_, i) => {
			const back = HISTORY_DAYS - 1 - i;
			return { t: day(back), end: day(back - 1) };
		});
		return { hours, days };
	}

	// the past times the charts need the lane counters at (bucket starts and ends), latest first;
	// the current buckets end at the live counters
	function historyTimes(now) {
		const { hours, days } = chartBuckets(now);
		const times = new Set([...hours, ...days].flatMap((b) => [b.t, b.end]).filter((t) => t < now));
		return [...times].sort((a, b) => b - a);
	}

	// The block at time `t` (ms): the last one with `timestamp.now` <= t, as `{ n, t, hash }`. Found
	// by interpolating between the closest blocks already looked up in `probes` (bisecting when that
	// is slow), which `probe(n)` adds to; `probes` starts with the best block and is shared by the
	// lookups running in parallel.
	async function blockAt(probe, t, probes) {
		for (let step = 0; step < 64; ++step) {
			let lo = null,
				hi = null;
			for (const p of probes) {
				if (p.t <= t && (!lo || p.n > lo.n)) lo = p;
				if (p.t > t && (!hi || p.n < hi.n)) hi = p;
			}
			if (lo && (!hi || hi.n - lo.n <= 1)) return lo;
			let n;
			if (!lo) {
				// nothing at or before `t` looked up yet: step back by the block time, a bit too far
				n = Math.max(1, hi.n - Math.ceil(((hi.t - t) / AVG_BLOCK_MS) * 1.1) - 1);
			} else if (step < 6) {
				n = lo.n + Math.round(((t - lo.t) / (hi.t - lo.t)) * (hi.n - lo.n));
			} else {
				n = Math.floor((lo.n + hi.n) / 2);
			}
			if (lo) n = Math.min(hi.n - 1, Math.max(lo.n + 1, n));
			await probe(n);
		}
		throw new Error(`no block found at ${new Date(t).toISOString()}`);
	}

	// Reads the lanes of the chain of `cfg` with plain storage requests, so over any endpoint without
	// its metadata: their storage keys, and decoding with the connected `api` (the lane types don't
	// change between runtime versions).
	function laneReader(api, cfg) {
		const pallet = bridgePallet(api, cfg.messagesPalletName, cfg.bridgeHub).query;
		// a storage value (SCALE, as hex) as `type`; a hex string itself would be read as a number
		const decode = (type, hex) =>
			api.createType(type, Uint8Array.from(hex.slice(2).match(/../g) || [], (b) => parseInt(b, 16)));
		const lane = (entry, counters) => {
			const type = api.registry.createLookupType(entry.creator.meta.type.asMap.value);
			return {
				key: entry.key(cfg.messagesLaneId),
				decode: (hex) => (hex ? counters(decode(type, hex)) : null),
			};
		};
		return {
			outbound: lane(pallet.outboundLanes, outboundCounters),
			inbound: lane(pallet.inboundLanes, deliveredOf),
			timestamp: (hex) => decode("u64", hex).toNumber(),
		};
	}

	// The message counters at time `t` over `send` (a JSON-RPC request): `{ n, sent, confirmed }` of
	// the chain's outbound lane and `delivered` of its inbound lane (null where the lane doesn't
	// exist), at block `n`.
	async function countersAt(send, lanes, t, probes) {
		const probe = async (n) => {
			const hash = await send("chain_getBlockHash", [n]);
			if (!hash) throw new Error(`no block ${n}`);
			const time = lanes.timestamp(await send("state_getStorage", [TIMESTAMP_NOW_KEY, hash]));
			probes.push({ n, t: time, hash });
		};
		const block = await blockAt(probe, t, probes);
		const [outbound, delivered] = await Promise.all([
			send("state_getStorage", [lanes.outbound.key, block.hash]).then(lanes.outbound.decode),
			send("state_getStorage", [lanes.inbound.key, block.hash]).then(lanes.inbound.decode),
		]);
		return { n: block.n, ...(outbound || { sent: null, confirmed: null }), delivered };
	}

	// More endpoints of the chain of `conn` for reading its history: up to `HISTORY_ENDPOINTS - 1`
	// of its other urls that answer and serve the chain of `genesis`, as `{ url, provider }`.
	async function moreEndpoints(WsProvider, conn, genesis) {
		const others = (conn.urls || []).filter((u) => u !== conn.provider.endpoint);
		const opened = await Promise.all(
			shuffled(others)
				.slice(0, HISTORY_ENDPOINTS - 1)
				.map(async (url) => {
					const provider = new WsProvider(url, false);
					try {
						const genesisAt = provider
							.connect()
							.then(() => provider.isReady)
							.then(() => provider.send("chain_getBlockHash", [0]));
						if ((await withTimeout(genesisAt, HISTORY_REQUEST_TIMEOUT_MS, "")) === genesis) {
							return { url, provider };
						}
					} catch (e) {
						// left out
					}
					provider.disconnect().catch(() => {});
					return null;
				}),
		);
		return opened.filter(Boolean);
	}

	// Reads the counters of the chain of `cfg` at the times `missing` into `points` (`{ [t]: counters }`),
	// with `settled` set when they won't change any more (`SETTLED_MS`): in parallel, over the
	// connected endpoint of `conn` and, with `WsProvider`, more of its list. Stops early when
	// `isStopped()` (timed out).
	async function readHistory(WsProvider, conn, cfg, missing, points, isStopped) {
		const { api } = conn;
		const lanes = laneReader(api, cfg);
		const best = await api.rpc.chain.getHeader();
		const hash = best.hash.toHex();
		const now = (await api.query.timestamp.now.at(hash)).toNumber();
		const probes = [{ n: best.number.toNumber(), t: now, hash }];

		const more = WsProvider ? await moreEndpoints(WsProvider, conn, api.genesisHash.toHex()) : [];
		const endpoints = [{ url: conn.provider.endpoint, provider: conn.provider }, ...more];
		const queue = [...missing];
		let lastError = null;
		// takes the next time from `queue` until it's empty; on a failure, gives the time back and
		// leaves the endpoint to the others
		const lookups = async ({ url, provider }) => {
			const send = (method, params) =>
				withTimeout(provider.send(method, params), HISTORY_REQUEST_TIMEOUT_MS, `no answer from ${url}`);
			while (queue.length && !isStopped()) {
				const t = queue.shift();
				try {
					points[t] = { ...(await countersAt(send, lanes, t, probes)), settled: now - t >= SETTLED_MS };
				} catch (e) {
					queue.push(t);
					lastError = e;
					return;
				}
			}
		};
		try {
			await Promise.all(endpoints.flatMap((e) => Array.from({ length: LOOKUPS_PER_ENDPOINT }, () => lookups(e))));
		} finally {
			for (const e of more) e.provider.disconnect().catch(() => {});
		}
		if (queue.length && lastError) throw lastError;
	}

	// Reads the lane counters at the past times the charts need at `now` (`historyTimes`) that
	// `cache` doesn't have yet, per BridgeHub: `cache` is `{ [genesis hash]: { [t]: counters } }`,
	// kept by the page (in `localStorage`), so past hours and days are read once; times no longer
	// charted are dropped. Old state needs an archive endpoint: a chain whose history fails is
	// recorded in `failures` (`{ [genesis hash]: { at, error } }`) and retried after
	// `HISTORY_RETRY_MS`. Updates `cache` and `failures` in place. With `WsProvider` (of
	// `@polkadot/api`), the history is read over more endpoints of the chain's list too.
	async function fillHistory(conns, cache, now, failures = {}, WsProvider = null) {
		const times = historyTimes(now);
		await Promise.all(
			HISTORY_CHAINS.map(async ([key, cfg]) => {
				const conn = conns[key];
				if (!conn || !conn.api) return;
				const genesis = conn.api.genesisHash.toHex();
				const points = (cache[genesis] = cache[genesis] || {});
				for (const t of Object.keys(points)) {
					if (!times.includes(Number(t))) delete points[t];
				}
				// (points cached without `settled` are from when only settled ones were cached)
				const missing = times.filter((t) => !points[t] || points[t].settled === false);
				const failed = failures[genesis];
				if (!missing.length || (failed && now - failed.at < HISTORY_RETRY_MS)) return;
				let stopped = false;
				try {
					await withTimeout(
						readHistory(WsProvider, conn, cfg, missing, points, () => stopped),
						HISTORY_TIMEOUT_MS,
						"reading the history timed out",
					);
					delete failures[genesis];
				} catch (e) {
					failures[genesis] = { at: now, error: errorMessage(e) };
				} finally {
					stopped = true;
				}
			}),
		);
	}

	// What the charts show per direction of `status` (null for error / uninitialized lanes): the new
	// messages per hour / day from the counters in `cache` (see `fillHistory`) and, for the current
	// hour and day, the live ones. `{ lane, live, previous, hours, days, error }`:
	// - `hours` / `days`: `[{ t, end, known, sent, delivered, confirmed }]`, the current one last;
	//   `known` is false while the counters at its start or end aren't read yet;
	// - `live`: the counters now, to pass back in `previous` (`{ [lane]: live }`) on the next call,
	//   which gives `previous`: the new messages since then, `{ t, sent, delivered, confirmed }`;
	// - `error`: why the history of the lane's chains can't be read, if so.
	function messageActivity(status, cache, now, previous = {}, failures = {}) {
		const { hours, days } = chartBuckets(now);
		const genesis = (e) => status.endpoints.find((x) => x.label === e.label).genesisHash;
		return status.directions.map((d) => {
			const m = d.messages;
			if (!m.initialized) return null;
			const source = genesis(d.source);
			const target = genesis(d.target);
			// sent and confirmed are counted at the source BridgeHub, delivered at the target one
			const value = (c, t) => {
				if (t >= now) return m[c];
				const point = (cache[c === "delivered" ? target : source] || {})[t];
				return point && point[c] !== undefined ? point[c] : null;
			};
			const bucket = ({ t, end }) => {
				const b = { t, end, known: true, ...noMessages() };
				for (const c of COUNTERS) {
					const [from, to] = [value(c, t), value(c, end)];
					if (from === null || to === null) b.known = false;
					else b[c] = Math.max(0, to - from);
				}
				return b;
			};
			const lane = `${source}>${target}`;
			const live = { t: now, sent: m.sent, delivered: m.delivered, confirmed: m.confirmed };
			const before = previous[lane];
			const failed = [source, target].map((g) => failures[g]).find(Boolean);
			return {
				lane,
				live,
				previous: before
					? { t: before.t, ...Object.fromEntries(COUNTERS.map((c) => [c, Math.max(0, live[c] - before[c])])) }
					: null,
				hours: hours.map(bucket),
				days: days.map(bucket),
				error: failed ? failed.error : null,
			};
		});
	}

	// ---------------------------------------------------------------------------------------------
	// HTML rendering
	// ---------------------------------------------------------------------------------------------

	const esc = (s) =>
		String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
	const fmt = (n) => (n === null || n === undefined ? "?" : Number(n).toLocaleString("en-US"));
	const badge = (ok, okText = "MATCH", badText = "MISMATCH") =>
		`<span class="badge ${ok ? "ok" : "bad"}">${esc(ok ? okText : badText)}</span>`;
	const hash = (h) => `<code>${esc(h)}</code>`;
	const row = (label, value, help) =>
		`<tr><th${help ? ` title="${esc(help)}" class="help"` : ""}>${esc(label)}</th><td>${value}</td></tr>`;

	// 42 -> "42s", 754 -> "12m 34s", 7384 -> "2h 3m"
	function duration(secs) {
		const h = Math.floor(secs / 3600),
			m = Math.floor((secs % 3600) / 60),
			s = secs % 60;
		return h ? `${h}h ${m}m` : m ? `${m}m ${s}s` : `${s}s`;
	}

	// "+2 sent, +1 received", "no new messages"
	const newMessages = (d) =>
		[
			[d.sent, "sent"],
			[d.delivered, "received"],
			[d.confirmed, "confirmed"],
		]
			.filter(([n]) => n)
			.map(([n, what]) => `+${fmt(n)} ${what}`)
			.join(", ") || "no new messages";

	// Bar chart of the messages sent per bucket (hour, day) of `chart.buckets`. The received and
	// confirmed ones of a bucket are in its tooltip, and all three in the totals below the chart.
	// Buckets whose counters aren't read yet are hatched, or replaced by a loader while `loading`.
	function renderChart(chart, d, loading) {
		const { buckets } = chart;
		const max = Math.max(1, ...buckets.map((b) => b.sent));
		const bars = buckets
			.map((b) => {
				const bar = b.sent ? `<span>${fmt(b.sent)}</span><i style="--share:${b.sent / max}"></i>` : "";
				const title = `${chart.name(b)}: ${b.known ? newMessages(b) : "not read yet"}`;
				return `<div class="bucket${b.known ? "" : " untracked"}" title="${esc(title)}">${bar}</div>`;
			})
			.join("");
		const ticks = buckets
			.filter((_, i) => i % chart.tickEvery === 0)
			.map((b) => `<span style="grid-column: span ${chart.tickEvery}">${esc(chart.tick(b))}</span>`)
			.join("");
		const total = noMessages();
		for (const b of buckets) {
			for (const c of COUNTERS) total[c] += b[c];
		}
		const complete = buckets.every((b) => b.known);
		const title = `<div class="activity-title">Messages sent from ${esc(d.source.label)} ${esc(chart.per)}`;
		if (loading && !complete) {
			return `${title}</div>
<div class="buckets loading ${d.source.side}"><i class="spinner"></i>Reading the history from the chain…</div>`;
		}
		return `${title}${complete ? "" : ' <span class="dim">(hatched: not read yet)</span>'}</div>
<div class="buckets ${d.source.side}">${bars}</div>
<div class="ticks dim${chart.now || chart.tickEvery > 1 ? "" : " centered"}">${ticks}${chart.now ? `<span class="now">${esc(chart.now)}</span>` : ""}</div>
<p>${esc(chart.period)}${complete ? "" : " (so far read)"}: <b>${esc(newMessages(total))}</b></p>`;
	}

	// new messages of `messageActivity` (none in the CLI): since the previous refresh, per hour and
	// per day
	function renderActivity(activity, d) {
		if (!activity) return "";
		const { live, previous, hours, days, error, loading } = activity;
		const clock = (t) => new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
		const date = (t, month) => new Date(t).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month });
		const ago = (t) => `${duration(Math.round((live.t - t) / 1000))} ago`;
		const help = `Read from the chain: the lane counters at the start and end of each hour and day (state older than ~256 blocks needs an archive endpoint). Past hours and days are read once and kept in this browser.`;
		const sincePrevious = previous
			? `Since the previous refresh (${ago(previous.t)}): <b>${esc(newMessages(previous))}</b>`
			: "No earlier refresh to compare with yet";
		const failed = error ? `<p class="dim">History not available: ${esc(error)}; retrying in a few minutes.</p>` : "";
		return `<div class="activity">
<p><span title="${esc(help)}" class="help">New messages</span>. ${sincePrevious}</p>${failed}
${renderChart({ buckets: days, per: "per day", period: `Last ${HISTORY_DAYS} days`, name: (b) => date(b.t, "short"), tick: (b) => date(b.t), tickEvery: 2 }, d, loading)}
${renderChart({ buckets: hours, per: "per hour", period: `Last ${CHART_HOURS} hours`, name: (b) => `${clock(b.t)}–${clock(b.end)}`, tick: (b) => clock(b.t), tickEvery: 6, now: "now" }, d, loading)}
</div>`;
	}

	// green/red badge "<text>, 3m 12s behind"; red when unknown
	function lagBadge(s, text) {
		const known = s.lagSeconds !== null;
		const label = `${text}, ${known ? `${duration(s.lagSeconds)} behind` : "lag unknown"}`;
		return badge(known && s.lagSeconds <= MAX_LAG_SECONDS, label, label);
	}
	const LAG_HELP = `Red when more than ${MAX_LAG_SECONDS / 60} minutes behind the source chain (by on-chain timestamps).`;

	const mismatch = (s) => (s.hashMatch ? "" : `<br>actual: ${s.actualHash ? hash(s.actualHash) : "unknown"}`);

	function recentList(recent) {
		if (!recent.length) return "";
		const items = recent
			.map(
				(r) =>
					`<li>${fmt(r.number)}: ${hash(r.hash)}${r.bytes ? ` <span class="dim">(${r.bytes} bytes)</span>` : ""}</li>`,
			)
			.join("");
		return `<details><summary>Recently imported headers</summary><ul class="recent">${items}</ul></details>`;
	}

	// chain label: "at BHP · runtime 2006000", colored by network
	function chip(e, endpoints) {
		const version = endpoints.find((x) => x.label === e.label).specVersion;
		return `<span class="chip ${e.side}">at <b>${esc(e.label)}</b>${version ? ` · runtime ${version}` : ""}</span>`;
	}

	// direction label for message lanes: "BHK → BHP"
	const laneChip = (d) =>
		`<span class="chip ${d.source.side}"><b>${esc(d.source.label)}</b></span> → <span class="chip ${d.target.side}"><b>${esc(d.target.label)}</b></span>`;

	// a card of direction `d`, colored by the chain its state is read from (the target BridgeHub)
	function renderCard(s, d, chips, body) {
		if (s.error) {
			body = `<p>${badge(false, "", "ERROR")} <code>${esc(s.error)}</code></p>`;
		} else if (!s.initialized) {
			body = `<p>${badge(false, "", "UNINITIALIZED")}</p>`;
		} else {
			body = body();
		}
		return `<section class="card side-${d.target.side}"><h3>${esc(s.title)}</h3><div class="chips">${chips}</div>${body}</section>`;
	}

	const renderGrandpa = (s, d, eps) =>
		renderCard(
			s,
			d,
			chip(d.target, eps),
			() => `<table>
${row("Best header", `${fmt(s.bestNumber)} of ${fmt(s.sourceBest)}`)}
${row("Lag", lagBadge(s, `missing ${fmt(s.missing)} headers, ~${s.missingSessions} sessions`), LAG_HELP)}
${row("Best header hash", `${hash(s.bestHash)} ${badge(s.hashMatch)}${mismatch(s)}`)}
${row("Authority set id", `${s.setIdAtTarget} of ${s.bestSetIdAtSource} ${badge(s.setIdMatch)}${s.setIdMatch ? "" : ` <span class="dim">(actual at best header: ${fmt(s.setIdAtSourceAtBest)})</span>`}`)}
</table>${recentList(s.recent)}`,
		);

	const renderParachain = (s, d, eps) =>
		renderCard(
			s,
			d,
			chip(d.target, eps),
			() => `<table>
${row("Best header", `${fmt(s.bestNumber)} of ${fmt(s.sourceBest)} <span class="dim">(at relay block ${fmt(s.atRelayBlock)})</span>`)}
${row("Lag", lagBadge(s, `missing ${fmt(s.missing)} headers`), LAG_HELP)}
${row("Best header hash", `${hash(s.bestHash)} ${badge(s.hashMatch)}${mismatch(s)}`)}
</table>${recentList(s.recent)}`,
		);

	const renderMessages = (s, d, activity) => {
		const src = d.source.label;
		const dst = d.target.label;
		return renderCard(
			s,
			d,
			laneChip(d),
			() => `<table>
${row(`Sent from ${src} (total)`, fmt(s.sent), `Messages ever queued on the outbound lane at ${src} (latest generated nonce).`)}
${row(`Received at ${dst}`, `${fmt(s.delivered)} ${badge(s.undelivered === 0, "ALL DELIVERED", `${fmt(s.undelivered)} UNDELIVERED`)}`, `Messages relayed to and accepted by the inbound lane at ${dst}.`)}
${row(`Delivery confirmed back at ${src}`, fmt(s.confirmed), `Messages whose delivery proof was relayed back to ${src} (latest received nonce); relayer rewards are registered at this point.`)}
${row(`Awaiting confirmation at ${src}`, fmt(s.pendingConfirmation), `Received at ${dst}, but the delivery proof has not reached ${src} yet.`)}
${s.laneState ? row(`Outbound lane state at ${src}`, esc(s.laneState)) : ""}
</table>${renderActivity(activity, d)}`,
		);
	};

	function renderEndpoints(endpoints) {
		const rows = endpoints
			.map(
				(e) =>
					`<tr><th>${esc(e.label)}</th><td><code>${esc(e.url)}</code>${e.source ? ` <span class="dim">(${esc(e.source)})</span>` : ""}${e.error ? `<br><span class="dim">${esc(e.error)}, retrying on the next refresh</span>` : ""}</td><td>${e.specVersion ? `<span class="dim">runtime</span> <b>${e.specVersion}</b>` : ""}</td><td>${badge(e.connected, "CONNECTED", "DISCONNECTED")}</td></tr>`,
			)
			.join("");
		return `<table class="endpoints">${rows}</table>`;
	}

	// one column: everything needed to deliver messages `from` -> `to`
	function renderDirection(d, eps, activity) {
		return `<div class="direction">
<h2 class="${d.target.side}">${esc(d.from)} → ${esc(d.to)}</h2>
<p class="dim">Outbound lane at <b>${esc(d.source.label)}</b>, inbound lane and finality state at <b>${esc(d.target.label)}</b>.</p>
${renderMessages(d.messages, d, activity)}
${renderGrandpa(d.grandpa, d, eps)}
${renderParachain(d.parachain, d, eps)}
</div>`;
	}

	// both direction columns; `activity`: per direction, what `messageActivity` returns (optional)
	const renderDirections = (status, activity = []) =>
		`<div class="directions">${status.directions.map((d, i) => renderDirection(d, status.endpoints, activity[i])).join("\n")}</div>`;

	return {
		ENDPOINTS,
		listedEndpoints,
		connect,
		disconnect,
		collect,
		fillHistory,
		messageActivity,
		renderEndpoints,
		renderDirections,
	};
});
