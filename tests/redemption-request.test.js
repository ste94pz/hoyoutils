const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const account = { uid: "123", region: "test", cookie: "test-cookie", redemptionDeviceUuid: "synthetic-device", redeemCode: true };
const response = (retcode = 0, message = "OK") => ({ statusCode: 200, body: { retcode, message } });
const options = (code, overrides = {}) => ({
	searchParams: { game_biz: "nap_global", ...account, cdkey: code, ...overrides }
});

const harness = (store = new Map(), samples = [0]) => {
	let now = 0;
	let selection = 0;
	const calls = [];
	const modules = new Map();
	const state = {
		respond: async () => response(),
		refresh: async () => false,
		accounts: [{ ...account, platform: "nap" }],
		feeds: [],
		warnings: [],
		rejectFeed: false
	};
	const app = {
		Cache: {
			get: async key => structuredClone(store.get(key)),
			set: async ({ key, value }) => store.set(key, structuredClone(value)),
			delete: async key => store.delete(key)
		},
		Config: { get: key => key === "language" ? "en-us" : undefined },
		Error,
		Date,
		Logger: { info () {}, log () {}, debug () {}, warn: (...args) => state.warnings.push(args) },
		HoyoLab: {
			parseCookie: value => value,
			getActiveAccounts: ({ whitelist } = {}) => state.accounts.filter(acc => !whitelist || [whitelist].flat().includes(acc.platform)),
			refreshStoredCookies: cookie => state.refresh(cookie)
		},
		Utils: {
			escapeCharacters: value => value,
			waitWithJitter: async minimum => {
				now += minimum + Math.floor(samples[selection++ % samples.length] * 2000);
			}
		},
		Platform: { getForAccount: () => [], getEmbedPlatforms: () => []},
		Got: async (name, data) => {
			if (name === "API") {
				state.feeds.push(data.url);
				if (state.rejectFeed) {
					throw new Error("Synthetic feed failure");
				}
				return { statusCode: 200, body: { active: []} };
			}
			calls.push({ at: now, profile: name, ...data });
			return await state.respond(data);
		}
	};
	const load = (filename) => {
		filename = path.resolve(root, filename);
		if (modules.has(filename)) {
			return modules.get(filename).exports;
		}
		const module = { exports: {} };
		modules.set(filename, module);
		const localRequire = createRequire(filename);
		const requireModule = specifier => {
			if (specifier === "node:timers/promises") {
				return { setTimeout: async ms => {
					now += ms;
				} };
			}
			if (specifier.startsWith(".") && !specifier.includes("localization")) {
				return load(localRequire.resolve(specifier));
			}
			return localRequire(specifier);
		};
		vm.runInNewContext(readFileSync(filename, "utf8"), {
			module,
			require: requireModule,
			app,
			Date: class extends Date { static now () { return now; } }
		}, { filename });
		return module.exports;
	};
	return { load, calls, state, store, request: load("hoyolab-modules/redemption-request.js") };
};

for (const game of ["genshin", "starrail", "zenless"]) {
	test(`${game}: public and reward redemptions use the same queue`, async () => {
		const h = harness();
		const publicCodes = h.load(`crons/code-redeem/${game}.js`);
		const RewardCode = h.load(`hoyolab-modules/${game}/redeem-code.js`);
		const rewardCodes = new RewardCode({ config: { url: { redemption: "https://example.test/redeem" } } });
		await Promise.all([
			publicCodes.redeemCodes(account, { code: "PUBLIC" }),
			rewardCodes.redeemCode(account, "REWARD")
		]);
		assert.equal(h.calls.length, 2);
		assert.equal((h.calls[1].json ?? h.calls[1].searchParams).cdkey, "REWARD");
		assert.ok(h.calls[1].at - h.calls[0].at >= 6000);
		assert.equal((h.calls[0].json ?? h.calls[0].searchParams).game_biz, (h.calls[1].json ?? h.calls[1].searchParams).game_biz);
		assert.ok(h.calls.every(call => call.profile === "HoYoLabDesktopWeb"));
		assert.equal(h.calls[1].searchParams === undefined, game !== "genshin");
		assert.equal(h.calls[1].json === undefined, game === "genshin");
	});
}

test("waits for HoYo's cooldown before retrying and before the next queued code", async () => {
	const h = harness();
	h.state.respond = async () => h.calls.length === 1
		? response(-2016, "Redemption in cooldown. Please try again in 12 seconds.")
		: response();
	await Promise.all([h.request(options("FIRST")), h.request(options("SECOND"))]);
	assert.deepEqual(h.calls.map(call => call.searchParams.cdkey), ["FIRST", "FIRST", "SECOND"]);
	assert.deepEqual(h.calls.map(call => call.at), [0, 13000, 19000]);
});

test("a blocked account does not block a different UID, region or game", async () => {
	const h = harness();
	let release;
	const blocked = new Promise(resolve => {
		release = resolve;
	});
	h.state.respond = async data => data.searchParams.cdkey === "BLOCKED" ? await blocked : response();
	const first = h.request(options("BLOCKED"));
	await Promise.all([
		h.request(options("OTHER_UID", { uid: "456" })),
		h.request(options("OTHER_REGION", { region: "other" })),
		h.request(options("OTHER_GAME", { game_biz: "hkrpg_global" }))
	]);
	assert.equal(h.calls.length, 4);
	assert.ok(h.calls.every(call => call.at === 0));
	release(response());
	await first;
});

test("exhausted cooldown retries survive restart and redeem without new public codes", async () => {
	const h = harness();
	h.state.respond = async () => response(-2016, "Redemption in cooldown");
	const failed = await h.request(options("REWARD"), { persist: true });
	assert.equal(failed.body.retcode, -2016);
	assert.equal(h.calls.length, 3);
	assert.deepEqual(h.calls.map(call => call.at), [0, 6000, 12000]);
	const restarted = harness(h.store);
	const cron = restarted.load("crons/code-redeem/utils.js");
	const result = await cron.checkAndRedeem({});
	assert.equal(result.success.length, 1);
	assert.equal(result.success[0].code.code, "REWARD");
	assert.equal(restarted.calls.length, 1);
	assert.equal((await restarted.request.getPendingCodes("nap_global", account)).length, 0);
});

test("game-specific scheduled redemption scopes feed requests and pending code retries", async () => {
	const h = harness();
	h.state.accounts.push({ ...account, platform: "starrail" });
	h.state.respond = async () => response(-2016, "Redemption in cooldown");
	await h.request(options("ZENLESS"), { persist: true });
	await h.request(options("STAR_RAIL", { game_biz: "hkrpg_global" }), { persist: true });
	h.calls.length = 0;
	h.state.respond = async () => response();

	const cron = h.load("crons/code-redeem/utils.js");
	const codes = await cron.fetchCodes("nap");
	assert.deepEqual(Object.keys(codes), ["zenless"]);
	assert.equal(h.state.feeds.length, 1);
	assert.match(h.state.feeds[0], /zenless/);
	const result = await cron.checkAndRedeem(codes, "nap");
	assert.equal(result.success.length, 1);
	assert.equal(h.calls.length, 1);
	assert.equal(h.calls[0].json.cdkey, "ZENLESS");
	assert.deepEqual(Array.from(await h.request.getPendingCodes("hkrpg_global", account)), ["STAR_RAIL"]);
});

test("a failed feed is reported and does not prevent retries of pending codes", async () => {
	const h = harness();
	await h.request.savePendingCode("nap_global", account, "PENDING");
	h.state.rejectFeed = true;
	const cron = h.load("crons/code-redeem/utils.js");
	const codes = await cron.fetchCodes("nap");
	assert.deepEqual(Object.keys(codes), []);
	assert.deepEqual(h.state.warnings, [["CodeRedeem", "Could not load the code feed for zenless; will check again on the next run."]]);
	assert.equal((await cron.checkAndRedeem(codes, "nap")).success.length, 1);
});

test("a request exception keeps its code and releases the queue", async () => {
	const h = harness();
	h.state.respond = async () => {
		if (h.calls.length === 1) {
			throw new Error("Connection reset");
		}
		return response();
	};
	const first = h.request(options("REWARD"), { persist: true });
	const second = h.request(options("NEXT"));
	await assert.rejects(first, /Connection reset/);
	await second;
	assert.ok(h.calls[1].at >= 6000);
	assert.deepEqual(Array.from(await h.request.getPendingCodes("nap_global", account)), ["REWARD"]);
});

test("the scheduled job retries saved codes when every public feed is empty", async () => {
	const h = harness();
	h.state.respond = async () => ({ statusCode: 502 });
	await h.request(options("REWARD"), { persist: true });
	h.state.respond = async () => response();
	await h.load("crons/code-redeem/index.js").code();
	assert.equal(h.calls.length, 2);
	assert.equal((h.calls[1].json ?? h.calls[1].searchParams).cdkey, "REWARD");
	assert.equal((await h.request.getPendingCodes("nap_global", account)).length, 0);
});

test("reward codes are saved while waiting behind another request", async () => {
	const h = harness();
	let release;
	const blocked = new Promise(resolve => {
		release = resolve;
	});
	h.state.respond = async data => data.searchParams.cdkey === "FIRST" ? await blocked : response();
	const first = h.request(options("FIRST"), { persist: true });
	const second = h.request(options("SECOND"), { persist: true });
	let pending = [];
	for (let attempt = 0; attempt < 20; attempt++) {
		pending = Array.from(await h.request.getPendingCodes("nap_global", account));
		if (pending.length === 2 && h.calls.length === 1) {
			break;
		}
	}
	assert.deepEqual(pending, ["FIRST", "SECOND"]);
	assert.equal(h.calls.length, 1);
	release(response());
	await Promise.all([first, second]);
	assert.equal((await h.request.getPendingCodes("nap_global", account)).length, 0);
});

test("public and pending codes require explicit redemption opt-in", async () => {
	const h = harness(new Map([["zenless-code", ["OLDER"]]]));
	h.state.respond = async () => ({ statusCode: 502, body: "Bad gateway" });
	await h.request(options("REWARD"), { persist: true });
	const cron = h.load("crons/code-redeem/utils.js");
	delete h.state.accounts[0].redeemCode;
	await h.load("crons/code-redeem/index.js").code({ gameName: "nap" });
	assert.equal(h.state.feeds.length, 0);
	await cron.checkAndRedeem({ zenless: [{ code: "REWARD" }, { code: "NEW" }]});
	assert.equal(h.calls.length, 1);
	h.state.accounts[0].redeemCode = false;
	await cron.checkAndRedeem({ zenless: [{ code: "REWARD" }]});
	assert.equal(h.calls.length, 1);
	h.state.accounts[0].redeemCode = true;
	h.state.respond = async () => response();
	await cron.checkAndRedeem({ zenless: [{ code: "reward" }]});
	assert.equal(h.calls.length, 2);
	assert.equal((await h.request.getPendingCodes("nap_global", account)).length, 0);
});

test("ZZZ public redemption retries a localized cookie rejection with the renewed cookie", async () => {
	const h = harness(new Map([["zenless-code", ["PREVIOUS"]]]));
	h.state.respond = async () => h.calls.length === 1 ? response(-1071, "Accedi prima al tuo account") : response();
	h.state.refresh = async cookie => {
		assert.equal(cookie, account.cookie);
		h.state.accounts[0].cookie = "renewed-cookie";
		return true;
	};
	const cron = h.load("crons/code-redeem/utils.js");
	const result = await cron.checkAndRedeem({ zenless: [{ code: "NEW" }]}, "nap");
	assert.equal(result.success.length, 1);
	assert.deepEqual(h.calls.map(call => call.headers.Cookie), [
		"test-cookie; _MHYUUID=synthetic-device",
		"renewed-cookie; _MHYUUID=synthetic-device"
	]);
	assert.equal(h.state.warnings[0][1].retcode, -1071);
	assert.equal((await h.request.getPendingCodes("nap_global", account)).length, 0);
});

test("a login pause retains attempted and skipped public codes after the feed drops them", async () => {
	const h = harness(new Map([["zenless-code", ["PREVIOUS"]]]));
	h.state.respond = async () => response(-999, "Accedi prima al tuo account");
	const cron = h.load("crons/code-redeem/utils.js");
	const input = { zenless: [{ code: "FIRST" }, { code: "SECOND" }]};
	assert.equal((await cron.checkAndRedeem(input, "nap")).failed[0].loginExpired, true);
	assert.deepEqual(h.calls.map(call => call.json.cdkey), ["FIRST"]);
	assert.deepEqual(Array.from(await h.request.getPendingCodes("nap_global", account)), ["FIRST", "SECOND"]);
	await cron.checkAndRedeem({}, "nap");
	assert.equal(h.calls.length, 1);

	const restarted = harness(h.store);
	restarted.state.accounts[0].cookie = "replacement-cookie";
	const resumed = await restarted.load("crons/code-redeem/utils.js").checkAndRedeem({}, "nap");
	assert.equal(resumed.success.length, 2);
	assert.deepEqual(restarted.calls.map(call => call.json.cdkey), ["FIRST", "SECOND"]);
	assert.equal((await restarted.request.getPendingCodes("nap_global", account)).length, 0);
});

for (const [retcode, message, kept] of [
	[0, "OK", false],
	[-2001, "Expired", false],
	[-2003, "Invalid", false],
	[-2006, "Usage limit", false],
	[-2017, "Already used", false],
	[-2011, "Level too low", false],
	[-1048, "API system is busy, please try again later.", true],
	[-90001, "Unrecognized response", true],
	[-1071, "Accedi prima al tuo account", true],
	[-100, "Please log in", true]
]) {
	test(`pending code handling for retcode ${retcode}`, async () => {
		const h = harness();
		h.state.respond = async () => response(retcode, message);
		await h.request(options("REWARD"), { persist: true });
		assert.equal(h.calls.length, 1);
		assert.equal((await h.request.getPendingCodes("nap_global", account)).length, kept ? 1 : 0);
		assert.equal(await h.request.wasRedeemed("nap_global", account.uid, "reward", account.region), retcode === 0 || retcode === -2017);
	});
}

test("concurrent requests and pending retries share persistent history scoped to game and character", async () => {
	const h = harness();
	const [first, duplicate] = await Promise.all([
		h.request(options("SAME"), { persist: true }),
		h.request(options("same"), { persist: true, queueAccount: { ...account, uid: "different-queue" } })
	]);
	assert.equal(first.body.retcode, 0);
	assert.equal(duplicate.alreadyRedeemed, true);
	assert.equal(h.calls.length, 1);

	const restarted = harness(h.store);
	await restarted.request.savePendingCode("nap_global", account, "same");
	const cron = restarted.load("crons/code-redeem/utils.js");
	const result = await cron.checkAndRedeem({});
	assert.equal(result.success.length + result.failed.length, 0);
	assert.equal((await restarted.request.getPendingCodes("nap_global", account)).length, 0);
	assert.equal(restarted.calls.length, 0);

	await restarted.request(options("same", { uid: "456" }));
	await restarted.request(options("same", { game_biz: "hkrpg_global" }));
	await restarted.request(options("same"), { force: true });
	assert.equal(restarted.calls.length, 3);
});

for (const game of ["genshin", "starrail", "nap", "tot"]) {
	for (const retcode of [-2001, -2003, -2006, -2017, -2011, undefined]) {
		test(`${game}: redemption notification manual link for retcode ${retcode}`, () => {
			const h = harness();
			const { buildMessage } = h.load("hoyolab-modules/redemption-notification.js");
			const reason = "Synthetic backend reason";
			const message = buildMessage("failed", {
				account: { ...account, platform: game },
				code: { code: "REWARD" },
				reason,
				retcode
			});
			for (const text of [message.telegram, message.embed.description]) {
				assert.ok(text.includes(reason));
				assert.ok(text.includes("REWARD"));
				const hasLink = ![-2001, -2003, -2006, -2017].includes(retcode);
				assert.equal(text.includes("Manually Redeem Here"), hasLink);
				assert.equal(text.includes("https://"), hasLink);
			}
		});
	}
}

test("server-busy reward codes stay pending until a later run succeeds", async () => {
	const h = harness();
	h.state.respond = async () => response(-1048, "API system is busy, please try again later.");
	await h.request(options("REWARD"), { persist: true });
	const cron = h.load("crons/code-redeem/utils.js");
	const failed = await cron.checkAndRedeem({});
	assert.equal(failed.failed.length, 1);
	assert.equal((await h.request.getPendingCodes("nap_global", account)).length, 1);
	h.state.respond = async () => response();
	const retried = await cron.checkAndRedeem({});
	assert.equal(retried.success.length, 1);
	assert.equal(h.calls.length, 3);
	assert.equal((await h.request.getPendingCodes("nap_global", account)).length, 0);
});

test("permanently failed saved codes are not retried by later runs", async () => {
	const h = harness();
	h.state.respond = async () => ({ statusCode: 502 });
	await h.request(options("REWARD"), { persist: true });
	const cron = h.load("crons/code-redeem/utils.js");
	h.state.respond = async () => response(-2011, "Level too low");
	await cron.checkAndRedeem({});
	await cron.checkAndRedeem({});
	assert.equal(h.calls.length, 2);
	assert.equal((await h.request.getPendingCodes("nap_global", account)).length, 0);
});

test("the scheduled job skips a saved code that another request redeems first", async () => {
	const h = harness();
	let release;
	const blocked = new Promise(resolve => {
		release = resolve;
	});
	h.state.respond = async () => await blocked;
	const reward = h.request(options("REWARD"), { persist: true });
	while ((await h.request.getPendingCodes("nap_global", account)).length === 0) {
		await new Promise(resolve => setImmediate(resolve));
	}
	const run = h.load("crons/code-redeem/utils.js").checkAndRedeem({});
	release(response());
	await reward;
	const result = await run;
	assert.equal(h.calls.length, 1);
	assert.equal(result.success.length, 0);
	assert.equal(result.failed.length, 0);
});

test("shared cooldowns add fresh jitter without shortening server retry delays", async () => {
	const h = harness(new Map(), [0.5, 0.999999]);
	h.state.respond = async () => h.calls.length === 1
		? response(-2016, "Please try again in 12 seconds.")
		: response();
	await Promise.all([h.request(options("FIRST")), h.request(options("SECOND"))]);
	assert.deepEqual(h.calls.map(call => call.at), [0, 14000, 21999]);
});

test("jittered cooldowns share the canonical account across HTTP profiles and payload types", async () => {
	const h = harness(new Map(), [0.5]);
	const canonical = { uid: "check-in-id", region: "Global" };
	const first = { json: { game_biz: "tot_global", uid: "role-id", region: "os", cdkey: "FIRST" } };
	const second = { searchParams: { ...first.json, cdkey: "SECOND" } };
	await Promise.all([
		h.request(first, { profile: "HoYoLabWebView", queueAccount: canonical, persist: true }),
		h.request(second, { profile: "HoYoLabDesktopWeb", queueAccount: canonical, persist: true })
	]);
	assert.deepEqual(h.calls.map(call => call.at), [0, 7000]);
	assert.deepEqual(h.calls.map(call => call.profile), ["HoYoLabWebView", "HoYoLabDesktopWeb"]);
	assert.deepEqual({ ...h.calls[0].json }, first.json);
	assert.equal(h.calls[0].searchParams, undefined);
	assert.deepEqual({ ...h.calls[1].searchParams }, second.searchParams);
	assert.equal(h.calls[1].json, undefined);
	assert.deepEqual(await h.request.getPendingCodes("tot_global", canonical), []);
});

test("public backfill records the upgrade baseline and only submits active codes for new characters", async () => {
	const h = harness(new Map([["genshin-code", ["ACTIVE", "ALREADY_USED", "NO_LONGER_ACTIVE"]]]));
	const existing = { ...account, platform: "genshin" };
	const added = { ...existing, uid: "555", region: "os_euro" };
	const catalog = { genshin: [{ code: "active" }, { code: "ALREADY_USED" }]};
	h.state.accounts = [existing];
	const cron = h.load("crons/code-redeem/utils.js");
	await cron.checkAndRedeem(catalog, "genshin");
	assert.equal(h.calls.length, 0, "an older account may have no individual history");

	h.state.accounts.push(added);
	h.state.respond = async ({ searchParams }) => searchParams.cdkey === "ALREADY_USED"
		? response(-2017, "Already used")
		: response();
	const result = await cron.checkAndRedeem(catalog, "genshin");
	assert.equal(result.success.length, 1);
	assert.equal(result.failed.length, 0);
	assert.deepEqual(h.calls.map(({ searchParams: { uid, region, cdkey } }) => [uid, region, cdkey]), [
		["555", "os_euro", "active"], ["555", "os_euro", "ALREADY_USED"]
	]);

	h.state.accounts = [existing];
	await cron.checkAndRedeem(catalog, "genshin");
	const restarted = harness(h.store);
	restarted.state.accounts = [existing, added];
	await restarted.load("crons/code-redeem/utils.js").checkAndRedeem(catalog, "genshin");
	assert.equal(restarted.calls.length, 0, "removal, restart and reactivation preserve completion");
});

test("first installation seeds the catalog and legacy history survives later discovery", async () => {
	const h = harness();
	const existing = { ...account, platform: "genshin" };
	const legacy = { ...existing, uid: "legacy" };
	const catalog = { genshin: [{ code: "FIRST" }, { code: "ANOTHER" }]};
	h.state.accounts = [existing];
	const cron = h.load("crons/code-redeem/utils.js");
	await cron.checkAndRedeem(catalog, "genshin");
	h.store.set("genshin-code:test:legacy", ["ANOTHER"]);
	h.state.accounts.push(legacy);
	await cron.checkAndRedeem(catalog, "genshin");
	assert.equal(h.calls.length, 0);
	assert.deepEqual(Array.from(h.store.get("genshin-code")), ["FIRST", "ANOTHER"]);
});

test("public backfill preserves queued rewards, respects disabled accounts and retries unknown retcodes only while listed", async () => {
	const h = harness(new Map([["genshin-code", ["ACTIVE"]]]));
	const existing = { ...account, platform: "genshin" };
	const added = { ...existing, uid: "555", redeemCode: false };
	const pending = "redemption:pending:hk4e_global:test:123";
	h.store.set(pending, ["EVENT_REWARD"]);
	h.state.accounts = [existing];
	h.state.respond = async () => response(-1048, "temporary");
	const cron = h.load("crons/code-redeem/utils.js");
	await cron.checkAndRedeem({}, "genshin");
	assert.deepEqual(Array.from(h.store.get(pending)), ["EVENT_REWARD"]);

	h.state.accounts.push(added);
	const catalog = { genshin: [{ code: "ACTIVE" }]};
	h.calls.length = 0;
	await cron.checkAndRedeem(catalog, "genshin");
	assert.deepEqual(h.calls.map(call => call.searchParams.cdkey), ["EVENT_REWARD"]);
	added.redeemCode = true;
	h.state.respond = async ({ searchParams }) => searchParams.cdkey === "EVENT_REWARD" ? response() : response(-90001);
	await cron.checkAndRedeem(catalog, "genshin");
	assert.equal(h.calls.at(-1).searchParams.cdkey, "ACTIVE");
	const count = h.calls.length;
	await cron.checkAndRedeem({}, "genshin");
	assert.equal(h.calls.length, count);
	h.state.respond = async () => response();
	await cron.checkAndRedeem(catalog, "genshin");
	assert.equal(h.calls.at(-1).searchParams.cdkey, "ACTIVE");
	assert.equal(h.calls.length, count + 1);
});

test("a refreshed redemption cookie can recover public backfill through a shared queue", async () => {
	const h = harness(new Map([["genshin-code", ["ACTIVE"]]]));
	const existing = { ...account, platform: "genshin" };
	const added = { ...existing, uid: "555" };
	const cron = h.load("crons/code-redeem/utils.js");
	h.state.accounts = [existing];
	const catalog = { genshin: [{ code: "ACTIVE" }]};
	await cron.checkAndRedeem(catalog, "genshin");
	h.state.accounts.push(added);
	h.state.respond = async data => data.headers.Cookie === "recovered" ? response() : response(-100, "Please log in");
	h.state.refresh = async () => {
		added.cookie = "recovered";
		return true;
	};
	const result = await cron.checkAndRedeem(catalog, "genshin");
	assert.equal(result.success.length, 1);
	assert.equal(h.calls.length, 2);
	assert.ok(h.calls[1].at - h.calls[0].at >= 6000);
});

test("redemption history separates server regions and keeps legacy UID-only duplicate protection", async () => {
	const h = harness();
	await h.request(options("SAME"), { persist: true });
	await h.request(options("same", { region: "other" }), { persist: true });
	assert.equal(h.calls.length, 2);
	assert.equal((await h.request(options("same"))).alreadyRedeemed, true);
	h.store.set("redemption:redeemed:nap_global:123:LEGACY", true);
	assert.equal((await h.request(options("legacy", { region: "other" }))).alreadyRedeemed, true);
	assert.equal(h.calls.length, 2);
});
