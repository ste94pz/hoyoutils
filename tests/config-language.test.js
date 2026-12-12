const assert = require("node:assert/strict");
const { readFileSync, mkdtempSync, writeFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { runInNewContext } = require("node:vm");
const { test } = require("node:test");
const cheerio = require("cheerio");
const JSON5 = require("json5");
const Config = require("../classes/config.js");
const { getLanguage, getLanguageOnly } = require("../gots/hoyolab-contexts/language.js");

// Execute the actual setup script against its HTML using the existing parser.
// Only DOM operations used by account import/export are adapted here;
// browser file selection, rendering and download UI are not exercised.
const createSetup = () => {
	const html = readFileSync(join(__dirname, "../setup/config/index.html"), "utf8");
	const $ = cheerio.load(html);
	let download;
	const alerts = [];
	const wrap = (element) => {
		if (!element.length) {
			return null;
		}
		return {
			_element: element,
			get dataset () { return (element[0]._dataset ??= {}); },
			get innerHTML () { return element.html(); },
			get onclick () { return element[0]._onclick; },
			set onclick (value) { element[0]._onclick = value; },
			click () { element[0]._onclick?.(); },
			appendChild: child => element.append(child._element),
			remove: () => element.remove(),
			get value () { return element.val(); },
			set value (value) { element.val(value); },
			get placeholder () { return element.attr("placeholder"); },
			set textContent (value) { element.text(value); },
			set innerHTML (value) { element.html(value); },
			classList: {
				add: (...names) => element.addClass(names.join(" ")),
				remove: (...names) => element.removeClass(names.join(" "))
			},
			addEventListener: () => {},
			closest: (selector) => wrap(element.closest(selector)),
			querySelector: (selector) => wrap(element.find(selector).first()),
			querySelectorAll: (selector) => element.find(selector).toArray().map(node => wrap($(node)))
		};
	};
	const context = {
		alert: message => alerts.push(message),
		HoyoLabI18n: require("../localization/index.js"),
		// This adapter tests values and import/export; rendering is covered separately.
		updateLanguage: () => {},
		localizeForm: () => {},
		setLocalizedText: (element, source, ...values) => {
			element.textContent = require("../localization/index.js").t(source, ...values);
		},
		JSON5,
		Blob,
		URL: { createObjectURL: (blob) => {
			download = blob;
			return "blob:synthetic-config";
		} },
		document: {
			getElementById: (id) => wrap($(`[id="${id}"]`).first()),
			querySelector: (selector) => wrap($(selector).first()),
			querySelectorAll: (selector) => $(selector).toArray().map(node => wrap($(node))),
			body: { appendChild: () => {}, removeChild: () => {} },
			createElement: (tag) => {
				if (tag !== "a") {
					return wrap($(`<${tag}></${tag}>`));
				}
				return {
					click () { assert.equal(this.download, "config.json5"); }
				};
			}
		}
	};
	runInNewContext($("script:not([src])").text(), context);
	return { context, alerts, exportedText: () => download.text() };
};

test("setup preserves explicit Tears of Themis redemption settings and defaults to false", async () => {
	const setup = createSetup();
	for (const value of [true, false, undefined]) {
		setup.context.importConfigFromText(JSON5.stringify({
			accounts: [{ type: "termis", active: true, data: [{ cookie: "synthetic-cookie", ...(value !== undefined && { redeemCode: value }) }]}]
		}));
		setup.context.generateConfig();
		const result = JSON5.parse(await setup.exportedText()).accounts.find(item => item.type === "termis");
		assert.equal(result.active, true);
		assert.equal(result.data[0].cookie, "synthetic-cookie");
		assert.equal(result.data[0].redeemCode, value ?? false);
	}
});

const roundTrip = async (setup, input) => {
	setup.context.importConfigFromText(input);
	setup.context.generateConfig();
	assert.deepEqual(setup.alerts, []);
	return JSON5.parse(await setup.exportedText());
};

test("setup exports explicit cookie placeholders and preserves platform references", async () => {
	const setup = createSetup();
	const accounts = ["honkai", "termis", "genshin", "starrail", "zenless"].map(type => ({
		type,
		data: [type === "zenless" ? { cookie: "@secret:custom.cookie" } : { cookieKey: type }]
	}));
	const platforms = [
		{
			id: 1,
			type: "telegram",
			active: true,
			chatId: 123,
			token: "@secret:custom.bot",
			mode: "webhook",
			webhook: { host: "127.0.0.1", port: 8787, secretToken: "@secret:custom.webhook" }
		},
		{ id: 2, type: "telegram", active: false },
		{ id: 4, type: "webhook", active: true, url: "@secret:custom.url" }
	];
	const exported = await roundTrip(setup, JSON5.stringify({ accounts, platforms }));
	assert.deepEqual(exported.accounts.map(({ type, data }) => [type, data[0].cookieKey, data[0].cookie]),
		accounts.map(({ type, data }) => [type, undefined, data[0].cookie ?? `@secret:cookie.${type}`]));
	assert.equal(new Set(exported.platforms.map(platform => platform.id)).size, exported.platforms.length);
	for (const platform of platforms) {
		const actual = exported.platforms.find(entry => entry.id === platform.id);
		assert.equal(actual.type, platform.type);
		assert.equal(actual.active, platform.active);
		assert.equal(actual.token, platform.token);
		assert.equal(actual.url, platform.url);
		assert.equal(actual.webhook?.secretToken, platform.webhook?.secretToken);
	}
});

test("setup round-trips explicit and omitted Zenless weekly reminder settings", async () => {
	const setup = createSetup();
	const data = [
		{ cookie: "synthetic-off", weekliesCheck: false },
		{ cookie: "synthetic-on", weekliesCheck: true },
		{ cookie: "synthetic-legacy" }
	];
	const exported = await roundTrip(setup, JSON5.stringify({ accounts: [{ type: "zenless", active: true, data }]}));
	const reexported = await roundTrip(setup, JSON5.stringify(exported));
	for (const config of [exported, reexported]) {
		const zenless = config.accounts.find(account => account.type === "zenless");
		assert.deepEqual(zenless.data.map(({ cookie, weekliesCheck }) => ({
			cookie,
			...(weekliesCheck !== undefined && { weekliesCheck })
		})), data);
	}
});

for (const [type, region] of [
	["genshin", "os_euro"],
	["starrail", "prod_official_eur"],
	["zenless", "prod_gf_eu"]
]) {
	test(`setup round-trips active and legacy accounts for ${type}`, async () => {
		const setup = createSetup();
		const active = {
			cookie: "synthetic-active",
			character: { uid: "999", region },
			redeemCode: true,
			dailiesCheck: true,
			stamina: { check: true, threshold: 0, persistent: true },
			discord: { userId: "123" }
		};
		const disabled = {
			cookie: "synthetic-disabled",
			redeemCode: false,
			dailiesCheck: false,
			stamina: { check: false, threshold: 25, persistent: false },
			discord: { userId: null }
		};
		if (type === "zenless") {
			active.shopStatus = true;
			disabled.shopStatus = false;
		}
		else {
			active.weekliesCheck = true;
			active.expedition = { check: true, persistent: true };
			disabled.weekliesCheck = false;
			disabled.expedition = { check: false, persistent: false };
		}
		if (type === "genshin") {
			active.hilichurl = { check: true, redeem: true, bindCharacter: true };
			active.realm = { check: true, persistent: true };
			disabled.hilichurl = { check: false, redeem: false, bindCharacter: false };
			disabled.realm = { check: false, persistent: false };
		}
		const data = [active, disabled];
		const exported = await roundTrip(setup, JSON5.stringify({ accounts: [{ type, active: true, data }]}));
		const expectedActive = {
			...active,
			notesAlerts: {
				stamina: [0],
				...(type !== "zenless" && { expedition: ["all"]}),
				...(type === "genshin" && { realmCurrency: ["full"]})
			}
		};
		const expectedDisabled = { ...disabled, notesAlerts: {} };
		for (const account of [expectedActive, expectedDisabled]) {
			delete account.stamina;
			delete account.expedition;
			delete account.realm;
		}
		assert.deepEqual(exported.accounts.find(account => account.type === type).data, [expectedActive, expectedDisabled]);
		const reexported = await roundTrip(setup, JSON5.stringify(exported));
		assert.deepEqual(reexported.accounts, exported.accounts);

		const legacy = await roundTrip(setup, `{
			// Legacy config without character selection or optional account flags.
			accounts: [{ type: '${type}', active: false, data: [{ cookie: 'synthetic-legacy' }] }],
		}`);
		const account = legacy.accounts.find(account => account.type === type);
		assert.equal(account.active, false);
		assert.deepEqual(account.data, [{
			...expectedDisabled,
			cookie: "synthetic-legacy",
			notesAlerts: {},
			...(type === "genshin" && { hilichurl: { check: false, redeem: true, bindCharacter: false } })
		}]);
	});
}

test("setup round-trips mixed Notes thresholds and writes no legacy schedules", async () => {
	const setup = createSetup();
	const notesAlerts = {
		stamina: [160, "95%", "30m", "full"],
		expedition: [1, "50%", "1h30m", "all"],
		realmCurrency: [1500, "90%", "2h"]
	};
	const exported = await roundTrip(setup, JSON5.stringify({
		crons: { realmCurrency: "* * * * *", blacklist: ["realm-currency"]},
		accounts: [{ type: "genshin", active: true, data: [{ cookie: "synthetic", notesAlerts }]}]
	}));
	assert.deepEqual(exported.accounts.find(account => account.type === "genshin").data[0].notesAlerts, notesAlerts);
	assert.equal(Object.hasOwn(exported.crons, "realmCurrency"), false);
	assert.deepEqual(exported.crons.blacklist, ["realm-currency"]);
});

test("setup exports a character and API locale that Apps Script accepts", async () => {
	const setup = createSetup();
	const script = readFileSync(join(__dirname, "../services/google-script/index.js"), "utf8");
	const appsScript = runInNewContext(`${script}\n({ normalizeScriptAccount, getApiLanguage, config })`);
	const cookie = "synthetic-shared";
	const selections = {
		genshin: { uid: "999", region: "os_euro" },
		starrail: { uid: "998", region: "prod_official_eur" },
		zenless: { uid: "997", region: "prod_gf_eu" }
	};
	for (const [language, expected] of [[undefined, "en-us"], ["it-it", "it-it"], ["future-region", "future-region"]]) {
		appsScript.config.language = language;
		const accounts = Object.entries(selections).map(([type, character]) => ({
			type, active: true, data: [{ cookie, character, redeemCode: false }, { cookie }]
		}));
		const exported = await roundTrip(setup, JSON5.stringify({ language, accounts }));
		assert.equal(exported.language, expected);
		assert.equal(appsScript.getApiLanguage(), expected);
		for (const [type, character] of Object.entries(selections)) {
			const [selected, automatic] = exported.accounts.find(account => account.type === type).data;
			const normalize = entry => JSON5.parse(JSON5.stringify(appsScript.normalizeScriptAccount(entry, type)));
			assert.deepEqual(normalize(selected), { cookie, character });
			assert.deepEqual(normalize(automatic), { cookie });
			assert.deepEqual(normalize(cookie), { cookie });
			assert.throws(() => normalize({ cookie, character: { ...character, uid: "0" } }), /Invalid character selection/);
		}
	}
});

for (const [language, expected, short] of [
	[undefined, "en-us", "en"],
	["it-it", "it-it", "it"],
	["future-region", "future-region", "future"]
]) {
	test(`setup and Config preserve canonical locale: ${String(language)}`, async (t) => {
		const previousApp = global.app;
		const previousData = Config.data;
		const previousPath = process.env.CONFIG_PATH;
		const configModule = require.resolve("../config.js");
		const previousModule = require.cache[configModule];
		const directory = mkdtempSync(join(tmpdir(), "hoyolab-locale-"));
		t.after(() => {
			global.app = previousApp;
			Config.data = previousData;
			if (previousPath === undefined) {
				delete process.env.CONFIG_PATH;
			}
			else {
				process.env.CONFIG_PATH = previousPath;
			}
			delete require.cache[configModule];
			if (previousModule) {
				require.cache[configModule] = previousModule;
			}
			rmSync(directory, { recursive: true });
		});
		global.app = { Config };
		const setup = createSetup();
		let text = JSON5.stringify({
			language, accounts: [{ type: "genshin", active: false }], platforms: [{ type: "gotify", active: false }]
		});
		process.env.CONFIG_PATH = join(directory, "config.json5");
		// Check initial config loading, then two complete setup import/export cycles.
		for (let cycle = 0; cycle < 3; cycle++) {
			writeFileSync(process.env.CONFIG_PATH, text);
			delete require.cache[configModule];
			Config.data = new Map();
			await Config.load(require(configModule));
			assert.equal(Config.get("language"), cycle === 0 ? language : expected);
			assert.equal(getLanguage(), expected);
			assert.equal(getLanguageOnly(), short);
			assert.equal(Config.get("language"), cycle === 0 ? language : expected);
			if (cycle < 2) {
				setup.context.importConfigFromText(text);
				assert.equal(setup.context.document.getElementById("language").value, expected);
				setup.context.generateConfig();
				text = await setup.exportedText();
				assert.equal(JSON5.parse(text).language, expected);
			}
		}
	});
}

for (const [game, region] of [["genshin", "os_euro"], ["starrail", "prod_official_eur"], ["zenless", "prod_gf_eu"]]) {
	test(`setup preserves and clears explicit character selection for ${game}`, async () => {
		const setup = createSetup();
		const character = { uid: "222222222", region };
		setup.context.importConfigFromText(JSON5.stringify({ accounts: [{ type: game,
			active: true,
			data: [{ cookie: "synthetic",
				character,
				...(game === "genshin" && { hilichurl: { check: true, redeem: false, bindCharacter: true } }) }]}]}));
		setup.context.generateConfig();
		let result = JSON5.parse(await setup.exportedText()).accounts.find(a => a.type === game).data[0];
		assert.deepEqual(result.character, character);
		if (game === "genshin") {
			assert.deepEqual(result.hilichurl, { check: true, redeem: false, bindCharacter: true });
		}
		setup.context.importConfigFromText(JSON5.stringify({ accounts: [{ type: game, active: true, data: [{ cookie: "synthetic" }]}]}));
		setup.context.generateConfig();
		result = JSON5.parse(await setup.exportedText()).accounts.find(a => a.type === game).data[0];
		assert.equal(Object.hasOwn(result, "character"), false);
		if (game === "genshin") {
			assert.equal(result.hilichurl.bindCharacter, false);
		}
	});
}


test("setup keeps separate selections and binding consent when copying account forms", async () => {
	const setup = createSetup();
	const data = [
		{ cookie: "synthetic-a", character: { uid: "222", region: "os_euro" }, hilichurl: { check: true, redeem: false, bindCharacter: true } },
		{ cookie: "synthetic-b", character: { uid: "333", region: "os_usa" }, hilichurl: { check: false, redeem: true, bindCharacter: false } }
	];
	setup.context.importConfigFromText(JSON5.stringify({ accounts: [{ type: "genshin", active: true, data }]}));
	setup.context.generateConfig();
	assert.deepEqual(setup.alerts, []);
	const result = JSON5.parse(await setup.exportedText()).accounts.find(a => a.type === "genshin").data;
	assert.equal(result.length, 2);
	for (const [i, account] of result.entries()) {
		assert.deepEqual(account.character, data[i].character);
		assert.deepEqual(account.hilichurl, data[i].hilichurl);
	}
});

for (const entry of [{ character: { uid: "222" } }, { character: { uid: "oops", region: "os_euro" } }, { hilichurl: { bindCharacter: true } }]) {
	test(`setup refuses an incomplete selection or binding consent without selection: ${JSON.stringify(entry)}`, () => {
		const setup = createSetup();
		setup.context.importConfigFromText(JSON5.stringify({ accounts: [{ type: "genshin", active: true, data: [{ cookie: "synthetic", ...entry }]}]}));
		setup.context.generateConfig();
		assert.equal(setup.alerts.length, 1);
	});
}

test("guided import preserves advanced settings and keeps them attached to the original entries", async () => {
	const setup = createSetup();
	const secondGroup = { id: 99, type: "genshin", active: false, data: [{ allowedPlatforms: []}]};
	const config = {
		loglevel: "warn",
		userAgent: "custom-agent",
		prefix: "?",
		retry: { attempts: 2, delayMs: 200 },
		crons: { checkIn: { mode: "cron", expression: "0 0 * * *", extra: "keep" } },
		platforms: [{ id: 10, type: "telegram", active: false, webhook: { host: "127.0.0.1", port: 9001, extra: true } }],
		accounts: [{ id: 11,
			type: "genshin",
			active: false,
			data: [{
				allowedPlatforms: [10],
				mimo: { check: false, extra: true }
			}]}, secondGroup]
	};
	const roundTripped = await roundTrip(setup, JSON5.stringify(config));
	for (const key of ["loglevel", "prefix", "retry"]) {
		assert.deepEqual(roundTripped[key], config[key]);
	}
	assert.equal(Object.hasOwn(roundTripped, "userAgent"), false);
	assert.deepEqual(roundTripped.accounts[0].data[0].allowedPlatforms, [10]);
	assert.equal(roundTripped.accounts[0].id, 11);
	assert.equal(roundTripped.accounts[0].data[0].mimo.extra, true);
	assert.deepEqual(roundTripped.accounts[1], secondGroup);
	assert.equal(roundTripped.platforms[0].webhook.extra, true);
	assert.equal(roundTripped.crons.checkIn.extra, "keep");
});

test("simple setup round-trips multiple Petit Planet accounts and their saved cookies", async () => {
	const setup = createSetup();
	const accounts = [{ id: 20,
		type: "petit",
		active: true,
		data: [
			{ cookieKey: "shared", allowedPlatforms: [4]},
			{ cookie: "@secret:cookie.petit", allowedPlatforms: []}
		]}];
	const exported = await roundTrip(setup, JSON5.stringify({ accounts }));
	const petit = exported.accounts.find(({ type }) => type === "petit");
	assert.deepEqual(petit, { ...accounts[0],
		data: [
			{ cookie: "@secret:cookie.shared", allowedPlatforms: [4]},
			{ cookie: "@secret:cookie.petit", allowedPlatforms: []}
		]});
	const reexported = await roundTrip(setup, JSON5.stringify(exported));
	assert.deepEqual(reexported.accounts, exported.accounts);
});
