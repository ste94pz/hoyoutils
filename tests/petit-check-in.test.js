const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createHttpHarness } = require("./helpers/http.js");
const HoyoLab = require("../hoyolab-modules/template.js");
const PetitPlanet = require("../hoyolab-modules/petit/index.js");
const Platform = require("../platforms/template.js");

const cookie = uid => `ltuid_v2=${uid}; ltmid_v2=synthetic; ltoken_v2=initial; stoken=synthetic-refresh`;
const ok = data => ({ body: { retcode: 0, data } });
const info = (is_sign, total_sign_day, today = "2026-12-06") => ok({ is_sign, total_sign_day, today });
const rewards = ok({ awards: [{ name: "Synthetic reward", cnt: 2, icon: "https://example.invalid/reward.png" }]});
const card = (uid, region = "os_euro") => ok({ list: [{ game_id: 10, game_role_id: uid, region, nickname: "Synthetic role", level: 8 }]});

async function setup (t, data = [{ cookieKey: "main" }]) {
	const harness = await createHttpHarness(t, { language: "it-it", cookies: { main: cookie("101") } });
	const previous = [HoyoLab.list, Platform.list];
	HoyoLab.list = [];
	t.after(() => {
		[HoyoLab.list, Platform.list] = previous;
	});
	app.HoyoLab = HoyoLab;
	app.Platform = Platform;
	app.Cache = { set: async () => true };
	app.Logger.info = () => {};
	app.Logger.log = (...args) => harness.logs.push(args);
	app.Logger.warn = (...args) => harness.logs.push(args);
	const game = HoyoLab.create("petit", { id: 6, data }, { strict: true });
	assert.ok(game instanceof PetitPlanet);
	return { ...harness, game };
}

test("Petit Planet uses the saved cookie and stages successive confirmed and already-signed accounts", async t => {
	const { game, requests, replies, logs } = await setup(t, [{ cookieKey: "main" }, { cookie: cookie("202") }]);
	replies.push(card("301"), card("302"), info(false, 0), rewards, ok({}), info(true, 1), info(true, 1), rewards);
	await game.login();
	const result = await game.checkIn();
	assert.deepEqual(result.map(item => [item.uid, item.characterUid, item.total, item.region]), [
		["hoyolab:101", "301", 1, "EU"], ["hoyolab:202", "302", 1, "EU"]
	]);
	assert.deepEqual(requests.map(({ url }) => url.pathname.split("/").at(-1)),
		["getGameRecordCard", "getGameRecordCard", "info", "home", "sign", "info", "info", "home"]);
	assert.deepEqual(requests.slice(0, 2).map(({ url }) => [url.hostname, url.searchParams.get("uid")]),
		[["bbs-api-os.hoyolab.com", "101"], ["bbs-api-os.hoyolab.com", "202"]]);
	const [read, , sign] = requests.slice(2);
	assert.equal(read.url.href, "https://sg-act-public-api.hoyolab.com/event/luna/hyg/os/info?lang=it-it&act_id=e202611201450041");
	assert.equal(sign.url.search, "?lang=it-it");
	assert.equal(sign.method, "POST");
	assert.deepEqual(JSON.parse(sign.body), { act_id: "e202611201450041" });
	assert.equal(sign.headers["x-rpc-signgame"], "hyg");
	assert.equal(sign.headers.origin, "https://act.hoyolab.com");
	assert.equal(sign.headers.ds, undefined);
	assert.doesNotMatch(JSON.stringify(logs), /ltoken|cookie_token|Synthetic role/);
});

for (const [label, responses, reason] of [
	["missing character", [{ body: { retcode: -10002 } }], /Create a Petit Planet character/],
	["expired login", [{ statusCode: 401 }], /cookie is either invalid or expired/],
	["HTTP failure", [{ statusCode: 503 }], /HTTP 503/],
	["unknown retcode", [{ body: { retcode: -90001 } }], /retcode -90001/],
	["missing sign day", [info(false, 0, "")], /Unknown error/],
	["malformed rewards", [info(false, 0), ok({ awards: [null]})], /No awards/],
	["captcha", [info(false, 0), rewards, ok({ is_risk: true })], /Captcha required/],
	["unconfirmed", [info(false, 0), rewards, ok({}), info(false, 0)], /could not be confirmed/],
	["next day", [info(false, 0), rewards, ok({}), info(true, 1, "2026-12-07")], /could not be confirmed/]
]) {
	test(`Petit Planet isolates ${label} to the affected account`, async t => {
		const { game, requests, replies } = await setup(t, [{ cookie: cookie("101").split("; stoken")[0] }, { cookie: cookie("202") }]);
		replies.push(ok({ list: []}), card("302"), ...responses, info(true, 1), rewards);
		await game.login();
		const result = await game.checkIn();
		assert.equal(result[0].failed, true);
		assert.match(result[0].result, reason);
		assert.equal(result[0].hoyolabUid, "101");
		assert.equal(result[0].characterUid, undefined);
		assert.equal(result[1].total, 1);
		assert.match(requests.at(-1).headers.cookie, /ltuid_v2=202/);
		assert.equal(replies.length, 0);
	});
}

test("Petit Planet renews during discovery and check-in with the shared Passport hook", async t => {
	const { game, requests, replies } = await setup(t);
	const renewal = token => ok({ tokens: [{ token_type: 2, token }, { token_type: 4, token: "synthetic-gift" }]});
	replies.push({ body: { retcode: -100 } }, renewal("new-discovery"), card("301"));
	await game.login();
	assert.match(game.accounts[0].cookie, /ltoken_v2=new-discovery/);
	replies.push({ body: { retcode: -100 } }, renewal("new-check-in"), info(true, 1), rewards);
	assert.equal((await game.checkIn())[0].total, 1);
	assert.match(requests[5].headers.cookie, /ltoken_v2=new-check-in/);
	assert.match(requests[6].headers.cookie, /ltoken_v2=new-check-in/);
	assert.equal(requests.filter(({ url }) => url.href === HoyoLab.webAPI).length, 2);
});

test("Petit Planet check-in routes by account even when the displayed character UID collides", async t => {
	const { game, replies } = await setup(t, [
		{ cookie: cookie("101"), allowedPlatforms: [2, 4]},
		{ cookie: cookie("202"), allowedPlatforms: [1, 3]}
	]);
	replies.push(card("301"), card("301"));
	await game.login();
	const deliveries = [];
	Platform.list = ["discord", "telegram", "webhook", "gotify"].map((name, i) => ({
		id: i + 1,
		name,
		send: async message => deliveries.push([name, message])
	}));
	for (const [mode, destinations] of [["all", ["gotify", "telegram", "webhook"]], ["failures", ["webhook"]], ["none", []]]) {
		app.Config.get = name => name === "notifications" ? { checkIn: mode } : "it-it";
		replies.push(info(true, 1), rewards, { body: { retcode: -10002 } });
		await require("../crons/check-in/index.js").code({ gameName: "petit" });
		assert.deepEqual(deliveries.splice(0).map(([name]) => name), destinations);
	}
	replies.push(info(true, 1), rewards, { body: { retcode: -10002 } });
	await require("../crons/missed-check-in/index.js").code({ gameName: "petit" });
	assert.equal(replies.length, 0);
	replies.push(info(true, 1), rewards, { body: { retcode: -10002 } });
	const manual = require("../commands/checkin/index.js");
	assert.ok(manual.params[0].choices.some(({ value }) => value === "petit"));
	assert.match((await manual.run({ platform: { id: 0 } }, "petit")).reply, /Petit Planet/);
	const interaction = { deferReply: async () => {}, editReply: async data => deliveries.push(["discord", data]) };
	replies.push(info(true, 1), rewards, { body: { retcode: -10002 } });
	await manual.run({ interaction, platform: { id: 1, name: "Discord" } }, "petit");
	assert.deepEqual(deliveries.map(([name, data]) => [name, data.embeds?.[0].title ?? data.title]), [
		["discord", "❌ Check-In Errors"], ["webhook", "❌ Check-In Errors"]
	]);
	deliveries.length = 0;
	replies.push(info(true, 1), rewards, { body: { retcode: -10002 } });
	await manual.run({ platform: Platform.get(2) }, "petit");
	assert.deepEqual(deliveries.map(([name]) => name), ["telegram"]);
	assert.match(deliveries[0][1], /Petit Planet/);

	for (const command of ["redeem", "stamina", "expedition", "notes", "diary", "hilichurl", "mimo"]) {
		const entry = require(`../commands/${command}/index.js`);
		assert.ok(entry.params.every(param => !param.choices?.some(({ value }) => value === "petit")));
	}
	assert.equal((await HoyoLab.redeemCode("petit", game.accounts[0].uid, "SYNTHETIC")).success, false);
});
