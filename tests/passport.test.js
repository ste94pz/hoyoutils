const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { test } = require("node:test");
const { createHttpHarness } = require("./helpers/http.js");
const { signPassportBody } = require("../hoyolab-modules/passport-request.js");
const HoyoLab = require("../hoyolab-modules/template.js");

const cookie = "stoken=synthetic-no-prefix; mid=synthetic-mid";
const tokens = [{ token_type: 2, token: "new-ltoken" }, { token_type: 4, token: "new-cookie-token" }];
const setup = async (t, config = {}) => {
	const harness = await createHttpHarness(t, { language: "it-it", ...config });
	app.Logger.log = (...args) => harness.logs.push(args);
	app.Logger.warn = (...args) => harness.logs.push(args);
	const saved = new Map();
	app.HoyoLab = HoyoLab;
	app.Cache = { set: async ({ key, value }) => saved.set(key, value) };
	return { ...harness, saved };
};
const platform = { webAPI: HoyoLab.webAPI, fullName: "Synthetic Game", name: "test" };
const update = (account = { refreshCookie: cookie }) => HoyoLab.prototype.updateCookie.call(platform, account);

// Fixed synthetic vector computed independently with Python hashlib, no capture credentials.
test("Passport body-aware signature fixed vector and nonce alphabet", t => {
	assert.equal(signPassportBody("{\"dst_token_types\":[2,4]}", { timestamp: 1700000000, nonce: "aZ190x" }),
		"1700000000,aZ190x,5593753f1b415a11fd2540616bf4ba48");
	assert.equal(signPassportBody("{}", { timestamp: 1, nonce: "abc123" }), "1,abc123,7cf3ea8c65a7bc1fa3c8b73dc143db27");
	t.mock.method(Date, "now", () => 1700000000123);
	t.mock.method(crypto, "randomInt", max => max - 1);
	assert.match(signPassportBody("{}"), /^1700000000,000000,[a-f0-9]{32}$/);
	assert.notEqual(signPassportBody("{}", { timestamp: 1, nonce: "aA1230" }), signPassportBody("{ }", { timestamp: 1, nonce: "aA1230" }));
});

test("refresh signs exact wire body using Passport identity and SG fallback", async t => {
	const { requests, replies } = await setup(t);
	t.mock.method(Date, "now", () => 1700000000000);
	replies.push({ body: { retcode: 0, data: { tokens } } });
	assert.deepEqual(await update(), { success: true, data: { ltoken_v2: "new-ltoken", cookie_token_v2: "new-cookie-token" } });
	const [request] = requests;
	assert.equal(request.url.href, "https://sg-public-api.hoyoverse.com/account/ma-passport/token/getBySToken");
	assert.equal(request.method, "POST");
	assert.equal(request.body, "{\"dst_token_types\":[2,4]}");
	const [timestamp, nonce, hash] = request.headers.ds.split(",");
	assert.match(nonce, /^[a-zA-Z0-9]{6}$/);
	assert.equal(timestamp, "1700000000");
	assert.equal(hash, crypto.createHash("md5").update(`salt=IZPgfb0dRPtBeLuFkdDznSZ6f4wWt6y2&t=${timestamp}&r=${nonce}&b=${request.body}&q=`).digest("hex"));
	assert.equal(request.headers.cookie, cookie);
	assert.equal(request.headers["x-rpc-app_id"], "c9oqaq3s3gu8");
	assert.equal(request.headers["x-rpc-client_type"], 2);
	assert.equal(request.headers["x-rpc-language"], "it-it");
	assert.equal(request.headers["x-rpc-sdk_version"], "2.3.0");
	assert.equal(request.headers["x-rpc-game_biz"], "bbs_oversea");
	assert.equal(request.headers["x-rpc-package_name"], "com.mihoyo.hoyolab");
	assert.equal(request.headers["user-agent"], "okhttp/4.12.0");
	assert.equal(request.headers["content-type"], "application/json");
	assert.equal(Number(request.headers["content-length"]), Buffer.byteLength(request.body));
	for (const name of ["origin", "referer", "x-requested-with", "x-rpc-device_id", "x-rpc-device_fp", "x-rpc-age_gate", "x-rpc-aigis_v4", "x-rpc-aigis", "x-rpc-platform", "x-rpc-lang", "x-rpc-env"]) {
		assert.equal(request.headers[name], undefined);
	}
});

test("query middleware cannot change Passport's empty signed q", async t => {
	const { Got, requests } = await setup(t);
	await Got("HoYoLabPassport", {
		url: `${HoyoLab.webAPI}?lrsag=synthetic`,
		method: "POST",
		body: "{\"dst_token_types\":[2,4]}",
		hooks: { beforeRequest: [(options) => {
			options.headers.ds = signPassportBody(options.body, { timestamp: 1, nonce: "abc123" });
			options.url.searchParams.set("other", "synthetic");
		}]}
	});
	assert.equal(requests[0].headers.ds, signPassportBody(requests[0].body, { timestamp: 1, nonce: "abc123" }));
});

test("missing stoken and HTTP, retcode, malformed or partial token responses fail", async t => {
	const { replies, requests } = await setup(t);
	assert.equal((await update({})).success, false);
	assert.equal(requests.length, 0);
	for (const reply of [
		{ statusCode: 503 },
		{ body: { retcode: -1, message: "Synthetic refusal" } },
		{ body: { retcode: 0 } },
		{ body: { retcode: 0, data: { tokens: [tokens[0]]} } },
		{ body: { retcode: 0, data: { tokens: [tokens[1]]} } }
	]) {
		replies.push(reply);
		assert.equal((await update()).success, false);
	}
});

test("refresh deduplicates accounts and updates all cookies only after both tokens arrive", async t => {
	const { requests, replies, saved } = await setup(t);
	const previousList = HoyoLab.list;
	t.after(() => {
		HoyoLab.list = previousList;
	});
	const oldCookie = "ltuid_v2=123; ltmid_v2=mid; ltoken_v2=old; cookie_token_v2=old; _MHYUUID=synthetic-browser; stoken=synthetic";
	const makeAccount = preference => ({ ltuid: "123", refreshCookie: cookie, cookie: oldCookie, redeemCode: false, redeemCodeConfigured: preference });
	const first = makeAccount(true);
	const second = makeAccount(false);
	const selected = makeAccount(true);
	HoyoLab.list = [
		{ data: [first], accounts: [selected], updateCookie: update },
		{ data: [second], accounts: [], updateCookie: update }
	];
	replies.push({ body: { retcode: 0, data: { tokens: [tokens[0]]} } });
	assert.equal(await HoyoLab.refreshStoredCookies(oldCookie), false);
	assert.equal(saved.size, 0);
	for (const account of [first, second, selected]) {
		assert.equal(account.cookie, oldCookie);
		assert.equal(account.redeemCode, false);
	}
	replies.push({ body: { retcode: 0, data: { tokens } } });
	assert.equal(await HoyoLab.refreshStoredCookies(oldCookie), true);
	assert.equal(requests.length, 2);
	for (const account of [first, second, selected]) {
		assert.match(account.cookie, /ltoken_v2=new-ltoken/);
		assert.match(account.cookie, /cookie_token_v2=new-cookie-token/);
		assert.match(account.cookie, /stoken=synthetic/);
		assert.match(account.cookie, /_MHYUUID=synthetic-browser/);
		assert.equal(account.redeemCode, account.redeemCodeConfigured);
	}
});

const deferred = () => {
	let resolve;
	const promise = new Promise(done => {
		resolve = done;
	});
	return { promise, resolve };
};

const registerAccounts = (t, updateCookie, ids = ["123"]) => {
	const previousList = HoyoLab.list;
	t.after(() => {
		HoyoLab.list = previousList;
	});
	const data = ids.map(ltuid => ({
		ltuid,
		refreshCookie: cookie,
		cookie: `ltuid_v2=${ltuid}; ltmid_v2=mid; ltoken_v2=old; cookie_token_v2=old`
	}));
	const selected = { ...data[0] };
	HoyoLab.list = [{ data, accounts: [selected], updateCookie }];
	return { data, selected };
};

test("concurrent on-demand refreshes share one request through propagation and timestamp recording", async t => {
	const { requests, replies, logs, saved } = await setup(t);
	const started = deferred();
	const response = deferred();
	const saving = deferred();
	const finishSaving = deferred();
	const { data, selected } = registerAccounts(t, async account => {
		const result = await update(account);
		started.resolve();
		await response.promise;
		return result;
	});
	const duplicate = { ...data[0] };
	HoyoLab.list.push({ data: [duplicate], accounts: [], updateCookie: HoyoLab.list[0].updateCookie });
	const save = app.Cache.set;
	app.Cache.set = async entry => {
		saving.resolve();
		await finishSaving.promise;
		return save(entry);
	};
	replies.push({ body: { retcode: 0, data: { tokens } } });
	const oldCookie = data[0].cookie;
	const firstRefresh = HoyoLab.refreshStoredCookies(oldCookie);
	const onDemand = HoyoLab.refreshStoredCookies(oldCookie);
	await started.promise;
	assert.equal(requests.length, 1);
	assert.equal(selected.cookie, oldCookie);
	response.resolve();
	await saving.promise;
	const duringSave = HoyoLab.refreshStoredCookies(oldCookie);
	assert.equal(requests.length, 1);
	finishSaving.resolve();
	assert.deepEqual(await Promise.all([firstRefresh, onDemand, duringSave]), [true, true, true]);
	assert.equal(requests.length, 1);
	for (const account of [...data, selected, duplicate]) {
		assert.match(account.cookie, /ltoken_v2=new-ltoken/);
		assert.match(account.cookie, /cookie_token_v2=new-cookie-token/);
	}
	assert.equal(saved.size, 1);
	const timestamp = saved.get("hoyolab:cookie-refresh:123:last-success");
	assert.equal(new Date(timestamp).toISOString(), timestamp);
	const successes = logs.filter(([, message]) => typeof message === "string" && message.includes(timestamp));
	assert.equal(successes.length, 1);
	assert.doesNotMatch(successes[0][1], /\b123\b/);
	assert.doesNotMatch(JSON.stringify([...logs, ...saved]), /synthetic|new-ltoken|new-cookie-token|ltoken_v2=|stoken=/);

	// A later call starts a new refresh rather than reusing a settled promise.
	replies.push({ body: { retcode: 0, data: { tokens } } });
	assert.equal(await HoyoLab.refreshStoredCookies(oldCookie), true);
	assert.equal(requests.length, 2);
});

test("different accounts can refresh independently while one request is pending", async t => {
	const { saved } = await setup(t);
	const started = deferred();
	const release = deferred();
	const calls = [];
	const { data } = registerAccounts(t, async account => {
		calls.push(account.ltuid);
		if (account.ltuid === "123") {
			started.resolve();
			await release.promise;
		}
		return { success: true, data: { ltoken_v2: "new-ltoken", cookie_token_v2: "new-cookie-token" } };
	}, ["123", "456"]);
	const first = HoyoLab.refreshStoredCookies(data[0].cookie);
	await started.promise;
	assert.equal(await HoyoLab.refreshStoredCookies(data[1].cookie), true);
	assert.deepEqual(calls, ["123", "456"]);
	assert.equal(saved.has("hoyolab:cookie-refresh:123:last-success"), false);
	assert.equal(saved.has("hoyolab:cookie-refresh:456:last-success"), true);
	release.resolve();
	assert.equal(await first, true);
});

test("a targeted refresh without an account ID does not refresh other accounts", async t => {
	await setup(t);
	let calls = 0;
	registerAccounts(t, async () => {
		calls++;
		return { success: false };
	});
	assert.equal(await HoyoLab.refreshStoredCookies("cookie_token_v2=synthetic"), false);
	assert.equal(calls, 0);
});

for (const throws of [false, true]) {
	test(`Concurrent refresh ${throws ? "exceptions" : "refusals"} preserve the last success and allow retry`, async t => {
		const { saved } = await setup(t);
		const started = deferred();
		const release = deferred();
		let calls = 0;
		const { data, selected } = registerAccounts(t, async () => {
			calls++;
			if (calls === 1) {
				started.resolve();
				await release.promise;
				if (throws) {
					throw new Error("Synthetic transport failure");
				}
				return { success: false, reason: "Synthetic refusal" };
			}
			return { success: true, data: { ltoken_v2: "new-ltoken", cookie_token_v2: "new-cookie-token" } };
		});
		const key = "hoyolab:cookie-refresh:123:last-success";
		saved.set(key, "2026-01-01T00:00:00.000Z");
		const oldCookie = data[0].cookie;
		const first = HoyoLab.refreshStoredCookies(oldCookie);
		await started.promise;
		const second = HoyoLab.refreshStoredCookies(oldCookie);
		release.resolve();
		assert.deepEqual(await Promise.all([first, second]), [false, false]);
		assert.equal(calls, 1);
		assert.equal(selected.cookie, oldCookie);
		assert.equal(data[0].cookie, oldCookie);
		assert.equal(saved.get(key), "2026-01-01T00:00:00.000Z");
		assert.equal(await HoyoLab.refreshStoredCookies(oldCookie), true);
		assert.equal(calls, 2);
		assert.notEqual(saved.get(key), "2026-01-01T00:00:00.000Z");
	});
}

test("timestamp storage failure preserves successful refresh and releases the account", async t => {
	const { requests, replies, logs } = await setup(t);
	const { data } = registerAccounts(t, update);
	app.Cache.set = async () => {
		throw new Error("synthetic-sensitive-cache-error");
	};
	for (let i = 0; i < 2; i++) {
		replies.push({ body: { retcode: 0, data: { tokens } } });
		assert.equal(await HoyoLab.refreshStoredCookies(data[0].cookie), true);
	}
	assert.equal(requests.length, 2);
	assert.match(data[0].cookie, /ltoken_v2=new-ltoken/);
	assert.equal(logs.filter(([, message]) => /Could not save/.test(message)).length, 2);
	assert.doesNotMatch(JSON.stringify(logs), /synthetic-sensitive-cache-error/);
});

test("game login renews only after rejection and keeps the renewed cookie on the selected account", async t => {
	const { requests, replies } = await setup(t);
	const previousList = HoyoLab.list;
	HoyoLab.list = [];
	t.after(() => {
		HoyoLab.list = previousList;
	});
	app.Logger.info = () => {};
	const Honkai = require("../hoyolab-modules/honkai/index.js");
	const game = new Honkai({ id: 1, data: [{ cookie: "ltuid_v2=123; ltmid_v2=mid; ltoken_v2=old; stoken=synthetic" }]});
	const card = { game_id: game.gameId, game_role_id: "456", region: "os_euro", nickname: "Synthetic" };
	replies.push(
		{ body: { retcode: -100 } },
		{ body: { retcode: 0, data: { tokens } } },
		{ body: { retcode: 0, data: { list: [card]} } }
	);
	await game.login();
	assert.equal(requests.length, 3);
	assert.match(requests[0].headers.cookie, /ltoken_v2=old/);
	assert.equal(requests[1].url.href, HoyoLab.webAPI);
	assert.equal(requests[2].url.href, requests[0].url.href);
	assert.match(requests[2].headers.cookie, /ltoken_v2=new-ltoken/);
	assert.doesNotMatch(requests[2].headers.cookie, /cookie_token_v2=|stoken=/);
	assert.equal(game.accounts[0].cookie, game.data[0].cookie);
	assert.match(game.accounts[0].cookie, /cookie_token_v2=new-cookie-token/);
});

test("HTTP authentication recovery retries the request only once and leaves other failures unchanged", async t => {
	const { Got, requests, replies } = await setup(t, { retry: { attempts: 0, delayMs: 0 } });
	const { data } = registerAccounts(t, update);
	const url = "https://sg-act-public-api.hoyolab.com/example";
	const send = (options = {}) => Got("HoYoLabAppWebView", {
		url,
		method: "POST",
		headers: { Cookie: data[0].cookie },
		json: { operation: "synthetic" },
		...options
	});

	for (const [response, options] of [
		[{ statusCode: 403 }, {}],
		[{ statusCode: 429, body: { retcode: -100 } }, {}],
		[{ body: { retcode: -10002 } }, {}],
		[{ body: { retcode: -100 } }, { url: "https://hoyolab.com.example.org/example" }],
		[{ body: { retcode: -100 } }, { headers: { Cookie: "ltuid_v2=999; ltoken_v2=old" } }],
		[{ body: { retcode: -100 } }, { context: { skipCookieRecovery: true } }]
	]) {
		const before = requests.length;
		replies.push(response);
		const result = await send(options);
		assert.equal(result.statusCode, response.statusCode ?? 200);
		assert.equal(requests.length, before + 1);
	}

	const before = requests.length;
	replies.push(
		{ body: { retcode: -1071 } },
		{ body: { retcode: 0, data: { tokens } } },
		{ body: { retcode: -10001 } }
	);
	assert.equal((await send()).body.retcode, -10001);
	const [initial, passport, replay] = requests.slice(before);
	assert.equal(requests.length, before + 3);
	assert.equal(passport.url.href, HoyoLab.webAPI);
	assert.equal(replay.method, initial.method);
	assert.equal(replay.body, initial.body);
	assert.equal(replay.url.href, initial.url.href);
	assert.deepEqual(replay.headers, {
		...initial.headers,
		cookie: "ltuid_v2=123; ltmid_v2=mid; ltoken_v2=new-ltoken; cookie_token_v2=new-cookie-token"
	});
});

test("staged login may borrow refresh credentials without changing a retained account", async t => {
	const { Got, requests, replies, saved } = await setup(t);
	app.Logger.info = () => {};
	const Honkai = require("../hoyolab-modules/honkai/index.js");
	const originalCookie = "ltuid_v2=123; ltmid_v2=mid; ltoken_v2=old";
	const retained = new Honkai({ id: 1, data: [{ cookie: `${originalCookie}; stoken=synthetic` }]});
	const retainedCookie = retained.data[0].cookie;
	const candidate = new Honkai({ id: 2, data: [{ cookie: originalCookie }]});
	const card = { game_id: candidate.gameId, game_role_id: "456", region: "os_euro", nickname: "Synthetic" };
	replies.push(
		{ statusCode: 401 },
		{ body: { retcode: 0, data: { tokens } } },
		{ body: { retcode: 0, data: { list: [card]} } }
	);
	await Got.withData(Got.data, () => HoyoLab.withLoginAccounts([retained, candidate], [candidate], () => candidate.login()));
	assert.equal(requests.length, 3);
	assert.equal(requests[1].url.href, HoyoLab.webAPI);
	assert.equal(requests[2].url.href, requests[0].url.href);
	assert.match(requests[2].headers.cookie, /ltoken_v2=new-ltoken/);
	assert.doesNotMatch(requests[2].headers.cookie, /cookie_token_v2=|stoken=/);
	assert.match(candidate.accounts[0].cookie, /cookie_token_v2=new-cookie-token/);
	assert.equal(retained.data[0].cookie, retainedCookie);
	assert.equal(saved.size, 0);
});

for (const [moduleName, gameId, eventData] of [
	["mimo", 6, { list: [{ game_id: 6, version_id: 12 }]}],
	["hilichurl", 2, { act_list: [{ act_info: { game_id: 2, version_id: 12 } }]}]
]) {
	test(`${moduleName} index recovers an HTTP 200 signed-out response`, async t => {
		const { requests, replies } = await setup(t);
		const { data } = registerAccounts(t, update);
		const Event = require(`../hoyolab-modules/${moduleName}.js`);
		const event = new Event({ gameId, fullName: "Synthetic Game" }, {});
		replies.push(
			{ body: { retcode: 0, data: { is_login: false } } },
			{ body: { retcode: 0, data: { tokens } } },
			{ body: { retcode: 0, data: { is_login: true, ...eventData } } }
		);
		const result = await event.getGameInfo(data[0]);
		assert.equal(result.data.versionId, 12);
		assert.equal(requests.length, 3);
		assert.equal(requests[1].url.href, HoyoLab.webAPI);
		assert.equal(requests[2].url.href, requests[0].url.href);
		assert.match(requests[2].headers.cookie, /ltoken_v2=new-ltoken/);
	});
}

test("Passport refusal leaves the original rejection and does not replay the request", async t => {
	const { Got, requests, replies, saved } = await setup(t);
	const { data } = registerAccounts(t, update);
	const oldCookie = data[0].cookie;
	replies.push(
		{ body: { retcode: -100, message: "Original rejection" } },
		{ body: { retcode: -100, message: "Passport refusal" } }
	);
	const result = await Got("HoYoLabAppWebView", {
		url: "https://sg-public-api.hoyolab.com/example",
		headers: { Cookie: oldCookie }
	});
	assert.equal(result.body.message, "Original rejection");
	assert.equal(requests.length, 2);
	assert.equal(requests[1].url.href, HoyoLab.webAPI);
	assert.equal(data[0].cookie, oldCookie);
	assert.equal(saved.size, 0);
});

test("delayed rejection reuses a renewal completed by another HTTP request", async t => {
	const { Got, requests, replies } = await setup(t);
	const { data } = registerAccounts(t, update);
	const oldCookie = data[0].cookie;
	const send = () => Got("HoYoLabDesktopWeb", {
		url: "https://sg-public-api.hoyolab.com/example",
		headers: { Cookie: oldCookie }
	});
	const sent = deferred();
	const delayed = deferred();
	replies.push(async () => {
		sent.resolve();
		await delayed.promise;
		return { body: { retcode: -100 } };
	});
	const first = send();
	await sent.promise;
	replies.push(
		{ body: { retcode: -10001 } },
		{ body: { retcode: 0, data: { tokens } } },
		{ body: { retcode: 0 } }
	);
	assert.equal((await send()).body.retcode, 0);
	replies.push({ body: { retcode: 0 } });
	delayed.resolve();
	assert.equal((await first).body.retcode, 0);
	assert.equal(requests.length, 5);
	assert.equal(requests.filter(request => request.url.href === HoyoLab.webAPI).length, 1);
	assert.match(requests.at(-1).headers.cookie, /ltoken_v2=new-ltoken/);
});
