// On-chain state of the Polkadot <> Kusama bridge: GRANDPA clients, parachain clients and message
// lanes at both BridgeHubs. Port of `node main status kusama-polkadot` from the bridge
// troubleshooting scripts.
//
// Runs both in the browser (`window.BridgeStatus`, used by index.html) and in node (`cli.js`).
// `@polkadot/api` + `@polkadot/util-crypto` are injected, so this file has no imports.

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

	// Archive nodes are required: state is read at the (possibly old) best bridged headers.
	const KUSAMA = {
		name: "Kusama",
		endpoint: "wss://rpc-bridge-hub-kusama.luckyfriday.io",
		relayEndpoint: "wss://rpc-kusama.luckyfriday.io",
		grandpaPalletName: "bridgePolkadotGrandpa",
		parachainsPalletName: "bridgePolkadotParachains",
		messagesPalletName: "bridgePolkadotMessages",
		avgBlocksInSession: 600,
		bridgedBridgeHubParaId: 1002,
		messagesLaneId: [0x00, 0x00, 0x00, 0x01],
	};

	const POLKADOT = {
		name: "Polkadot",
		endpoint: "wss://rpc-bridge-hub-polkadot.luckyfriday.io",
		relayEndpoint: "wss://rpc-polkadot.luckyfriday.io",
		grandpaPalletName: "bridgeKusamaGrandpa",
		parachainsPalletName: "bridgeKusamaParachains",
		messagesPalletName: "bridgeKusamaMessages",
		avgBlocksInSession: 2400,
		bridgedBridgeHubParaId: 1002,
		messagesLaneId: [0x00, 0x00, 0x00, 0x01],
	};

	const ENDPOINTS = [
		{ key: "polkadot", label: "Polkadot", url: POLKADOT.relayEndpoint },
		{ key: "polkadotBh", label: "BHP", url: POLKADOT.endpoint },
		{ key: "kusama", label: "Kusama", url: KUSAMA.relayEndpoint },
		{ key: "kusamaBh", label: "BHK", url: KUSAMA.endpoint },
	];

	// seconds between the source chain's best block and the block the client is at, from the
	// on-chain timestamps (`timestamp.now`, in ms)
	async function lagSeconds(sourceApi, atHash) {
		const [best, at] = await Promise.all([
			sourceApi.query.timestamp.now(),
			sourceApi.at(atHash).then((api) => api.query.timestamp.now()),
		]);
		return Math.max(0, Math.round((best.toNumber() - at.toNumber()) / 1000));
	}

	const specName = (api) => api.runtimeVersion.specName.toString();

	// short display names: Polkadot, Kusama, BHP (BridgeHub Polkadot), BHK (BridgeHub Kusama)
	const DISPLAY_NAMES = {
		polkadot: "Polkadot",
		kusama: "Kusama",
		"bridge-hub-polkadot": "BHP",
		"bridge-hub-kusama": "BHK",
	};
	const chainName = (api) => DISPLAY_NAMES[specName(api)] || specName(api);

	// `Option<T>` -> T | null; plain values pass through
	function opt(value) {
		if (value && typeof value.isNone === "boolean") {
			return value.isNone ? null : value.unwrap();
		}
		return value;
	}

	// ring buffer positions of the `RECENTLY_IMPORTED_DEPTH` most recent entries before `pointer`
	function recentPositions(pointer, ringSize) {
		const count = Math.min(RECENTLY_IMPORTED_DEPTH, ringSize);
		return Array.from({ length: count }, (_, i) => (((pointer - 1 - i) % ringSize) + ringSize) % ringSize);
	}

	// run a collector, turning a failure into an `{ title, error }` card instead of failing everything
	async function guarded(title, fn) {
		try {
			return await fn();
		} catch (e) {
			return { title, error: String((e && e.message) || e) };
		}
	}

	// state of the on-chain GRANDPA client of `sourceRelayApi` chain at `targetApi`
	async function grandpaClientStatus(sourceRelayApi, targetApi, cfg) {
		const title = `GRANDPA client of ${chainName(sourceRelayApi)} at ${chainName(targetApi)}`;
		return guarded(title, async () => {
			const pallet = targetApi.query[cfg.grandpaPalletName];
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
			const sourceAtBest = await sourceRelayApi.at(actualHash);
			const [setIdAtSourceAtBestRaw, lagSecs] = await Promise.all([
				sourceAtBest.query.grandpa.currentSetId(),
				lagSeconds(sourceRelayApi, actualHash),
			]);
			const setIdAtSourceAtBest = setIdAtSourceAtBestRaw.toNumber();

			const ringSize = targetApi.consts[cfg.grandpaPalletName].headersToKeep.toNumber();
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

	// state of the on-chain parachain (bridged BridgeHub) client at `targetApi`
	async function parachainClientStatus(sourceRelayApi, sourceParaApi, targetApi, cfg, blake2AsHex) {
		const title = `Parachain client of ${chainName(sourceParaApi)} at ${chainName(targetApi)}`;
		return guarded(title, async () => {
			const pallet = targetApi.query[cfg.parachainsPalletName];
			const consts = targetApi.consts[cfg.parachainsPalletName];
			const paraId = cfg.bridgedBridgeHubParaId;

			const info = opt(await pallet.parasInfo(paraId));
			if (!info) {
				return { title, initialized: false };
			}

			const bestHash = info.bestHeadHash.headHash.toHex();
			const atRelayBlock = info.bestHeadHash.atRelayBlockNumber.toNumber();
			const [relayHash, bestHeader, sourceHeader] = await Promise.all([
				sourceRelayApi.rpc.chain.getBlockHash(atRelayBlock),
				sourceParaApi.rpc.chain.getHeader(bestHash),
				sourceParaApi.rpc.chain.getHeader(),
			]);
			const relayAt = await sourceRelayApi.at(relayHash);
			const [headAtRelayRaw, lagSecs] = await Promise.all([
				relayAt.query.paras.heads(paraId),
				lagSeconds(sourceParaApi, bestHash),
			]);
			const headAtRelay = opt(headAtRelayRaw);
			const actualHash = headAtRelay ? blake2AsHex(headAtRelay) : null;
			const bestNumber = bestHeader.number.toNumber();
			const sourceBest = sourceHeader.number.toNumber();

			const ringSize = (consts.headsToKeep || consts.headersToKeep).toNumber();
			const recent = await Promise.all(
				recentPositions(info.nextImportedHashPosition.toNumber(), ringSize).map(async (pos) => {
					const hash = opt(await pallet.importedParaHashes(paraId, pos));
					if (!hash) return null;
					const header = await sourceParaApi.rpc.chain.getHeader(hash).catch(() => null);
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
				missing: sourceBest - bestNumber,
				lagSeconds: lagSecs,
				bestHash,
				actualHash,
				hashMatch: bestHash === actualHash,
				recent: recent.filter(Boolean),
			};
		});
	}

	// state of the message lane from `sourceApi` to `targetApi`
	async function messageLaneStatus(sourceApi, targetApi, sourceCfg, targetCfg) {
		const title = `Messages from ${chainName(sourceApi)} to ${chainName(targetApi)}`;
		return guarded(title, async () => {
			const [outboundRaw, inboundRaw] = await Promise.all([
				sourceApi.query[sourceCfg.messagesPalletName].outboundLanes(sourceCfg.messagesLaneId),
				targetApi.query[targetCfg.messagesPalletName].inboundLanes(targetCfg.messagesLaneId),
			]);
			const outbound = opt(outboundRaw);
			const inbound = opt(inboundRaw);
			if (!outbound || !inbound) {
				return { title, initialized: false };
			}

			const sent = outbound.latestGeneratedNonce.toNumber();
			const confirmed = outbound.latestReceivedNonce.toNumber();
			const relayers = inbound.relayers;
			const delivered =
				relayers.length === 0
					? inbound.lastConfirmedNonce.toNumber()
					: relayers[relayers.length - 1].messages.end.toNumber();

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

	// Connects to all four chains. Connections are kept open and reused by `collect`.
	async function connect({ ApiPromise, WsProvider }) {
		const apis = await Promise.all(
			ENDPOINTS.map((e) => ApiPromise.create({ provider: new WsProvider(e.url), noInitWarn: true })),
		);
		return Object.fromEntries(ENDPOINTS.map((e, i) => [e.key, apis[i]]));
	}

	async function disconnect(apis) {
		await Promise.all(Object.values(apis).map((api) => api.disconnect()));
	}

	// Everything needed to relay one direction: the GRANDPA + parachain clients of the source
	// at the target BridgeHub, and the message lane from the source to the target BridgeHub.
	async function directionStatus(sourceRelay, sourceBh, targetBh, sourceCfg, targetCfg, blake2AsHex) {
		const [grandpa, parachain, messages] = await Promise.all([
			grandpaClientStatus(sourceRelay, targetBh, targetCfg),
			parachainClientStatus(sourceRelay, sourceBh, targetBh, targetCfg, blake2AsHex),
			messageLaneStatus(sourceBh, targetBh, sourceCfg, targetCfg),
		]);
		return {
			from: sourceCfg.name,
			to: targetCfg.name,
			source: chainName(sourceBh),
			target: chainName(targetBh),
			grandpa,
			parachain,
			messages,
		};
	}

	async function collect(apis, { blake2AsHex }) {
		const { kusama, kusamaBh, polkadot, polkadotBh } = apis;
		return {
			endpoints: ENDPOINTS.map((e) => ({
				label: e.label,
				url: e.url,
				specVersion: apis[e.key].runtimeVersion.specVersion.toNumber(),
				connected: apis[e.key].isConnected,
			})),
			directions: await Promise.all([
				directionStatus(kusama, kusamaBh, polkadotBh, KUSAMA, POLKADOT, blake2AsHex),
				directionStatus(polkadot, polkadotBh, kusamaBh, POLKADOT, KUSAMA, blake2AsHex),
			]),
		};
	}

	// -----------------------------------------------------------------------------------------
	// HTML rendering
	// -----------------------------------------------------------------------------------------

	const esc = (s) =>
		String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
	const fmt = (n) => (n === null || n === undefined ? "?" : Number(n).toLocaleString("en-US"));
	const badge = (ok, okText = "MATCH", badText = "MISMATCH") =>
		`<span class="badge ${ok ? "ok" : "bad"}">${esc(ok ? okText : badText)}</span>`;
	// green/red badge "<text>, 3m 12s behind"
	function lagBadge(s, text) {
		const label = `${text}, ${duration(s.lagSeconds)} behind`;
		return badge(s.lagSeconds <= MAX_LAG_SECONDS, label, label);
	}
	const LAG_HELP = `Red when more than ${MAX_LAG_SECONDS / 60} minutes behind the source chain (by on-chain timestamps).`;
	// 42 -> "42s", 754 -> "12m 34s", 7384 -> "2h 3m"
	function duration(secs) {
		const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60;
		return h ? `${h}h ${m}m` : m ? `${m}m ${s}s` : `${s}s`;
	}
	const hash = (h) => `<code>${esc(h)}</code>`;
	const row = (label, value, help) =>
		`<tr><th${help ? ` title="${esc(help)}" class="help"` : ""}>${esc(label)}</th><td>${value}</td></tr>`;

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

	// "Polkadot" | "BHP" -> "polkadot", "Kusama" | "BHK" -> "kusama"
	const sideOf = (label) => (label === "Polkadot" || label === "BHP" ? "polkadot" : "kusama");

	// chain label: "at BHP · runtime 2006000", colored by network
	function chip(label, endpoints) {
		const e = endpoints.find((e) => e.label === label);
		const version = e ? ` · runtime ${e.specVersion}` : "";
		return `<span class="chip ${sideOf(label)}">at <b>${esc(label)}</b>${esc(version)}</span>`;
	}

	// direction label for message lanes: "BHK → BHP"
	const laneChip = (d) =>
		`<span class="chip ${sideOf(d.source)}"><b>${esc(d.source)}</b></span> → <span class="chip ${sideOf(d.target)}"><b>${esc(d.target)}</b></span>`;

	// a card of direction `d`, colored by the chain its state is read from (the target BridgeHub)
	function card(s, d, chips, body) {
		if (s.error) {
			body = `<p>${badge(false, "", "ERROR")} <code>${esc(s.error)}</code></p>`;
		} else if (!s.initialized) {
			body = `<p>${badge(false, "", "UNINITIALIZED")}</p>`;
		} else {
			body = body();
		}
		return `<section class="card side-${sideOf(d.target)}"><h3>${esc(s.title)}</h3><div class="chips">${chips}</div>${body}</section>`;
	}

	const renderGrandpa = (s, d, eps) =>
		card(
			s,
			d,
			chip(d.target, eps),
			() => `<table>
${row("Best header", `${fmt(s.bestNumber)} of ${fmt(s.sourceBest)}`)}
${row("Lag", lagBadge(s, `missing ${fmt(s.missing)} headers, ~${s.missingSessions} sessions`), LAG_HELP)}
${row("Best header hash", `${hash(s.bestHash)} ${badge(s.hashMatch)}${s.hashMatch ? "" : `<br>actual: ${hash(s.actualHash)}`}`)}
${row("Authority set id", `${s.setIdAtTarget} of ${s.bestSetIdAtSource} ${badge(s.setIdMatch)}${s.setIdMatch ? "" : ` <span class="dim">(actual at best header: ${s.setIdAtSourceAtBest})</span>`}`)}
</table>${recentList(s.recent)}`,
		);

	const renderParachain = (s, d, eps) =>
		card(
			s,
			d,
			chip(d.target, eps),
			() => `<table>
${row("Best header", `${fmt(s.bestNumber)} of ${fmt(s.sourceBest)} <span class="dim">(at relay block ${fmt(s.atRelayBlock)})</span>`)}
${row("Lag", lagBadge(s, `missing ${fmt(s.missing)} headers`), LAG_HELP)}
${row("Best header hash", `${hash(s.bestHash)} ${badge(s.hashMatch)}${s.hashMatch ? "" : `<br>actual: ${hash(s.actualHash)}`}`)}
</table>${recentList(s.recent)}`,
		);

	const renderMessages = (s, d, eps) =>
		card(
			s,
			d,
			laneChip(d),
			() => `<table>
${row(`Sent from ${d.source} (total)`, fmt(s.sent), `Messages ever queued on the outbound lane at ${d.source} (latest generated nonce).`)}
${row(`Received at ${d.target}`, `${fmt(s.delivered)} ${badge(s.undelivered === 0, "ALL DELIVERED", `${fmt(s.undelivered)} UNDELIVERED`)}`, `Messages relayed to and accepted by the inbound lane at ${d.target}.`)}
${row(`Delivery confirmed back at ${d.source}`, fmt(s.confirmed), `Messages whose delivery proof was relayed back to ${d.source} (latest received nonce); relayer rewards are registered at this point.`)}
${row(`Awaiting confirmation at ${d.source}`, fmt(s.pendingConfirmation), `Received at ${d.target}, but the delivery proof has not reached ${d.source} yet.`)}
${s.laneState ? row(`Outbound lane state at ${d.source}`, esc(s.laneState)) : ""}
</table>`,
		);

	function renderEndpoints(endpoints) {
		const rows = endpoints
			.map(
				(e) =>
					`<tr><th>${esc(e.label)}</th><td><code>${esc(e.url)}</code></td><td><span class="dim">runtime</span> <b>${e.specVersion}</b></td><td>${badge(e.connected, "CONNECTED", "DISCONNECTED")}</td></tr>`,
			)
			.join("");
		return `<table class="endpoints">${rows}</table>`;
	}

	// inner HTML of the status body (everything below the header)
	function renderBody(status) {
		return `
<h2>Endpoints</h2>
<div class="card">${renderEndpoints(status.endpoints)}</div>

<div class="directions">${status.directions.map((d) => renderDirection(d, status.endpoints)).join("\n")}</div>`;
	}

	// one column: everything needed to deliver messages `from` -> `to`
	function renderDirection(d, eps) {
		return `<div class="direction">
<h2 class="${sideOf(d.to)}">${esc(d.from)} → ${esc(d.to)}</h2>
<p class="dim">Finality and inbound lane state at <b>${esc(d.target)}</b>, outbound lane at <b>${esc(d.source)}</b>.</p>
${renderGrandpa(d.grandpa, d, eps)}
${renderParachain(d.parachain, d, eps)}
${renderMessages(d.messages, d, eps)}
</div>`;
	}

	return { ENDPOINTS, connect, disconnect, collect, renderBody };
});
