const assert = require("node:assert/strict");
const { test } = require("node:test");
const { normalizeNotesAlerts, enabledNotesAlerts } = require("../hoyolab-modules/notes-alert-settings.js");
const planNotesAlerts = require("../hoyolab-modules/notes-alert-plan.js");
const { SmartNotes } = require("../hoyolab-modules/smart-notes.js");
const { staminaTiming } = require("../hoyolab-modules/notes-stamina-timing.js");

const ongoing = remaining_time => ({ status: "Ongoing", remaining_time });
const finished = { status: "Finished", remaining_time: 0 };
const normal = (notesAlerts, game = "genshin") => normalizeNotesAlerts({ notesAlerts }, game, 200);
const stamina = (currentStamina, recoveryTime) => ({ currentStamina, maxStamina: 200, recoveryTime });
const realm = (currentCoin, recoveryTime) => ({ currentCoin, maxCoin: 100, recoveryTime });

test("smart Notes parses threshold units, migrates legacy settings and applies job filters", () => {
	const rules = normal({ stamina: ["90%", "30m", "1h30m", 180, "100%", "full"], expedition: [1, "50%", "all"], realmCurrency: "full" });
	assert.deepEqual(rules.stamina, [
		{ unit: "percent", value: 90 },
		{ unit: "time", value: 1800 },
		{ unit: "time", value: 5400 },
		{ unit: "count", value: 180 },
		{ unit: "maximum", value: 0 }
	]);
	assert.deepEqual(enabledNotesAlerts(rules, { whitelist: ["realm-currency"]}), { realmCurrency: rules.realmCurrency });
	assert.deepEqual(enabledNotesAlerts(rules, { blacklist: ["stamina", "expedition"]}), { realmCurrency: rules.realmCurrency });
	assert.deepEqual(normalizeNotesAlerts({
		stamina: { check: true, threshold: 179.1, persistent: true },
		expedition: { check: true, persistent: true },
		realm: { check: false }
	}, "genshin", 200), normal({ stamina: 180, expedition: "all" }));
	assert.deepEqual(normalizeNotesAlerts({ notesAlerts: {}, stamina: { check: true, threshold: 180 } }, "genshin", 200), {});
	for (const bad of [null, [], { stamina: ["0%"]}, { stamina: ["101%"]}, { stamina: [201]}, { expedition: [0]}]) {
		assert.throws(() => normal(bad), /notesAlerts/u);
	}
	assert.throws(() => normal({ expedition: "all" }, "nap"), /unavailable/u);
	assert.throws(() => normal({ realmCurrency: "full" }, "starrail"), /unavailable/u);
});

test("smart Notes plans absolute, percentage and time thresholds against fresh countdowns", () => {
	const rules = normal({ stamina: [180, "95%", "30m", "full"], realmCurrency: [75, "90%", "30m", "full"]});
	const data = { stamina: stamina(160, 18_900), realm: realm(50, "3600") };
	const plan = planNotesAlerts(data, rules, {}, staminaTiming.genshin);
	assert.deepEqual(plan.deadlines, [9300, 14_100, 17_100, 18_900, 1800, 2880, 1800, 3600]);
	assert.deepEqual(plan.alerts, []);
	assert.equal(plan.rediscovery, Infinity);

	const reached = planNotesAlerts({ stamina: stamina(198, 480), realm: realm(90, "800") }, rules, {}, staminaTiming.genshin);
	assert.deepEqual(reached.alerts.map(alert => alert.reachedNow), [
		["count:180", "percent:95", "time:1800"],
		["count:75", "percent:90", "time:1800"]
	]);
	assert.deepEqual(reached.deadlines, [480, 480, 800]);
});

test("smart Notes uses the expedition order statistic and confirms counts independently of countdowns", () => {
	const rules = normal({ expedition: [1, "50%", "all", "30m"]});
	const plan = planNotesAlerts({ expedition: { list: [ongoing("3600"), ongoing(180), ongoing(120)]} }, rules, {}, staminaTiming.genshin);
	assert.deepEqual(plan.deadlines, [120, 180, 3600, 1800]);
	const partial = planNotesAlerts({ expedition: { list: [ongoing(""), finished, finished]} }, rules, {}, staminaTiming.genshin);
	assert.deepEqual(partial.alerts[0].reachedNow, ["count:1", "percent:50"]);
	assert.deepEqual(partial.deadlines, []);
	const last = planNotesAlerts({ expedition: { list: [ongoing(900), finished, finished]} }, rules, {
		expedition: partial.alerts[0].reachedNow
	}, staminaTiming.genshin);
	assert.deepEqual(last.alerts[0].reachedNow, ["time:1800"]);
	const empty = planNotesAlerts({ expedition: { list: []} }, rules, { expedition: ["maximum:0"]}, staminaTiming.genshin);
	assert.deepEqual(empty.alerts, []);
	assert.deepEqual(empty.fired, { expedition: []});
});

test("missing and implausible countdowns cannot confirm or rearm a time threshold", () => {
	const rules = normal({ stamina: ["10m", 180], realmCurrency: ["30m"]});
	const fired = { stamina: ["time:600", "count:180"], realmCurrency: ["time:1800"]};
	const { alerts, deadlines, fired: result } = planNotesAlerts({
		stamina: stamina(150, 0), realm: realm(0, 0)
	}, rules, fired, staminaTiming.genshin);
	assert.deepEqual(alerts, []);
	assert.deepEqual(deadlines, []);
	assert.deepEqual(result, { stamina: ["time:600"], realmCurrency: ["time:1800"]});
});

function scenario (rules, { game = "genshin", random = () => 0 } = {}) {
	let now = 1_000_000;
	const cache = new Map();
	const timers = new Map();
	const alerts = [];
	const requests = [];
	const replies = [];
	let scheduler;
	const account = { uid: "1", region: "os_euro", cookie: "synthetic", notesAlerts: rules };
	const platform = {
		name: game,
		async notes (character, options) {
			requests.push({ character, options, now });
			const data = replies.shift();
			if (!data) {
				return { success: false };
			}
			await scheduler.observe(scheduler.registration(platform, account), data, now, account.cookie);
			return { success: true };
		}
	};
	const start = options => {
		scheduler?.configure([]);
		scheduler = new SmartNotes({
			now: () => now,
			random,
			setTimer: (run, delay) => {
				const timer = Symbol();
				timers.set(timer, { time: now + delay, run });
				return timer;
			},
			clearTimer: timer => timers.delete(timer),
			cache: () => ({ get: key => structuredClone(cache.get(key)), set: ({ key, value }) => cache.set(key, structuredClone(value)) }),
			destinations: () => [{}],
			send: async (_, __, alert) => {
				alerts.push(alert);
				return true;
			}
		});
		scheduler.configure([{ account, platform }], {}, options);
	};
	const advance = async seconds => {
		const target = now + seconds * 1000;
		for (const [timer, { time, run }] of timers) {
			if (time <= target) {
				timers.delete(timer);
				now = time;
				await run();
			}
		}
		now = target;
	};
	const observe = async data => await scheduler.observe(scheduler.registration(platform, account), data, now, account.cookie);
	return { start, requests, replies, advance, alerts, observe, cache, account };
}

test("shared timer coalesces predicted events, suppresses stale alerts and persists the next deadline", async () => {
	const state = scenario(normal({ stamina: "full", expedition: 1, realmCurrency: "full" }));
	state.start();
	await state.observe({ stamina: stamina(199, 300), expedition: { list: [ongoing(350), ongoing(600)]}, realm: realm(80, 370) });
	await state.advance(369);
	assert.equal(state.requests.length, 0);
	state.start();
	state.replies.push({ stamina: stamina(150, 23_950), expedition: { list: [finished, ongoing(230)]}, realm: realm(100, 0) });
	await Promise.resolve();
	await Promise.resolve();
	await state.advance(1);
	assert.equal(state.requests.length, 1);
	assert.deepEqual(state.alerts.map(alert => alert.type), ["expedition", "realmCurrency"]);
	assert.ok(state.cache.size > 0);
	await state.observe({ stamina: stamina(150, 23_950), expedition: { list: [finished, ongoing(230)]}, realm: realm(100, 0) });
	assert.equal(state.alerts.length, 2);
});

test("startup reads fresh Notes and reports current progress once even for previously delivered thresholds", async () => {
	const state = scenario(normal({ stamina: [160, 180, "full"]}));
	state.start();
	await state.observe({ stamina: stamina(160, 19_200) });
	await state.observe({ stamina: stamina(180, 9600) });
	await state.advance(4200);
	assert.equal(state.requests.length, 0);

	state.start({ startup: true });
	state.replies.push({ stamina: stamina(190, 4800) });
	await Promise.resolve();
	await Promise.resolve();
	await state.advance(0);
	assert.equal(state.requests.length, 1);
	assert.deepEqual(state.requests[0].options, { fresh: true });
	assert.deepEqual(state.alerts.map(({ value, reachedNow }) => [value, reachedNow]), [
		[160, ["count:160"]], [180, ["count:180"]], [190, ["count:160", "count:180"]]
	]);

	state.start();
	await state.observe({ stamina: stamina(190, 4800) });
	assert.equal(state.alerts.length, 3);
	await state.observe({ stamina: stamina(200, 0) });
	assert.deepEqual(state.alerts[3].reachedNow, ["maximum:0"]);
	assert.equal(state.alerts.length, 4);
});

test("startup waits for a successful refresh and a below-threshold result rearms the alert", async () => {
	const state = scenario(normal({ stamina: [160, 180, "full"]}));
	state.start();
	await state.observe({ stamina: stamina(160, 19_200) });

	state.start({ startup: true });
	await Promise.resolve();
	await Promise.resolve();
	await state.advance(0);
	assert.equal(state.requests.length, 1);
	assert.equal(state.alerts.length, 1);

	state.replies.push({ stamina: stamina(150, 24_000) });
	await state.advance(60);
	assert.equal(state.requests.length, 2);
	assert.equal(state.alerts.length, 1);
	await state.observe({ stamina: stamina(160, 19_200) });
	assert.deepEqual(state.alerts[1].reachedNow, ["count:160"]);
});

test("a fresh external update replaces the pending timer and failures back off", async () => {
	const state = scenario(normal({ stamina: [180, "full"]}));
	state.start();
	await state.observe({ stamina: stamina(199, 300) });
	assert.equal(state.alerts.length, 1);
	await state.advance(200);
	await state.observe({ stamina: stamina(190, 3600) });
	await state.advance(300);
	assert.equal(state.requests.length, 0);
	await state.advance(3300);
	assert.equal(state.requests.length, 1);
	await state.advance(59);
	assert.equal(state.requests.length, 1);
	state.replies.push({ stamina: stamina(200, 0) });
	await state.advance(1);
	assert.equal(state.requests.length, 2);
	assert.deepEqual(state.alerts.map(alert => alert.reachedNow), [["count:180"], ["maximum:0"]]);
});

test("an observed drop rearms a notification and removal cancels its scheduled verification", async () => {
	const state = scenario(normal({ stamina: "full" }));
	state.start();
	await state.observe({ stamina: stamina(200, 0) });
	await state.observe({ stamina: stamina(199, 300) });
	await state.observe({ stamina: stamina(200, 0) });
	assert.equal(state.alerts.length, 2);
	state.account.notesAlerts = {};
	state.start();
	await state.advance(24 * 3600);
	assert.equal(state.requests.length, 0);
});

test("three unchanged completed conditions share each stamina rediscovery request", async () => {
	const state = scenario(normal({ stamina: "full", expedition: "all", realmCurrency: "full" }));
	const data = { stamina: stamina(200, 0), expedition: { list: [finished]}, realm: realm(100, 0) };
	state.replies.push(...new Array(21).fill(data));
	state.start();
	await Promise.resolve();
	await Promise.resolve();
	await state.advance(24 * 3600 - 1);
	assert.equal(state.requests.length, 21);
	assert.deepEqual(state.alerts.map(alert => alert.type), ["stamina", "expedition", "realmCurrency"]);
});

test("full stamina has a jittered rediscovery deadline based on the minimum spend in each game", async () => {
	for (const [game, maximum, beforeRecovery] of [["genshin", 200, 4320], ["starrail", 300, 3240], ["nap", 240, 6840]]) {
		const state = scenario(normal({ stamina: "full" }, game), { game, random: () => 0.5 });
		const snapshot = currentStamina => ({ stamina: {
			currentStamina, maxStamina: maximum, recoveryTime: currentStamina === maximum ? 0 : 4800
		} });
		state.start();
		await state.observe(snapshot(maximum));
		state.replies.push(snapshot(maximum - staminaTiming[game].minSpend));
		await state.advance(beforeRecovery - 17);
		assert.equal(state.requests.length, 0, game);
		await state.advance(1);
		assert.equal(state.requests.length, 1, game);
		assert.equal(state.alerts.length, 1, game);
		state.replies.push(snapshot(maximum));
		await state.advance(4814);
		assert.equal(state.requests.length, 1, game);
		await state.advance(1);
		assert.equal(state.requests.length, 2, game);
		assert.equal(state.alerts.length, 2, game);
	}
});

test("rediscovery is faster when a minimum spend barely falls below a reached threshold", () => {
	const rules = normal({ stamina: [180, "full"]});
	const result = planNotesAlerts({ stamina: stamina(189, 5280) }, rules, {}, staminaTiming.genshin);
	assert.equal(result.rediscovery, 90);
	assert.deepEqual(result.deadlines, [5280]);
});

test("observing full stamina clears a time threshold for the next recovery cycle", async () => {
	const state = scenario(normal({ stamina: "2h" }));
	state.start();
	await state.observe({ stamina: stamina(199, 300) });
	state.replies.push({ stamina: stamina(200, 0) });
	await state.advance(300);
	assert.equal(state.requests.length, 1);
	await state.observe({ stamina: stamina(190, 4800) });
	assert.equal(state.alerts.length, 2);
});

test("time alerts accept exactly five minutes and require an upcoming completion", () => {
	for (const type of ["stamina", "expedition", "realmCurrency"]) {
		assert.throws(() => normal({ [type]: "4m59s" }), /5m/u);
		assert.deepEqual(normal({ [type]: "300s" })[type], [{ unit: "time", value: 300 }]);
	}
	const rules = normal({ stamina: ["5m", "full"]});
	assert.deepEqual(planNotesAlerts({ stamina: stamina(199, 300) }, rules, {}, staminaTiming.genshin).alerts[0].reachedNow, ["time:300"]);
	assert.deepEqual(planNotesAlerts({ stamina: stamina(200, 0) }, rules, {}, staminaTiming.genshin).alerts[0].reachedNow, ["maximum:0"]);
	assert.deepEqual(planNotesAlerts({ stamina: stamina(null, 0) }, rules, { stamina: ["maximum:0"]}, staminaTiming.genshin).fired,
		{ stamina: ["maximum:0"]});
});

test("a failed destination is retried on a fresh confirmation without repeating successful delivery", async () => {
	const account = { uid: "synthetic", region: "os_euro", cookie: "synthetic", notesAlerts: normal({ stamina: "full" }) };
	const platform = { name: "genshin", config: { regenRate: 480 } };
	const destinations = [{ id: 1, name: "telegram" }, { id: 2, name: "telegram" }];
	const attempts = [];
	let available = false;
	const scheduler = new SmartNotes({
		setTimer: () => 1,
		clearTimer: () => {},
		cache: () => null,
		destinations: () => destinations,
		send: async (_, __, ___, destination) => {
			attempts.push(destination.id);
			return destination.id === 1 || available;
		}
	});
	scheduler.configure([{ account, platform }]);
	const data = { stamina: stamina(200, 0) };
	const observe = () => scheduler.observe(scheduler.registration(platform, account), data, Date.now(), account.cookie);
	await observe();
	available = true;
	await observe();
	await observe();
	assert.deepEqual(attempts, [1, 2, 2]);
});

test("duplicate roles reject the candidate and leave the previous Notes registration active", () => {
	const first = { uid: "synthetic", region: "os_euro", notesAlerts: normal({ stamina: "full" }) };
	const platform = { name: "genshin" };
	const scheduler = new SmartNotes({
		setTimer: () => 1, clearTimer: () => {}, cache: () => null, destinations: () => [{}]
	});
	scheduler.configure([{ account: first, platform }]);
	const previous = scheduler.registration(platform, first);
	const duplicate = { ...first, notesAlerts: normal({ stamina: 150 }) };
	assert.throws(() => scheduler.configure([{ account: first, platform }, { account: duplicate, platform }]), /only once/u);
	assert.equal(scheduler.registration(platform, first), previous);
	scheduler.configure([{ account: first, platform }, { account: { ...duplicate, region: "os_asia" }, platform }]);
});

test("superseded observations still rearm a later cycle without sending stale alerts", async () => {
	const state = scenario(normal({ stamina: "full" }));
	state.start();
	await state.observe({ stamina: stamina(200, 0) });
	await Promise.all([
		state.observe({ stamina: stamina(199, 300) }),
		state.observe({ stamina: stamina(200, 0) })
	]);
	assert.equal(state.alerts.length, 2);
});
