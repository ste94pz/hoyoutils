const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { createRequire } = require("node:module");
const JSON5 = require("json5");
const schedulerModule = require("../crons/randomized-scheduler.js");

const initialize = (crons, definitions = {}, internet = require("../object/internet-connection.js"), activeGames = []) => {
	const fixed = [];
	const context = {
		module: { exports: {} },
		app: {
			Utils: { convertCase: name => name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()) },
			Logger: { info: () => {} }
		},
		require: (name) => {
			if (name === "../localization/index.js") {
				return require(name);
			}
			if (name === "cron") {
				return { CronJob: class {
					constructor (expression, code, onComplete, start, timeZone) {
						Object.assign(this, { expression, code, timeZone });
						fixed.push(this);
						if (start) {
							this.start();
						}
					}

					start () {
						this.starts = (this.starts ?? 0) + 1;
						this.running = true;
					}
				} };
			}
			if (name === "./randomized-scheduler.js") {
				return schedulerModule;
			}
			if (name === "../object/internet-connection.js") {
				return internet;
			}
			if (definitions[name]) {
				return definitions[name];
			}
			if (name === "./notes-refresh/index.js") {
				return require("../crons/notes-refresh/index.js");
			}
			return { name: name.split("/")[1], expression: "0 * * * * *", code: () => "existing code" };
		}
	};
	vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../crons/index.js"), "utf8"), context);
	return { jobs: context.module.exports.initCrons(activeGames, crons), fixed };
};

test("fixed cron ticks during one outage resume as a single run", async () => {
	let resolve;
	const promise = new Promise(done => {
		resolve = done;
	});
	let runs = 0;
	const result = initialize({ whitelist: ["check-in"]}, {
		"./check-in/index.js": {
			name: "check-in",
			expression: "* * * * *",
			code: () => ++runs
		}
	}, { waitForRecovery: () => promise });
	const [job] = result.fixed;
	job.start();
	const first = job.code();
	job.code();
	job.code();
	assert.equal(runs, 0);
	resolve();
	await first;
	assert.equal(runs, 1);
});

test("Notes polling is opt-in and uses the selected schedule for supported games", () => {
	const whitelist = ["notes-refresh"];
	const games = ["genshin", "honkai", "nap", "starrail", "tot", "nap"];
	const jobsFor = notesRefresh => initialize({ whitelist, notesRefresh }, {}, undefined, games).jobs;
	assert.equal(jobsFor(null).length, 0);
	assert.equal(jobsFor(undefined).length, 0);
	assert.throws(() => jobsFor({ mode: "wrong" }), /crons.notesRefresh/u);
	const [fixed] = jobsFor({ mode: "cron", expression: "0 */20 * * * *" });
	assert.equal(fixed.job.expression, "0 */20 * * * *");
	for (const schedule of [
		{ mode: "interval", min: "30m", max: "1h" },
		{ mode: "daily-window", start: "23:00", end: "02:00" }
	]) {
		const [randomized] = jobsFor(schedule);
		assert.deepEqual(Array.from(randomized.jobs, job => job.name), ["notesRefresh:genshin", "notesRefresh:nap", "notesRefresh:starrail"]);
		assert.ok(randomized.jobs.every(job => job.options === schedule));
	}
	assert.equal(initialize({ blacklist: whitelist, notesRefresh: { mode: "wrong" } }).jobs.length, 9);
});

test("Notes polling refreshes each character and skips overlapping fixed runs", async t => {
	const { code } = require("../crons/notes-refresh/index.js");
	const calls = [];
	let finish;
	const pending = new Promise(resolve => {
		finish = resolve;
	});
	const platform = (name, ...accounts) => ({
		name,
		accounts,
		async notes (account, options) {
			calls.push([account, options]);
			if (account === "genshin1") {
				await pending;
			}
		}
	});
	const previous = globalThis.app;
	t.after(() => {
		globalThis.app = previous;
	});
	globalThis.app = {
		HoyoLab: { list: [platform("genshin", "genshin1"), platform("genshin", "genshin2"), platform("nap", "zzz"), platform("honkai", "hi3")]}
	};
	const fixed = code();
	await code();
	assert.deepEqual(calls, [["genshin1", { fresh: true }]]);
	finish();
	await fixed;
	await code({ gameName: "nap" });
	assert.deepEqual(calls, [
		["genshin1", { fresh: true }],
		["genshin2", { fresh: true }],
		["zzz", { fresh: true }],
		["zzz", { fresh: true }]
	]);
});

test("legacy strings and cron mode preserve fixed definitions and overrides", () => {
	for (const checkIn of ["0 0 1 * * *", { mode: "cron", expression: "0 0 1 * * *" }]) {
		const result = initialize({ checkIn });
		assert.equal(result.fixed.length, 9);
		assert.equal(result.fixed[0].expression, "0 0 1 * * *");
		assert.ok(result.fixed.every(job => job.starts === undefined));
		assert.equal(result.fixed[0].code(), "existing code");
		assert.equal(result.jobs[0].name, "check-in");
		assert.equal(result.jobs[0].job, result.fixed[0]);
		assert.deepEqual(Array.from(result.jobs, entry => entry.job), result.fixed);
		assert.equal(Object.hasOwn(result.jobs, "job"), false);
	}
	assert.equal(initialize({}).fixed.length, 9);
	assert.equal(initialize({ giftCodeRedeem: { mode: "retired" }, blacklist: ["gift-code-redeem"]}).fixed.length, 9);
	assert.equal(initialize({ whitelist: ["gift-code-redeem"]}).fixed.length, 0);
	assert.equal(initialize({ updateCookie: { mode: "retired" } }).fixed.length, 9);
	assert.equal(initialize({ whitelist: ["update-cookie"]}).fixed.length, 0);
	assert.throws(() => initialize({ checkIn: { mode: "interval", min: "299s", max: "1h" } }), /crons.checkIn:.*at least 5 minutes/);
	assert.equal(initialize({ checkIn: "" }).fixed[0].expression, "0 * * * * *");
});

test("randomized modes replace selected crons and respect existing filters", () => {
	const settings = { checkIn: { mode: "interval", min: "30m", max: "1h" } };
	const result = initialize(settings);
	assert.equal(result.fixed.length, 8);
	assert.ok(result.jobs[0].jobs[0] instanceof schedulerModule.RandomizedScheduler);
	assert.equal(result.jobs[0].jobs[0].stopped, true); // Started only after clients initialize.
	assert.equal(result.jobs[0].jobs[0].code(), "existing code");
	assert.equal(initialize({ ...settings, blacklist: ["check-in"]}).jobs.length, 8);
	assert.equal(initialize({ ...settings, whitelist: ["code-redeem"]}).fixed.length, 1);
	assert.throws(() => initialize({ blacklist: ["check-in"], whitelist: ["code-redeem"]}));
	assert.throws(() => initialize({ checkIn: { mode: "unknown" } }), /mode must be/);
	assert.throws(() => initialize({ randomization: settings }), /Move crons.randomization/);
	assert.equal(initialize({ checkIn: { mode: "daily-window", start: "23:00", end: "01:00" } }).fixed.length, 8);
});

test("one randomized schedule draws, executes and persists independently for each game", async () => {
	const calls = [];
	const checkIn = require("../crons/check-in/index.js");
	const crons = {
		whitelist: ["check-in"],
		checkIn: { mode: "interval", min: "30m", max: "1h" }
	};
	const definitions = { "./check-in/index.js": { ...checkIn, code: ({ gameName }) => calls.push(gameName) } };
	const result = initialize(crons, definitions, undefined, ["genshin", "nap", "genshin"]);
	const [genshin, zenless] = result.jobs[0].jobs;
	assert.equal(result.jobs[0].jobs.length, 2);
	assert.equal(result.fixed.length, 0);
	const stored = new Map();
	let now = new Date(2026, 10, 24, 12).getTime();
	const cache = {
		get: async key => structuredClone(stored.get(key)),
		set: async ({ key, value }) => stored.set(key, structuredClone(value))
	};
	for (const [job, sample] of [[genshin, 0], [zenless, 0.5]]) {
		Object.assign(job, { cache, now: () => now, random: () => sample, setTimer: () => {} });
		await job.start();
	}
	assert.equal(stored.get("scheduler:checkIn:genshin").nextRunAt, now + 30 * 60000);
	assert.equal(stored.get("scheduler:checkIn:nap").nextRunAt, now + 45 * 60000);
	now += 30 * 60000;
	await genshin.tick();
	await zenless.tick();
	assert.deepEqual(calls, ["genshin"]);
	now += 15 * 60000;
	await zenless.tick();
	assert.deepEqual(calls, ["genshin", "nap"]);
	assert.equal(stored.get("scheduler:checkIn:genshin").nextRunAt, now + 15 * 60000);
	assert.equal(stored.get("scheduler:checkIn:nap").nextRunAt, now + 45 * 60000);
});

test("default config uses cron objects with unchanged expressions", () => {
	const config = JSON5.parse(fs.readFileSync(path.join(__dirname, "../default.config.json5"), "utf8"));
	const result = initialize(config.crons);
	assert.equal(result.fixed.length, 9);
	assert.equal(result.fixed[0].expression, "0 0 0 * * *");
	assert.equal(result.fixed[3].expression, "0 0 11 * * *");
	assert.equal(initialize({ whitelist: ["stamina", "expedition", "realm-currency"]}).jobs.length, 0);
	assert.equal(Object.hasOwn(config.crons, "randomization"), false);
});

test("excluded jobs do not validate their unused schedules or jitter", () => {
	const invalidSchedules = ["invalid", { mode: "unknown" }, { mode: "interval", min: "1s", max: "1h" }];
	for (const checkIn of invalidSchedules) {
		assert.equal(initialize({ whitelist: ["code-redeem"], checkIn }).jobs.length, 1);
		assert.equal(initialize({ blacklist: ["check-in"], checkIn }).jobs.length, 8);
		assert.throws(() => initialize({ checkIn }), /crons.checkIn/);
	}
	assert.equal(initialize({ whitelist: ["code-redeem"], mimo: { mode: "interval", min: "30m", max: "1h" }, mimoJitter: 10 }).jobs.length, 1);
});

test("internal fixed schedules ignore legacy strings and reject schedule objects", () => {
	for (const [name, key] of [["dailies-reminder", "dailiesReminder"], ["howl-scratch-card", "howlScratchCard"], ["weeklies-reminder", "weekliesReminder"]]) {
		const result = initialize({ whitelist: [name], [key]: "ignored invalid legacy expression" });
		assert.equal(result.fixed.length, 1);
		assert.equal(result.jobs[0].name, key);
		assert.equal(result.jobs[0].job, result.fixed[0]);
		assert.equal(result.fixed[0].expression, "0 * * * * *");
		assert.equal(result.fixed[0].code(), "existing code");
		for (const options of [{ mode: "interval", min: "30m", max: "1h" }, { mode: "daily-window", start: "00:30", end: "02:00" }, { mode: "cron", expression: "0 0 1 * * *" }]) {
			assert.throws(() => initialize({ whitelist: [name], [key]: options }), /built-in fixed schedule/);
			assert.equal(initialize({ whitelist: ["code-redeem"], [key]: options }).jobs.length, 1);
		}
	}
});

test("setup round-trips advanced cron and Telegram webhook settings", () => {
	const html = fs.readFileSync(path.join(__dirname, "../setup/config/index.html"), "utf8");
	const elements = new Map();
	const parseElements = (markup) => {
		for (const [, id] of markup.matchAll(/\bid="([^"]+)"/g)) {
			assert.equal(elements.has(id), false, `Duplicate element ID: ${id}`);
			elements.set(id, { value: "", placeholder: "", addEventListener: () => {} });
		}
	};
	parseElements(html.split("<script>")[0]);
	Object.defineProperty(elements.get("cronSchedules"), "innerHTML", { set: parseElements });
	let exported;
	const document = {
		getElementById: id => elements.get(id),
		querySelectorAll: () => [],
		createElement: () => ({ click: () => {} }),
		body: { appendChild: () => {}, removeChild: () => {} }
	};
	const context = vm.createContext({
		document,
		HoyoLabI18n: require("../localization/index.js"),
		updateLanguage: () => {},
		Blob,
		URL: { createObjectURL: () => "blob:test" },
		JSON5: { stringify: value => {
			exported = JSON5.parse(JSON5.stringify(value));
			return "";
		} }
	});
	vm.runInContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], context);
	const crons = {
		expedition: { mode: "interval", min: "5m30s", max: "1h30m" },
		checkIn: { mode: "daily-window", start: "00:30", end: "02:00" },
		stamina: { mode: "cron", expression: "0 */30 * * * *" },
		mimoRestock: false,
		mimoJitter: 10,
		hilichurlJitter: 20,
		mimo: { mode: "cron", expression: "0 0 */6 * * *" },
		notesRefresh: { mode: "interval", min: "15m", max: "30m" },
		futureOption: { keep: true }
	};
	context.applyCronConfig({ ...crons, giftCodeRedeem: "0 */3 * * *" });
	const webhook = { host: "0.0.0.0", port: 9876, secretToken: "synthetic_webhook_secret" };
	context.applyPlatformConfig([{ type: "telegram", mode: "webhook", chatId: -42, webhook }]);
	context.generateConfig();
	const telegram = () => exported.platforms.find(platform => platform.type === "telegram");
	assert.equal(telegram().mode, "webhook");
	assert.equal(telegram().chatId, -42);
	assert.deepEqual(telegram().webhook, webhook);
	for (const [key, value] of Object.entries(crons)) {
		assert.deepEqual(exported.crons[key], ["stamina", "expedition"].includes(key) ? undefined : value);
	}
	assert.equal(Object.hasOwn(exported.crons, "giftCodeRedeem"), false);
	context.applyCronConfig({});
	context.applyPlatformConfig([{ type: "telegram", chatId: 42 }]);
	context.generateConfig();
	assert.equal(telegram().mode, "polling");
	assert.equal(Object.hasOwn(telegram(), "webhook"), false);
	assert.equal(Object.hasOwn(exported.crons, "expedition"), false);
	assert.equal(Object.hasOwn(exported.crons, "futureOption"), false);
	assert.equal(exported.crons.notesRefresh, null);
	context.applyCronConfig({ checkIn: "0 0 3 * * *" });
	context.generateConfig();
	assert.deepEqual(exported.crons.checkIn, { mode: "cron", expression: "0 0 3 * * *" });
	document.getElementById("checkInCron").value = "0 0 4 * * *";
	context.generateConfig();
	assert.deepEqual(exported.crons.checkIn, { mode: "cron", expression: "0 0 4 * * *" });
	document.getElementById("checkInMode").value = "interval";
	context.updateCronFields("checkIn");
	assert.equal(document.getElementById("checkInCronFields").hidden, true);
	assert.equal(document.getElementById("checkInIntervalFields").hidden, false);
	context.generateConfig();
	assert.deepEqual(exported.crons.checkIn, { mode: "interval", min: "30m", max: "1h" });
	document.getElementById("checkInMode").value = "daily-window";
	context.generateConfig();
	assert.deepEqual(exported.crons.checkIn, { mode: "daily-window", start: "00:30", end: "02:00" });
	context.applyCronConfig({ checkIn: { mode: "daily-window", start: "23:00", end: "01:00" } });
	context.generateConfig();
	assert.deepEqual(exported.crons.checkIn, { mode: "daily-window", start: "23:00", end: "01:00" });
});

test("real cache persists scheduler state before returning across process restart", () => {
	const directory = fs.mkdtempSync("/tmp/hoyolab-scheduler-test-");
	const cachePath = path.join(__dirname, "../singleton/cache.js");
	try {
		const write = `const Cache = require(${JSON.stringify(cachePath)});
		(async () => {
			const cache = new Cache();
			await Promise.all(Array.from({ length: 10 }, (_, i) => cache.set({ key: 'game:' + i, value: i })));
			await cache.set({ key: 'scheduler:checkIn', value: { lastAttemptDate: '2026-09-05' }, durable: true });
			process.exit(0);
		})();`;
		execFileSync(process.execPath, ["-e", write], { cwd: directory });
		const read = `const Cache = require(${JSON.stringify(cachePath)});
		new Cache().get('scheduler:checkIn').then(value => console.log(JSON.stringify(value)));`;
		const value = execFileSync(process.execPath, ["-e", read], { cwd: directory, encoding: "utf8" });
		assert.deepEqual(JSON.parse(value), { lastAttemptDate: "2026-09-05" });
	}
	finally {
		fs.rmSync(directory, { recursive: true, force: true });
	}
});

test("Mimo restock schedules survive every primary schedule mode and retain game and timezone", () => {
	for (const mimo of [undefined,
		"0 0 */6 * * *",
		{ mode: "cron", expression: "0 0 */6 * * *" },
		{ mode: "interval", min: "30m", max: "1h" },
		{ mode: "daily-window", start: "00:30", end: "02:00" }]) {
		for (const mimoRestock of [undefined, false]) {
			const calls = [];
			const requireMimo = createRequire(path.join(__dirname, "../crons/mimo/index.js"));
			const context = { module: { exports: {} },
				require: requireMimo };
			vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../crons/mimo/index.js"), "utf8"), context);
			const definition = { ...context.module.exports, code: options => calls.push([options.gameName, options.restock]) };
			const definitions = { "./mimo/index.js": definition };
			const result = initialize({ whitelist: ["mimo"], mimo, mimoRestock }, definitions, undefined, ["genshin", "starrail", "nap"]);
			const restocks = result.jobs[0].additionalJobs;
			assert.equal(result.jobs.length, 1);
			if (mimo?.mode === "interval" || mimo?.mode === "daily-window") {
				const jobs = result.jobs[0].jobs;
				assert.deepEqual(Array.from(jobs, job => job.name), ["mimo:starrail", "mimo:nap"]);
				assert.ok(jobs.every(job => job instanceof schedulerModule.RandomizedScheduler && job.stopped));
			}
			else {
				assert.equal(result.jobs[0].job, result.fixed.at(-1));
				assert.equal(result.jobs[0].job.starts, undefined);
			}
			assert.equal(restocks.length, mimoRestock === false ? 0 : 2);
			assert.deepEqual(Array.from(restocks, job => [job.key, job.utcWeekday, job.options.start, job.options.end]),
				mimoRestock === false
					? []
					: [
						["scheduler:mimoRestock:starrail", 1, "11:00", "16:00"],
						["scheduler:mimoRestock:nap", 3, "11:00", "16:00"]
					]);
			for (const job of restocks) {
				assert.ok(job instanceof schedulerModule.RandomizedScheduler && job.stopped);
				job.code();
			}
			assert.deepEqual(calls, mimoRestock === false ? [] : [["starrail", true], ["nap", true]]);
			assert.equal(initialize({ blacklist: ["mimo"]}, definitions, undefined, ["starrail"]).jobs.some(job => job.name === "mimo"), false);
			const onlyZenless = initialize({ whitelist: ["mimo"], mimoRestock }, definitions, undefined, ["genshin", "nap"]);
			assert.deepEqual(Array.from(onlyZenless.jobs[0].additionalJobs, job => job.name),
				mimoRestock === false ? [] : ["mimoRestock:nap"]);
		}
	}
});
