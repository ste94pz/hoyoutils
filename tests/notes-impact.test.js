const assert = require("node:assert/strict");
const { test } = require("node:test");
const calculate = require("../setup/notes-impact.js");

const start = Date.UTC(2026, 10, 30);
const zenless = { type: "zenless",
	data: [{ withCookie: true,
		withDestination: true,
		notesAlerts: { stamina: ["full", "100%", "30m"]} }]};
const genshin = { type: "genshin",
	data: [
		{ withCookie: true, withDestination: true, notesAlerts: { expedition: ["all"]}, dailiesCheck: false },
		{ withCookie: true, withDestination: false, notesAlerts: { stamina: [160]}, weekliesCheck: false },
		{ withCookie: false, withDestination: true, notesAlerts: { stamina: ["full"]} }
	]};

test("Notes impact groups smart checks by character and regional reminder opportunities by game", () => {
	const { games, days } = calculate({
		accounts: [genshin, zenless],
		crons: { blacklist: ["expedition", "howl-scratch-card"]}
	}, start);
	assert.equal(days, 7);
	assert.deepEqual(games, {
		genshin: { characters: 2, thresholds: 0, smart: 0, refresh: [0, 0], dailies: 7, weeklies: 1, howl: 0, shop: [0, 0]},
		zenless: { characters: 1, thresholds: 2, smart: 89, refresh: [0, 0], dailies: 7, weeklies: 1, howl: 0, shop: [168, 168]}
	});
});

test("Notes impact counts polling opportunities per character in each schedule mode", () => {
	const refreshCount = notesRefresh => calculate({
		accounts: [genshin], crons: { whitelist: ["notes-refresh"], notesRefresh }
	}, start).games.genshin.refresh;
	assert.deepEqual(refreshCount({ mode: "cron", expression: "0 */30 * * * *" }), [672, 672]);
	assert.deepEqual(refreshCount({ mode: "interval", min: "30m", max: "1h" }), [336, 672]);
	assert.deepEqual(refreshCount({ mode: "daily-window", start: "23:00", end: "02:00" }), [14, 14]);
});

test("Notes impact uses actual cron fields and summarizes randomized shop schedules", () => {
	const accounts = [zenless];
	const shopCount = shopStatus => calculate({ accounts, crons: { whitelist: ["shop-status"], shopStatus } }, start).games.zenless.shop;
	assert.deepEqual(shopCount("*/15 * * * * *"), [40_320, 40_320]);
	assert.deepEqual(shopCount({ mode: "cron", expression: "0 9 * * 1-5" }), [5, 5]);
	assert.deepEqual(shopCount({ mode: "interval", min: "30m", max: "1h" }), [168, 336]);
	assert.deepEqual(shopCount({ mode: "daily-window", start: "23:00", end: "02:00" }), [7, 7]);
	const off = { ...zenless, data: [{ ...zenless.data[0], shopStatus: false }]};
	assert.deepEqual(calculate({ accounts: [off]}, start).games.zenless.shop, [0, 0]);
});
