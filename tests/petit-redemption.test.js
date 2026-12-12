const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createRedemptionHarness } = require("./helpers/http.js");
const HoyoLab = require("../hoyolab-modules/template.js");
const { fetchCodes, checkAndRedeem } = require("../crons/code-redeem/utils.js");
const { wasRedeemed } = require("../hoyolab-modules/redemption-request.js");

const cookie = "ltuid_v2=101; ltoken_v2=login; ltmid_v2=mid; cookie_token_v2=gift; account_id_v2=101; account_mid_v2=mid; _MHYUUID=4d96f0f3-e54b-4d4d-b35b-dc11fb30c69a";
const ok = data => ({ body: { retcode: 0, data } });
const card = { game_id: 10, game_role_id: "301", region: "prod_official_eu", nickname: "Earth" };

const setup = async (t, options) => {
	const harness = await createRedemptionHarness(t, { language: "it-it" });
	const previous = HoyoLab.list;
	HoyoLab.list = [];
	t.after(() => {
		HoyoLab.list = previous;
	});
	app.HoyoLab = HoyoLab;
	app.Error = class extends Error {
		constructor ({ message }) {
			super(message);
		}
	};
	app.Logger.warn = () => {};
	app.Platform = { getForAccount: () => []};
	const game = HoyoLab.create("petit", { id: 6, data: [{ cookie, redeemCode: true, ...options }]}, { strict: true });
	return { ...harness, game };
};

test("Petit Planet uses the same verified character for commands and public codes", async t => {
	const us = "prod_official_us";
	const { game, cache, requests, replies } = await setup(t, { character: { uid: "303", region: us } });
	replies.push(ok({ list: [card]}), ok({ list: [
		{ game_biz: "hyg_global", game_uid: "303", region: us, nickname: "Moon" }
	]}));
	await game.login();

	assert.equal(game.accounts[0].checkInUid, "hoyolab:101");
	assert.deepEqual(HoyoLab.getActiveAccounts({ whitelist: "petit" }).map(account => account.uid), ["303"]);
	assert.equal(requests[1].url.pathname, "/account/binding/api/getUserGameRolesOfRegionByCookieToken");
	assert.equal(requests[1].headers["x-rpc-language"], "it-it");
	assert.equal(requests[1].url.searchParams.get("game_biz"), "hyg_global");
	assert.equal(requests[1].url.searchParams.get("region"), us);

	replies.push(ok({}));
	assert.deepEqual(await HoyoLab.redeemCode("petit", "303", "MANUAL"), { success: true });
	assert.equal((await HoyoLab.redeemCode("petit", "301", "MANUAL")).success, false);

	cache.set("petit-code", ["OLD"]);
	replies.push({ body: { active: [{ code: "NEW", rewards: []}]} }, ok({}));
	const result = await checkAndRedeem(await fetchCodes("petit"), "petit");
	assert.deepEqual(result.success.map(({ account }) => account.uid), ["303"]);
	assert.deepEqual(result.failed, []);
	assert.equal(requests[3].url.href, "https://api.ennead.cc/mihoyo/petitplanet/codes");
	assert.equal(requests[3].headers.cookie, undefined);
	const mutations = requests.filter(({ method }) => method === "POST");
	assert.deepEqual(mutations.map(({ body }) => {
		const { uid, region, cdkey } = JSON.parse(body);
		return [uid, region, cdkey];
	}), [["303", us, "MANUAL"], ["303", us, "NEW"]]);
	const [request] = mutations;
	assert.equal(request.url.href, "https://hyg-sdk-os.hoyoverse.com/common/apicdkey/api/webExchangeCdkeyRisk");
	assert.equal(request.headers.origin, "https://planet.hoyoverse.com");
	assert.equal(request.headers.referer, "https://planet.hoyoverse.com/");
	assert.match(request.headers.cookie, /ltoken_v2=login/);
	assert.match(request.headers.cookie, /_MHYUUID=4d96f0f3-e54b-4d4d-b35b-dc11fb30c69a/);
	const { device_uuid, t: time, ...payload } = JSON.parse(request.body);
	assert.equal(device_uuid, "4d96f0f3-e54b-4d4d-b35b-dc11fb30c69a");
	assert.ok(Number.isInteger(time));
	assert.deepEqual(payload, { uid: "303", region: us, lang: "it", cdkey: "MANUAL", game_biz: "hyg_global", platform: "4" });
});

test("Petit Planet CAPTCHA does not establish redemption history and manual retry can succeed", async t => {
	const { game, cache, replies, requests } = await setup(t);
	replies.push(ok({ list: [card]}));
	await game.login();
	assert.equal(game.accounts.length, 1);
	cache.set("petit-code", ["OLD"]);
	replies.push(ok({ gee_test_param: { should_pop_verify: true } }));
	const codes = { petit: [{ code: "CHALLENGE" }]};
	const result = await checkAndRedeem(codes, "petit");
	assert.equal(result.success.length, 0);
	assert.match(result.failed[0].reason, /captcha/i);
	assert.equal(await wasRedeemed("hyg_global", "301", "CHALLENGE", card.region), false);
	replies.push(ok({}));
	assert.equal((await HoyoLab.redeemCode("petit", "301", "CHALLENGE")).success, true);
	assert.equal(requests.filter(({ method }) => method === "POST").length, 2);
});

test("Petit Planet rejects an explicit character that does not match the linked role", async t => {
	const { game, replies, requests } = await setup(t, { character: { uid: "303", region: "prod_official_us" } });
	replies.push(ok({ list: [card]}), ok({ list: [{ game_biz: "hyg_global", game_uid: "999", region: "prod_official_us", nickname: "Other" }]}));
	await assert.rejects(game.login(), /selected character was not found|personaggio selezionato/i);
	assert.equal(game.accounts.length, 0);
	assert.ok(requests.every(({ method }) => method === "GET"));
});

test("Petit Planet needs the browser device ID and preserves the Chinese gift locale", async t => {
	const { game, replies, requests } = await setup(t, { cookie: cookie.split("; _MHYUUID=")[0] });
	replies.push(ok({ list: [card]}));
	await game.login();

	const result = await HoyoLab.redeemCode("petit", "301", "MANUAL");
	assert.equal(result.success, false);
	assert.match(result.data.reason, /_MHYUUID/);
	assert.equal(requests.length, 1);

	app.Config.get = key => key === "language" ? "zh-tw" : undefined;
	game.accounts[0].redemptionDeviceUuid = "4d96f0f3-e54b-4d4d-b35b-dc11fb30c69a";
	replies.push(ok({}));
	assert.equal((await HoyoLab.redeemCode("petit", "301", "MANDARIN")).success, true);
	assert.equal(JSON.parse(requests[1].body).lang, "zh-tw");
});

test("public code feeds use custom fallback order and preserve game-specific paths and sources", async t => {
	const { requests, replies } = await createRedemptionHarness(t, {
		codeApi: ["http://localhost:3000/mihoyo/", "https://second.invalid/api", "https://third.invalid/api", "https://unused.invalid"]
	});
	replies.push({ statusCode: 503 }, { body: { active: null } }, { body: { active: [{ code: "VALID", rewards: []}, null]} });
	assert.deepEqual(await require("../crons/code-redeem/tot.js").fetchData(), [
		{ code: "VALID", rewards: [], source: "tot-api" }
	]);
	assert.deepEqual(requests.map(({ url }) => url.href), [
		"http://localhost:3000/mihoyo/themis/codes",
		"https://second.invalid/api/themis/codes",
		"https://third.invalid/api/themis/codes"
	]);
	assert.ok(requests.every(({ headers }) => !headers.cookie && headers["user-agent"].startsWith("HoyoLabAuto")));
});
