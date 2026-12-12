const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { spawn } = require("node:child_process");
const { EventEmitter, once } = require("node:events");
const fs = require("node:fs");
const { mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } = require("node:fs");
const { createServer } = require("node:net");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { createInterface } = require("node:readline");
const { test } = require("node:test");
const JSON5 = require("json5");
const { createConfigurator } = require("../setup/server.js");

const tokenReference = "@secret:platform.1.token";

const draft = {
	language: "en-us",
	platforms: [{ id: 1, type: "gotify", active: true, url: "http://127.0.0.1", token: "synthetic-token" }],
	accounts: [{ active: false, type: "genshin" }],
	crons: { whitelist: ["retired-job"]},
	testNotification: { enabled: false }
};

function workspace (t, beforeClean) {
	const directory = mkdtempSync(join(tmpdir(), "hoyoutils-config-"));
	const config = join(directory, "custom.json5");
	const secrets = join(directory, "secrets.json5");
	t.after(async () => {
		await beforeClean?.();
		rmSync(directory, { recursive: true, force: true });
	});
	return { directory, config, secrets };
}

async function browser (t, path) {
	const { server, token } = createConfigurator(path);
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => new Promise(resolve => server.close(resolve)));
	const origin = `http://127.0.0.1:${server.address().port}`;
	const api = (draft, headers = {}, endpoint = "/api/config") => fetch(`${origin}${endpoint}`, {
		method: draft ? "PUT" : "GET",
		headers: { Origin: origin,
			Authorization: `Bearer ${token}`,
			...(draft && { "Content-Type": "application/json" }),
			...headers },
		body: draft && JSON.stringify(draft)
	});
	return { api, origin };
}

test("the web configurator creates split files, edits text losslessly and rejects stale saves", { timeout: 45_000 }, async t => {
	const work = workspace(t);
	const { api, origin } = await browser(t, work.config);
	const guided = await fetch(`${origin}/`);
	assert.equal(guided.status, 200);
	assert.match(await guided.text(), /id="guided"[\s\S]+data-panel="credentials"/u);
	const editor = await fetch(`${origin}/editor`);
	assert.equal(editor.status, 200);
	assert.match(await editor.text(), /<textarea id="config"[\s\S]+<textarea id="secrets"/u);
	assert.equal((await fetch(`${origin}/vendor/json5.js`)).status, 200);
	for (const script of ["/secret-references.js", "/localization/index.js", "/localization/it.js", "/setup/config/catalogs.js", "/setup/config/localization.js"]) {
		const response = await fetch(`${origin}${script}`);
		assert.equal(response.status, 200, script);
		assert.match(response.headers.get("content-type"), /^application\/javascript/u);
		await response.arrayBuffer();
	}
	assert.equal((await fetch(`${origin}/api/config`)).status, 401);
	assert.equal((await fetch(`${origin}/api/config/template`)).status, 401);
	const template = await api(undefined, {}, "/api/config/template");
	assert.equal(template.status, 200);
	assert.match((await template.json()).config, /accounts: \[/u);
	assert.equal((await api(undefined, { Origin: "http://other.example" })).status, 403);

	const initial = await (await api()).json();
	assert.equal(initial.config, null);
	const created = await api({ ...initial, config: JSON.stringify(draft) });
	assert.equal(created.status, 200);
	const saved = await created.json();
	assert.equal(JSON5.parse(saved.config).platforms[0].token, tokenReference);
	assert.doesNotMatch(readFileSync(work.config, "utf8"), /synthetic-token/u);
	assert.match(readFileSync(work.secrets, "utf8"), /synthetic-token/u);
	if (process.platform !== "win32") {
		assert.equal(statSync(work.secrets).mode & 0o777, 0o600);
	}

	const updated = { ...saved, config: `// operator comment\n${saved.config}`, secrets: `// credential note\n${saved.secrets}` };
	assert.equal((await api(updated)).status, 200);
	assert.equal(readFileSync(work.config, "utf8"), updated.config);
	assert.equal(readFileSync(work.secrets, "utf8"), updated.secrets);
	assert.equal((await api(saved)).status, 409);

	const current = await (await api()).json();
	const invalid = await api({ ...current, secrets: "{}" });
	assert.equal(invalid.status, 400);
	for (const changes of [{ accounts: []}, { platforms: []}, { crons: { dailiesReminderHour: 24 } }, { crons: { dailiesReminderMinute: 60 } }]) {
		const config = { ...JSON5.parse(current.config), ...changes };
		assert.equal((await api({ ...current, config: JSON.stringify(config) })).status, 400);
	}
	assert.equal(readFileSync(work.secrets, "utf8"), updated.secrets);
	assert.equal(readFileSync(work.config, "utf8"), updated.config);

	const rotated = await api({ ...current, config: current.config.replace(tokenReference, "editor-token") });
	assert.equal(rotated.status, 200);
	const result = await rotated.json();
	assert.equal(JSON5.parse(result.config).platforms[0].token, tokenReference);
	assert.equal(JSON5.parse(result.secrets)[tokenReference], "editor-token");
});

test("the configurator migrates legacy Notes on open and when saving a text draft", async t => {
	const work = workspace(t);
	const configuration = {
		...draft,
		platforms: [{ id: 1, type: "gotify", active: true, url: "http://127.0.0.1", token: tokenReference }],
		crons: { stamina: "retired", whitelist: ["stamina"]},
		accounts: [{ type: "genshin", active: false, data: [{ stamina: { check: true, threshold: 160, persistent: true } }]}]
	};
	writeFileSync(work.config, JSON.stringify(configuration));
	const secretText = `// keep\n${JSON5.stringify({ [tokenReference]: "synthetic-token" })}\n`;
	writeFileSync(work.secrets, secretText, { mode: 0o600 });
	const { api } = await browser(t, work.config);
	const first = await api();
	assert.equal(first.status, 200);
	const current = await first.json();
	assert.deepEqual(JSON5.parse(current.config).accounts[0].data[0], { notesAlerts: { stamina: [160]} });
	assert.deepEqual(JSON5.parse(current.config).crons, { whitelist: ["stamina"]});
	assert.equal(readFileSync(work.config, "utf8"), current.config);

	const updated = await api({ ...current, config: JSON.stringify(configuration) });
	assert.equal(updated.status, 200);
	assert.equal((await updated.json()).config, current.config);
	assert.equal(readFileSync(work.secrets, "utf8"), secretText);
});

test("the configurator serves an authenticated Notes estimate without touching files", async t => {
	const work = workspace(t);
	const { server, token } = createConfigurator(work.config);
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => new Promise(resolve => server.close(resolve)));
	const origin = `http://127.0.0.1:${server.address().port}`;
	const result = await fetch(`${origin}/api/config/notes-impact`, {
		method: "POST",
		headers: { Origin: origin, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
		body: JSON.stringify({ accounts: [{ type: "genshin",
			data: [{ withCookie: true,
				withDestination: true,
				notesAlerts: { stamina: [180, "full"]} }]}],
		crons: { whitelist: ["stamina"]} })
	});
	assert.equal(result.status, 200);
	assert.deepEqual((await result.json()).games.genshin, {
		characters: 1, thresholds: 2, smart: 141, refresh: [0, 0], dailies: 0, weeklies: 0, howl: 0, shop: [0, 0]
	});
	assert.equal(fs.existsSync(work.config), false);
	assert.equal(fs.existsSync(work.secrets), false);
});

test("the normal entry point applies paired web saves and external renames in the same process", { timeout: 45_000 }, async t => {
	let stopWorker = () => {};
	const work = workspace(t, () => stopWorker());
	const { api } = await browser(t, work.config);
	const initial = await (await api()).json();
	assert.equal((await api({ ...initial, config: JSON.stringify(draft) })).status, 200);

	const caseAlias = join(work.directory, "CUSTOM.JSON5");
	const configPath = process.platform === "darwin" && fs.existsSync(caseAlias) ? caseAlias : work.config;
	const child = spawn(process.execPath, [require.resolve("../index.js")], {
		cwd: work.directory,
		env: { ...process.env, CONFIG_PATH: configPath },
		stdio: ["ignore", "pipe", "pipe"]
	});
	const lines = [];
	const events = new EventEmitter();
	const logEvents = new AbortController();
	for (const stream of [child.stdout, child.stderr]) {
		const reader = createInterface({ input: stream, signal: logEvents.signal });
		reader.on("line", line => {
			lines.push(line);
			events.emit("line");
		});
	}
	const done = once(child, "exit");
	stopWorker = async () => {
		logEvents.abort();
		child.kill();
		await done;
	};

	const waitForLog = (pattern, count = 1) => new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			events.off("line", check);
			reject(new Error(`Expected service event. Output: ${lines.join("\n")}`));
		}, process.platform === "win32" ? 12_000 : 5000);
		function check () {
			if (lines.filter(line => pattern.test(line)).length >= count) {
				clearTimeout(timer);
				events.off("line", check);
				resolve();
			}
		}
		events.on("line", check);
		check();
		void done.then(() => {
			clearTimeout(timer);
			events.off("line", check);
			reject(new Error(`Service exited. Output: ${lines.join("\n")}`));
		});
	});
	await waitForLog(/Initialize completed/u);

	const snapshot = await (await api()).json();
	const changed = await api({
		...snapshot,
		config: snapshot.config.replace("en-us", "it-it"),
		secrets: snapshot.secrets.replace("synthetic-token", "replacement-token")
	});
	assert.equal(changed.status, 200);
	await waitForLog(/Configuration reloaded\./u);
	const updated = await changed.json();
	const write = text => {
		const temporary = join(work.directory, "editor.tmp");
		writeFileSync(temporary, text);
		renameSync(temporary, work.config);
	};

	write("{ broken:");
	await waitForLog(/Configuration reload rejected/u);
	assert.equal(child.exitCode, null);
	write(updated.config.replace("it-it", "en-us"));
	await waitForLog(/Configuration reloaded\./u, 2);
	assert.equal(child.exitCode, null);
	write(updated.config.replace(tokenReference, "external-token").replace("it-it", "en-us"));
	await waitForLog(/Configuration reloaded\./u, 3);
	assert.equal(JSON5.parse(readFileSync(work.config, "utf8")).platforms[0].token, tokenReference);
	assert.equal(JSON5.parse(readFileSync(work.secrets, "utf8"))[tokenReference], "external-token");
	write(updated.config.replace(tokenReference, "rejected-token").replace("accounts:", "unusedAccounts:"));
	await waitForLog(/Configuration reload rejected/u, 2);
	assert.equal(JSON5.parse(readFileSync(work.config, "utf8")).platforms[0].token, "rejected-token");
	assert.equal(JSON5.parse(readFileSync(work.secrets, "utf8"))[tokenReference], "external-token");
	assert.doesNotMatch(lines.join("\n"), /synthetic-token|replacement-token|external-token|rejected-token/u);
});

test("runtime stages new jobs and restores a Telegram webhook after a rejected rebind", { timeout: 10_000 }, async t => {
	const Config = require("../classes/config.js");
	const Got = require("../classes/got.js");
	const Platform = require("../platforms/template.js");
	const { applyRuntime } = require("../object/runtime-config.js");
	const previousApp = globalThis.app;
	globalThis.app = {
		Config,
		Got: await Got.initialize(),
		Platform,
		HoyoLab: require("../hoyolab-modules/template.js"),
		Error: require("../object/error.js"),
		Utils: new (require("../singleton/utils.js"))(),
		RegionalTaskManager: require("../object/regional-task-manager.js"),
		Logger: { info () {}, warn () {}, error () {} },
		Cache: { get: async () => null, set: async () => true }
	};

	const occupied = createServer();
	occupied.listen(0, "127.0.0.1");
	await once(occupied, "listening");
	t.after(() => new Promise(resolve => occupied.close(resolve)));

	const available = createServer();
	available.listen(0, "127.0.0.1");
	await once(available, "listening");
	const port = available.address().port;
	await new Promise(resolve => available.close(resolve));

	const telegram = (id, port, secretToken) => ({
		id,
		active: true,
		type: "telegram",
		mode: "webhook",
		token: "synthetic-telegram-token",
		chatId: id,
		webhook: { port, secretToken }
	});
	const settings = {
		platforms: [telegram(1, port, "original")],
		accounts: [{ type: "genshin", active: false }],
		crons: { whitelist: ["check-in", "dailies-reminder"], checkIn: "0 0 0 * * *" }
	};
	const original = await applyRuntime(settings);
	const states = [original];
	t.after(async () => {
		for (const state of states) {
			for (const { job } of state.jobs) {
				job.stop();
			}
			for (const { instance } of state.platforms) {
				await instance.destroy();
			}
		}
		Platform.list = [];
		globalThis.app = previousApp;
	});

	const post = (secret, updateId = 1, chatId = -2) => fetch(`http://127.0.0.1:${port}/telegram/webhook`, {
		method: "POST",
		headers: { Connection: "close", "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": secret },
		body: JSON.stringify({ update_id: updateId, message: { chat: { id: chatId }, from: { id: 1 }, text: "/notes" } })
	});
	assert.equal((await post("original")).status, 204);

	await assert.rejects(applyRuntime({
		...settings,
		platforms: [telegram(1, port, "new"), telegram(2, occupied.address().port, "another")]
	}, original), /Could not initialize/u);
	assert.equal((await post("original")).status, 204);
	assert.equal(original.jobs[0].job.running, true);

	const commands = require("../object/command-lifecycle.js");
	const old = original.platforms[0].instance;
	const processed = [];
	let finishCommand;
	let beginCommand;
	const commandStarted = new Promise(resolve => {
		beginCommand = resolve;
	});
	const blocked = new Promise(resolve => {
		finishCommand = resolve;
	});
	t.mock.method(old, "handleCommand", async () => {
		beginCommand();
		await blocked;
		processed.push(Platform.get(1));
	});
	const manual = commands.run(async () => {
		await blocked;
		processed.push(Platform.get(1));
	});
	assert.equal((await post("original", 2, 1)).status, 204);
	await commandStarted;
	assert.equal((await post("original", 3, 1)).status, 204);

	let notifyPaused;
	const paused = new Promise(resolve => {
		notifyPaused = resolve;
	});
	const pauseWebhook = old.pauseWebhook.bind(old);
	t.mock.method(old, "pauseWebhook", () => {
		notifyPaused();
		return pauseWebhook();
	});
	const change = applyRuntime({
		...settings,
		platforms: [telegram(1, port, "new")],
		crons: { ...settings.crons, checkIn: "0 0 1 * * *" }
	}, original);
	try {
		await paused;
		assert.equal((await post("original", 4, 1)).status, 503);
		assert.equal(Platform.get(1), old);
	}
	finally {
		finishCommand();
	}
	await manual;
	const updated = await change;
	assert.deepEqual(processed, [old, old, old]);
	states.push(updated);
	assert.equal((await post("original")).status, 403);
	assert.equal((await post("new")).status, 204);
	assert.equal(original.jobs[0].job.running, false);
	assert.equal(updated.jobs[0].job.running, true);

	const schedulesOnly = await applyRuntime({
		...updated.config,
		crons: { ...updated.config.crons, checkIn: "0 0 2 * * *" }
	}, updated);
	states.push(schedulesOnly);
	assert.notEqual(schedulesOnly.jobs[0], updated.jobs[0]);
	assert.equal(schedulesOnly.jobs[1], updated.jobs[1]);
	assert.equal(schedulesOnly.jobs[1].job.running, true);
});

test("runtime switches Telegram delivery after remote confirmation and recovers a failed change", async t => {
	const Config = require("../classes/config.js");
	const Got = require("../classes/got.js");
	const Platform = require("../platforms/template.js");
	const { applyRuntime } = require("../object/runtime-config.js");
	const previousApp = globalThis.app;
	globalThis.app = {
		Config,
		Got: await Got.initialize(),
		Platform,
		HoyoLab: require("../hoyolab-modules/template.js"),
		Error: require("../object/error.js"),
		RegionalTaskManager: require("../object/regional-task-manager.js"),
		Logger: { info () {}, warn () {}, error () {}, setLevel () {} }
	};
	t.after(async () => {
		await Promise.all(Platform.list.map(platform => platform.destroy()));
		Platform.list = [];
		globalThis.app = previousApp;
	});

	const bot = { id: 2, active: true, type: "telegram", token: "synthetic-token", chatId: 42 };
	const webhook = { url: "https://bot.example.com/telegram/webhook", secretToken: "test-secret", port: 0 };
	const config = {
		accounts: [{ type: "genshin", active: false }],
		platforms: [bot],
		crons: { whitelist: ["disabled"]}
	};
	const settings = (mode, options = webhook) => ({ ...config, platforms: [{ ...bot, mode, webhook: options }]});
	const requests = [];
	let registration;
	let pendingPoll;
	let cancelPoll;
	let failSet = false;
	let rejectDelete = false;
	const get = Got.get.bind(Got);
	const callTelegram = ({ url, json }) => {
		const method = new URL(url).pathname.split("/").at(-1);
		requests.push({ method, json });
		const reply = result => Promise.resolve({ statusCode: 200, body: { ok: true, result } });
		switch (method) {
			case "getUpdates": {
				assert.equal(registration, undefined);
				const response = pendingPoll ?? reply([{ update_id: 12 }]);
				pendingPoll = undefined;
				return response;
			}
			case "getWebhookInfo":
				return reply(registration ?? { url: "" });
			case "setWebhook":
				if (cancelPoll) {
					assert.equal(cancelPoll.mock.callCount(), 1);
					cancelPoll = undefined;
				}
				registration = json;
				return failSet ? Promise.reject(new Error("synthetic transport failure")) : reply(true);
			case "deleteWebhook":
				if (rejectDelete) {
					return Promise.resolve({ statusCode: 400, body: { ok: false } });
				}
				registration = undefined;
				return reply(true);
			default:
				assert.fail(`Unexpected Telegram method ${method}`);
		}
	};
	t.mock.method(Got, "get", name => name === "API" ? callTelegram : get(name));

	pendingPoll = new Promise((_resolve, reject) => {
		cancelPoll = t.mock.fn(() => reject(new Error("synthetic cancellation")));
	});
	pendingPoll.cancel = cancelPoll;
	const polling = await applyRuntime(config);
	assert.deepEqual(requests.map(({ method }) => method), ["getUpdates"]);
	await assert.rejects(applyRuntime(settings("webhook", { ...webhook, url: "http://bot.example.com" }), polling));
	await assert.rejects(applyRuntime(settings("webhook", { ...webhook, url: undefined }), polling), /Could not initialize/u);
	assert.deepEqual(requests.map(({ method }) => method), ["getUpdates"]);

	const hooked = await applyRuntime(settings("webhook"), polling);
	assert.deepEqual(requests.map(({ method }) => method), ["getUpdates", "setWebhook"]);
	assert.deepEqual(registration, {
		url: webhook.url,
		secret_token: webhook.secretToken,
		allowed_updates: ["message", "callback_query"],
		max_connections: 1,
		drop_pending_updates: false
	});
	const harmlessEdit = await applyRuntime(settings("webhook", { ...webhook, host: "127.0.0.1" }), hooked);
	assert.equal(requests.length, 2);

	rejectDelete = true;
	await assert.rejects(applyRuntime(settings("polling"), harmlessEdit), /Could not initialize/u);
	assert.deepEqual(requests.map(({ method }) => method), ["getUpdates", "setWebhook", "deleteWebhook"]);
	assert.equal(Platform.get(bot.id), harmlessEdit.platforms[0].instance);
	assert.equal(registration.url, webhook.url);

	rejectDelete = false;
	const returned = await applyRuntime(settings("polling"), harmlessEdit);
	assert.deepEqual(requests.slice(-2).map(({ method }) => method), ["deleteWebhook", "getUpdates"]);
	assert.deepEqual(requests.at(-2).json, { drop_pending_updates: false });
	await returned.platforms[0].instance.connect();
	assert.equal(returned.platforms[0].instance.lastUpdatedId, 12);

	failSet = true;
	await assert.rejects(applyRuntime(settings("webhook"), returned), /Could not initialize/u);
	assert.deepEqual(requests.slice(-3).map(({ method }) => method), ["setWebhook", "deleteWebhook", "getUpdates"]);
	assert.equal(Platform.get(bot.id), returned.platforms[0].instance);
	assert.equal(registration, undefined);

	failSet = false;
	await returned.platforms[0].instance.destroy();
	const startup = await applyRuntime(settings("webhook"));
	assert.deepEqual(requests.slice(-2).map(({ method }) => method), ["getWebhookInfo", "setWebhook"]);
	await startup.platforms[0].instance.destroy();
	const beforeLegacyStartup = requests.length;
	const legacy = await applyRuntime(settings("webhook", { ...webhook, url: undefined }));
	assert.equal(requests.length, beforeLegacyStartup);
	const legacyToPolling = await applyRuntime(config, legacy);
	assert.deepEqual(requests.slice(-3).map(({ method }) => method), ["getWebhookInfo", "deleteWebhook", "getUpdates"]);
	await legacyToPolling.platforms[0].instance.destroy();

	registration = { url: webhook.url };
	await applyRuntime(settings("polling"));
	assert.deepEqual(requests.slice(-3).map(({ method }) => method), ["getWebhookInfo", "deleteWebhook", "getUpdates"]);
});

test("reopening the editor recovers a partially published pair", { timeout: 45_000 }, async t => {
	const work = workspace(t);
	const { api } = await browser(t, work.config);
	const initial = await (await api()).json();
	const response = await api({ ...initial, config: JSON.stringify(draft) });
	assert.equal(response.status, 200);
	const { config, secrets } = await response.json();
	const replacement = secrets.replace("synthetic-token", "partial-token");
	const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
	const journal = join(work.directory, ".hoyoutils-config-transaction.json");
	const { publishFile } = require("../object/config-secrets.js");
	publishFile(journal, JSON.stringify({
		before: { config, secrets },
		after: { config: hash(`// new settings\n${config}`), secrets: hash(replacement) }
	}), true);
	writeFileSync(work.secrets, replacement);

	assert.equal((await (await api()).json()).secrets, secrets);
	assert.equal(readFileSync(work.config, "utf8"), config);
	assert.equal(readFileSync(work.secrets, "utf8"), secrets);
	assert.throws(() => statSync(journal), { code: "ENOENT" });
});

test("changed cookies stage a fresh account while general edits retain the logged-in account", async t => {
	const Config = require("../classes/config.js");
	const Got = require("../classes/got.js");
	const HoyoLab = require("../hoyolab-modules/template.js");
	const Genshin = require("../hoyolab-modules/genshin/index.js");
	const { applyRuntime } = require("../object/runtime-config.js");
	const previousApp = globalThis.app;
	const previousAccounts = HoyoLab.list;
	globalThis.app = {
		Config,
		Got: await Got.initialize(),
		HoyoLab,
		Platform: require("../platforms/template.js"),
		Error: require("../object/error.js"),
		RegionalTaskManager: require("../object/regional-task-manager.js"),
		Utils: new (require("../singleton/utils.js"))(),
		Logger: { info () {}, log () {}, warn () {}, error () {} },
		Cache: { set: async () => true }
	};
	t.after(() => {
		globalThis.app = previousApp;
		HoyoLab.list = previousAccounts;
	});

	const cookies = token => ({ main: `ltoken_v2=${token}; ltuid_v2=42; ltmid_v2=synthetic; stoken=test-refresh` });
	const config = {
		cookies: cookies("initial"),
		platforms: [{ type: "gotify", active: false }],
		accounts: [{ id: 1,
			type: "genshin",
			active: true,
			data: [{
				cookieKey: "main", stamina: { check: false, threshold: 100, persistent: false }
			}]}],
		crons: { whitelist: ["retired-job"]},
		userAgent: { legacy: true },
		retry: { timeoutMs: 1000 }
	};
	const contexts = [];
	let fail = false;
	t.mock.method(Genshin.prototype, "login", async () => {
		contexts.push([app.Config.get("retry").timeoutMs, Got.get("Global").defaults.options.timeout.request]);
		if (fail) {
			throw new Error("synthetic login failure");
		}
	});
	const initial = await applyRuntime(config);
	assert.equal(contexts.length, 1);
	assert.deepEqual(contexts[0], [1000, 1000]);
	const general = await applyRuntime({ ...config, retry: { timeoutMs: 2000 } }, initial);
	assert.equal(HoyoLab.list[0], initial.accounts[0].instance);
	assert.equal(contexts.length, 1);

	const next = { ...general.config, cookies: cookies("replacement"), retry: { timeoutMs: 3000 } };
	fail = true;
	await assert.rejects(applyRuntime(next, general), /Could not initialize/u);
	assert.equal(HoyoLab.list[0], initial.accounts[0].instance);
	assert.equal(Config.get("retry").timeoutMs, 2000);
	assert.equal(Got.get("Global").defaults.options.timeout.request, 2000);
	assert.deepEqual(contexts[1], [3000, 3000]);

	fail = false;
	let finishRefresh;
	let refreshStarted;
	const started = new Promise(resolve => {
		refreshStarted = resolve;
	});
	const refreshing = new Promise(resolve => {
		finishRefresh = resolve;
	});
	const old = HoyoLab.list[0];
	t.mock.method(old, "updateCookie", () => {
		refreshStarted();
		return refreshing;
	});
	const pending = HoyoLab.refreshStoredCookies(old.data[0].cookie);
	await started;
	const updated = await applyRuntime(next, general);
	finishRefresh({ success: true, data: { ltoken_v2: "from-old-refresh" } });
	assert.equal(await pending, true);
	assert.equal(HoyoLab.list[0], updated.accounts[0].instance);
	assert.notEqual(HoyoLab.list[0], initial.accounts[0].instance);
	assert.match(HoyoLab.list[0].data[0].cookie, /ltoken_v2=replacement/u);
	await assert.rejects(applyRuntime({ ...next, accounts: []}, updated), /Keep a definition in accounts/u);
	const cleared = await applyRuntime({ ...next, accounts: [{ type: "genshin", active: false }], cookies: {} }, updated);
	assert.equal(cleared.accounts.length, 0);
	assert.deepEqual(HoyoLab.list, []);
});

test("a concurrent publication cannot produce a mixed configuration at startup", t => {
	const work = workspace(t);
	const load = require("../object/config-secrets.js");
	const config = { ...draft,
		platforms: [{ ...draft.platforms[0], token: undefined }]};
	writeFileSync(work.config, JSON.stringify(config));
	writeFileSync(work.secrets, "{\"platforms\":{\"1\":{\"token\":\"before\"}}}", { mode: 0o600 });
	const replacement = join(work.directory, "candidate");
	writeFileSync(replacement, "{\"platforms\":{\"1\":{\"token\":\"after\"}}}", { mode: 0o600 });

	const open = fs.openSync;
	t.mock.method(fs, "openSync", (...args) => {
		if (args[0] === work.config) {
			renameSync(replacement, work.secrets);
		}
		return open(...args);
	}, { times: 1 });
	assert.throws(() => load(work.config), /Configuration files are being updated/u);
	assert.equal(load(work.config).platforms[0].token, "after");
});

test("invalid settings stay available for repair and are never migrated on open", async t => {
	const work = workspace(t);
	const configuration = {
		...draft,
		platforms: [{ type: "gotify", active: false }],
		crons: { stamina: "retired", checkIn: "invalid" },
		accounts: [{ type: "genshin", active: false, data: [{ stamina: { check: true, threshold: 160 } }]}]
	};
	const bad = `// preserve until repaired\n${JSON.stringify(configuration)}\n`;
	writeFileSync(work.config, bad);
	const { api } = await browser(t, work.config);
	const snapshot = await (await api()).json();
	assert.equal(snapshot.invalid, true);
	assert.equal(snapshot.config, bad);
	assert.equal(readFileSync(work.config, "utf8"), bad);
	const rejected = await api(snapshot);
	assert.equal(rejected.status, 400);
	assert.equal(readFileSync(work.config, "utf8"), bad);

	delete configuration.crons.checkIn;
	const result = await api({ ...snapshot, config: JSON.stringify(configuration) });
	assert.equal(result.status, 200);
	const saved = require("json5").parse(readFileSync(work.config, "utf8"));
	assert.deepEqual(saved.accounts[0].data[0], { notesAlerts: { stamina: [160]} });
	assert.deepEqual(saved.crons, {});
});

test("a removed character cannot deliver Notes while a replacement channel is being activated", async t => {
	const Got = require("../classes/got.js");
	const Config = require("../classes/config.js");
	const HoyoLab = require("../hoyolab-modules/template.js");
	const Genshin = require("../hoyolab-modules/genshin/index.js");
	const Platform = require("../platforms/template.js");
	const Gotify = require("../platforms/gotify.js");
	const { smartNotes } = require("../hoyolab-modules/smart-notes.js");
	const { applyRuntime } = require("../object/runtime-config.js");
	const previous = globalThis.app;
	const previousAccounts = HoyoLab.list;
	const previousPlatforms = Platform.list;
	globalThis.app = {
		Config,
		Got: await Got.initialize(),
		HoyoLab,
		Platform,
		Error: require("../object/error.js"),
		RegionalTaskManager: require("../object/regional-task-manager.js"),
		Utils: new (require("../singleton/utils.js"))(),
		Logger: { info () {}, warn () {}, error () {} },
		Cache: { get: async () => null, set: async () => true }
	};
	t.after(() => {
		smartNotes.configure([]);
		HoyoLab.list = previousAccounts;
		Platform.list = previousPlatforms;
		globalThis.app = previous;
	});
	t.mock.method(Genshin.prototype, "login", async function () {
		for (const { cookie, notesAlerts, allowedPlatforms } of this.data) {
			this.accounts.push({ uid: "synthetic", region: "os_euro", cookie, notesAlerts, allowedPlatforms });
		}
	});
	const send = t.mock.method(Gotify.prototype, "send", async () => true);
	const target = port => ({ id: 4, type: "gotify", active: true, url: `http://127.0.0.1:${port}`, token: "synthetic" });
	const row = { cookie: "ltoken_v2=synthetic; ltuid_v2=1; ltmid_v2=synthetic", notesAlerts: { stamina: ["full"]}, allowedPlatforms: [4]};
	const settings = {
		platforms: [target(19000)],
		crons: { whitelist: ["stamina"]},
		accounts: [{ id: 1, type: "genshin", active: true, data: [row]}]
	};
	const current = await applyRuntime(settings);
	const [{ instance }] = current.accounts;
	const [account] = instance.accounts;
	let close;
	let beginClose;
	const blocked = new Promise(resolve => {
		close = resolve;
	});
	const entered = new Promise(resolve => {
		beginClose = resolve;
	});
	t.mock.method(current.platforms[0].instance, "destroy", () => {
		beginClose();
		return blocked;
	});

	const duplicated = { ...settings, accounts: [{ ...settings.accounts[0], data: [row, row]}]};
	await assert.rejects(applyRuntime(duplicated, current));
	assert.equal(HoyoLab.list[0], instance);

	const registration = smartNotes.registration(instance, account);
	const replacement = applyRuntime({ ...settings, platforms: [target(19001)], accounts: [{ type: "genshin", active: false }]}, current);
	try {
		await entered;
		assert.deepEqual(HoyoLab.list, []);
		await smartNotes.observe(registration, {
			stamina: { currentStamina: 200, maxStamina: 200, recoveryTime: 0 }, assets: {}
		}, Date.now(), account.cookie);
		assert.equal(send.mock.callCount(), 0);
	}
	finally {
		close();
		await replacement;
	}
});

test("the configurator saves split Petit Planet accounts and validates their available settings", async t => {
	const work = workspace(t);
	const { api } = await browser(t, work.config);
	const snapshot = await (await api()).json();
	const template = await (await api(undefined, {}, "/api/config/template")).json();
	const defaults = JSON5.parse(template.config);
	const petitDefaults = defaults.accounts.find(({ type }) => type === "petit").data[0];
	assert.equal(petitDefaults.redeemCode, false);
	assert.equal(petitDefaults.character, null);
	const account = { type: "petit",
		active: true,
		id: 6,
		data: [
			{ cookie: "@secret:cookie.first", allowedPlatforms: [4], redeemCode: true, character: { uid: "301", region: "prod_official_eu" } },
			{ cookieKey: "second", allowedPlatforms: []}
		]};
	const config = { ...draft, accounts: [account]};
	const secrets = {
		"@secret:cookie.first": "ltuid_v2=11; ltmid_v2=synthetic; ltoken_v2=first",
		"@secret:cookie.second": "ltuid_v2=22; ltmid_v2=synthetic; ltoken_v2=second"
	};
	const saved = await api({ ...snapshot, config: JSON.stringify(config), secrets: JSON.stringify(secrets) });
	assert.equal(saved.status, 200);
	const current = await saved.json();
	assert.doesNotMatch(current.config, /ltoken_v2/);
	assert.deepEqual(JSON5.parse(current.config).accounts[0].data.map(({ cookie }) => cookie),
		["@secret:cookie.first", "@secret:cookie.second"]);
	assert.deepEqual(JSON5.parse(current.config).accounts[0].data[0], account.data[0]);
	const unsupported = JSON5.parse(current.config);
	unsupported.accounts[0].data[0].notesAlerts = { stamina: ["full"]};
	assert.equal((await api({ ...current, config: JSON.stringify(unsupported) })).status, 400);
});

test("adding and removing Petit Planet leaves other check-in schedulers and Smart Notes registrations in place", async t => {
	const Config = require("../classes/config.js");
	const Got = require("../classes/got.js");
	const HoyoLab = require("../hoyolab-modules/template.js");
	const Platform = require("../platforms/template.js");
	const Genshin = require("../hoyolab-modules/genshin/index.js");
	const Petit = require("../hoyolab-modules/petit/index.js");
	const { smartNotes } = require("../hoyolab-modules/smart-notes.js");
	const { applyRuntime } = require("../object/runtime-config.js");
	const previous = [globalThis.app, HoyoLab.list, Platform.list];
	const storage = new Map();
	const cookie = uid => `ltoken_v2=synthetic; ltuid_v2=${uid}; ltmid_v2=synthetic`;
	globalThis.app = {
		Config,
		Got: await Got.initialize(),
		HoyoLab,
		Platform,
		Error: require("../object/error.js"),
		RegionalTaskManager: require("../object/regional-task-manager.js"),
		Utils: new (require("../singleton/utils.js"))(),
		Logger: {
			info () {},
			warn () {},
			error () {}
		},
		Cache: {
			get: async key => structuredClone(storage.get(key)),
			set: async ({ key, value }) => storage.set(key, structuredClone(value))
		}
	};
	let current;
	t.after(() => {
		for (const job of current?.jobs ?? []) {
			job.job?.stop();
			for (const timer of job.jobs ?? []) {
				timer.stop();
			}
		}
		smartNotes.configure([]);
		[globalThis.app, HoyoLab.list, Platform.list] = previous;
	});
	t.mock.method(Genshin.prototype, "login", async function () {
		this.accounts.push({ uid: "100", region: "os_euro", ...this.data[0] });
	});
	t.mock.method(Petit.prototype, "login", async function () {
		this.accounts.push({ uid: "hoyolab:22", platform: "petit", cookie: this.data[0].cookie });
	});
	const notes = t.mock.method(Genshin.prototype, "notes", async () => ({ success: false }));
	const petitNotes = t.mock.method(Petit.prototype, "notes", async () => assert.fail("Petit Planet has no Notes"));
	const config = {
		accounts: [{ type: "genshin", id: 1, active: true, data: [{ cookie: cookie("11"), notesAlerts: { stamina: ["full"]} }]}],
		platforms: [{ type: "gotify", id: 4, active: true, url: "http://127.0.0.1", token: "synthetic" }],
		crons: {
			whitelist: ["check-in", "missed-check-in", "notes-refresh", "stamina"],
			checkIn: { mode: "interval", min: "1h", max: "2h" },
			missedCheckIn: { mode: "daily-window", start: "23:00", end: "23:30" },
			notesRefresh: { mode: "interval", min: "1h", max: "2h" }
		}
	};
	current = await applyRuntime(config);
	const initial = current;
	const game = current.accounts[0].instance;
	const registration = smartNotes.registration(game, game.accounts[0]);
	assert.ok(registration);
	await registration.ready;
	const notesTimer = registration.timer;
	const [checkIn, missedCheckIn] = ["check-in", "missed-check-in"].map(name => initial.jobs.find(job => job.name === name).jobs[0]);
	const cronNotes = initial.jobs.find(job => job.name === "notes-refresh");
	const added = { ...config, accounts: [...config.accounts, { type: "petit", id: 6, active: true, data: [{ cookie: cookie("22") }]}]};
	current = await applyRuntime(added, current);
	const petit = current.accounts[1].instance;
	assert.equal(smartNotes.registration(petit, petit.accounts[0]), null);
	assert.equal(cronNotes, current.jobs.find(job => job.name === "notes-refresh"));
	const newJobs = current.jobs.filter(job => ["check-in", "missed-check-in"].includes(job.name));
	assert.deepEqual(newJobs.map(job => job.jobs.map(timer => timer.key)), [
		[checkIn.key, "scheduler:checkIn:petit"], [missedCheckIn.key, "scheduler:missedCheckIn:petit"]
	]);
	assert.equal(newJobs[0].jobs[0], checkIn);
	assert.equal(newJobs[1].jobs[0], missedCheckIn);
	await cronNotes.code();
	await cronNotes.code({ gameName: "petit" });
	assert.equal(notes.mock.callCount(), 1);
	assert.equal(petitNotes.mock.callCount(), 0);

	current = await applyRuntime(config, current);
	assert.equal(current.accounts.length, 1);
	assert.ok(newJobs.every(job => job.jobs[1].stopped));
	assert.equal(current.jobs.find(job => job.name === "check-in").jobs[0], checkIn);
	assert.equal(current.jobs.find(job => job.name === "missed-check-in").jobs[0], missedCheckIn);
	assert.equal(smartNotes.registration(game, game.accounts[0]), registration);
	assert.equal(registration.timer, notesTimer);
});

test("the public-code job sees new and reactivated characters through live reload", async t => {
	const Config = require("../classes/config.js");
	const Got = require("../classes/got.js");
	const HoyoLab = require("../hoyolab-modules/template.js");
	const Platform = require("../platforms/template.js");
	const Genshin = require("../hoyolab-modules/genshin/index.js");
	const { applyRuntime } = require("../object/runtime-config.js");
	const { checkAndRedeem } = require("../crons/code-redeem/utils.js");
	const prior = [globalThis.app, Config.data, HoyoLab.list, Platform.list];
	const storage = new Map([["genshin-code", ["ACTIVE"]]]);
	globalThis.app = {
		Config,
		Got: await Got.initialize(),
		HoyoLab,
		Platform,
		Error: require("../object/error.js"),
		RegionalTaskManager: require("../object/regional-task-manager.js"),
		Utils: new (require("../singleton/utils.js"))(),
		Logger: {
			info () {},
			warn () {},
			error () {}
		},
		Cache: {
			get: async key => structuredClone(storage.get(key)),
			set: async ({ key, value }) => storage.set(key, structuredClone(value))
		}
	};
	t.after(() => {
		[globalThis.app, Config.data, HoyoLab.list, Platform.list] = prior;
	});
	t.mock.method(Genshin.prototype, "login", async function () {
		this.accounts.push(...this.data.map(({ character, ...account }) => ({ ...account, ...character, platform: this.name })));
	});
	const redeem = t.mock.method(require("../crons/code-redeem/genshin.js"), "redeemCodes", async () => ({ success: true }));
	const account = (uid, region) => ({
		character: { uid, region },
		cookie: "ltuid_v2=11; ltmid_v2=synthetic; ltoken_v2=synthetic; cookie_token_v2=gift; account_mid_v2=synthetic; account_id_v2=11",
		redeemCode: true
	});
	const first = account("101", "os_euro");
	const second = account("202", "os_usa");
	const settings = data => ({
		accounts: [{ type: "genshin", id: 1, active: true, data }],
		platforms: [{ type: "telegram", active: false }],
		crons: { whitelist: ["disabled-job"]}
	});
	const catalog = { genshin: [{ code: "ACTIVE" }]};
	let current = await applyRuntime(settings([first]));
	assert.equal((await checkAndRedeem(catalog, "genshin")).success.length, 0);

	current = await applyRuntime(settings([first, second]), current);
	assert.deepEqual((await checkAndRedeem(catalog, "genshin")).success.map(({ account }) => account.uid), ["202"]);
	assert.equal(redeem.mock.calls[0].arguments[0].region, "os_usa");

	current = await applyRuntime(settings([first]), current);
	assert.equal((await checkAndRedeem(catalog, "genshin")).success.length, 0);
	await applyRuntime(settings([first, second]), current);
	assert.equal((await checkAndRedeem(catalog, "genshin")).success.length, 0);
	assert.equal(redeem.mock.callCount(), 1);
});
