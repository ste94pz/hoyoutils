const assert = require("node:assert/strict");
const fs = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const JSON5 = require("json5");
const Config = require("../classes/config.js");
const HoyoLab = require("../hoyolab-modules/template.js");
const { acquireFileLock, supportsFileLock } = require("../object/file-lock.js");
const windowsFiles = require("../object/windows-config-file.js");

const { cookieReference, platformReference } = require("../object/secret-references.js");
const loadConfig = require("../object/config-secrets.js");
const { configFiles } = require("../object/config-editor.js");
const windows = process.platform === "win32";
const posix = { skip: windows };
const deviceSuffix = /; _MHYUUID=[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

function fixture (t, config = {}) {
	const directory = fs.mkdtempSync(join(tmpdir(), "hoyoutils-secrets-"));
	const previous = process.env.CONFIG_PATH;
	const configPath = join(directory, "custom-config.json5");
	const secretsPath = join(directory, "secrets.json5");
	const configText = JSON5.stringify(config);
	fs.writeFileSync(configPath, configText);
	process.env.CONFIG_PATH = configPath;
	t.after(() => {
		if (previous === undefined) {
			delete process.env.CONFIG_PATH;
		}
		else {
			process.env.CONFIG_PATH = previous;
		}
		fs.rmSync(directory, { recursive: true, force: true });
	});

	return {
		directory,
		secretsPath,
		configPath,
		configText,
		load () {
			configFiles(configPath).recover();
			return loadConfig(configPath);
		},
		writeSecrets (data) {
			const text = typeof data === "string" ? data : JSON5.stringify(data);
			fs.writeFileSync(secretsPath, text, { mode: 0o600 });
			fs.chmodSync(secretsPath, 0o600);
			return text;
		}
	};
}

test("startup migrates credentials, keeps parsed settings and loads the clean file on restart", async t => {
	const cookie = "ltoken_v2=synthetic; ltuid_v2=123; ltmid_v2=synthetic; stoken=synthetic-refresh";
	const inline = cookie.replace("123", "456");
	const work = fixture(t, {
		cookies: { main: cookie, reuse: "old-cookie", "account-1": "reserved-key" },
		accounts: [
			{
				id: 1,
				type: "honkai",
				data: [{ cookieKey: "main" }, { cookie: "" }]
			},
			{
				id: 2,
				type: "honkai",
				data: [{ cookieKey: "main", cookie: inline }]
			},
			{
				id: 3,
				type: "termis",
				data: [{ cookie: inline, redeemCode: true }]
			}
		],
		platforms: [
			{
				id: 40,
				type: "gotify",
				url: "https://gotify.example",
				priority: 5,
				token: "gotify-token"
			},
			{
				id: 21,
				type: "telegram",
				active: true,
				mode: "webhook",
				token: "telegram-token",
				chatId: 42,
				webhook: { host: "127.0.0.1", port: 8787, secretToken: "telegram-secret" }
			},
			{ id: 30, type: "webhook", url: "https://discord.com/api/webhooks/123/synthetic" },
			{ id: 11, type: "discord", botId: "12", token: "discord-token" },
			{ id: 12, type: "discord", token: "(YOUR_DISCORD_BOT_TOKEN)" }
		]
	});
	const config = work.load();
	const cleanText = fs.readFileSync(work.configPath, "utf8");
	const secretText = fs.readFileSync(work.secretsPath, "utf8");
	const clean = JSON5.parse(cleanText);
	const secrets = JSON5.parse(secretText);
	const storedCookie = secrets[cookieReference("main")];
	const storedInline = secrets[cookieReference("account-2")];
	assert.match(storedCookie, deviceSuffix);
	assert.match(storedInline, deviceSuffix);
	assert.equal(storedCookie.replace(deviceSuffix, ""), cookie);
	assert.equal(storedInline.replace(deviceSuffix, ""), inline);

	if (!windows) {
		assert.equal(fs.statSync(work.secretsPath).mode & 0o777, 0o600);
	}
	assert.deepEqual(clean.cookies, { main: cookieReference("main"), reuse: cookieReference("reuse"), "account-1": cookieReference("account-1") });
	assert.deepEqual(clean.accounts.map(group => group.data), [
		[{ cookie: cookieReference("main") }, { cookie: "" }],
		[{ cookie: cookieReference("account-2") }],
		[{ cookie: cookieReference("account-2"), redeemCode: true }]
	]);
	assert.deepEqual(clean.platforms, [
		{ id: 40, type: "gotify", url: "https://gotify.example", priority: 5, token: platformReference(40, "token") },
		{
			id: 21,
			type: "telegram",
			active: true,
			mode: "webhook",
			chatId: 42,
			token: platformReference(21, "token"),
			webhook: { host: "127.0.0.1", port: 8787, secretToken: platformReference(21, "webhook.secretToken") }
		},
		{ id: 30, type: "webhook", url: platformReference(30, "url") },
		{ id: 11, type: "discord", botId: "12", token: platformReference(11, "token") },
		{ id: 12, type: "discord", token: platformReference(12, "token") }
	]);
	assert.deepEqual(secrets, {
		[cookieReference("account-1")]: "reserved-key",
		[cookieReference("main")]: storedCookie,
		[cookieReference("reuse")]: "old-cookie",
		[cookieReference("account-2")]: storedInline,
		[platformReference(11, "token")]: "discord-token",
		[platformReference(21, "token")]: "telegram-token",
		[platformReference(21, "webhook.secretToken")]: "telegram-secret",
		[platformReference(30, "url")]: "https://discord.com/api/webhooks/123/synthetic",
		[platformReference(40, "token")]: "gotify-token"
	});
	assert.equal(config.platforms[1].webhook.secretToken, "telegram-secret");
	assert.equal(config.platforms[1].webhook.port, 8787);
	assert.equal(config.platforms[0].token, "gotify-token");
	assert.deepEqual(work.load(), config);
	assert.equal(fs.readFileSync(work.configPath, "utf8"), cleanText);
	assert.equal(fs.readFileSync(work.secretsPath, "utf8"), secretText);

	t.after(() => {
		delete globalThis.app;
		Config.data.clear();
		HoyoLab.list.length = 0;
	});
	await Config.load(config);
	globalThis.app = { Config };
	const [first, second] = config.accounts.slice(0, 2).map(group => new HoyoLab("honkai", group).data[0]);
	assert.equal(first.ltuid, "123");
	assert.equal(second.ltuid, "456");
	assert.equal(first.refreshCookie, "stoken=synthetic-refresh; mid=synthetic");
	assert.equal(new HoyoLab("honkai", { id: 5, data: [{}]}).data.length, 0);
});

test("saved cookies use one UUID per stored value and replacement rotates it", t => {
	const main = cookieReference("main");
	const other = "@secret:custom.cookie";
	const untouched = cookieReference("browser");
	const unused = cookieReference("unused");
	const config = {
		accounts: [
			{ data: [{ cookie: main }, { cookie: other }]},
			{ data: [{ cookie: main }]}
		]
	};
	const work = fixture(t, config);
	const cookie = "ltoken_v2=first; ltuid_v2=123; ltmid_v2=synthetic";
	const browserCookie = `${cookie}; _MHYUUID=original-browser-id`;
	work.writeSecrets({ [main]: cookie, [other]: cookie, [untouched]: browserCookie, [unused]: "opaque" });

	const runtime = work.load();
	const saved = JSON5.parse(fs.readFileSync(work.secretsPath, "utf8"));
	assert.match(saved[main], deviceSuffix);
	assert.match(saved[other], deviceSuffix);
	assert.equal(saved[main].replace(deviceSuffix, ""), cookie);
	assert.equal(runtime.cookies.main, saved[main]);
	assert.equal(runtime.accounts[0].data[1].cookie, saved[other]);
	assert.equal(saved[untouched], browserCookie);
	assert.equal(saved[unused], "opaque");
	assert.equal(fs.readFileSync(work.configPath, "utf8"), work.configText);
	assert.deepEqual(work.load(), runtime);

	const editor = configFiles(work.configPath);
	const snapshot = editor.load();
	const nextCookie = cookie.replace("first", "replacement");
	// Both guided sign-in and the JSON5 editor submit replacements through this draft save.
	const updated = editor.save({ ...snapshot, secrets: JSON5.stringify({ ...saved, [main]: nextCookie }) }, () => {});
	const next = JSON5.parse(updated.secrets);
	assert.match(next[main], deviceSuffix);
	assert.equal(next[main].replace(deviceSuffix, ""), nextCookie);
	assert.notEqual(next[main].match(deviceSuffix)[0], saved[main].match(deviceSuffix)[0]);
	assert.deepEqual(next, { ...saved, [main]: next[main] });
	assert.equal(work.load().cookies.main, next[main]);
	assert.equal(editor.load().revision, updated.revision);
});

test("a retried inline migration reuses UUIDs already published to secrets", t => {
	const main = cookieReference("main");
	const account = cookieReference("account-1");
	const first = "ltoken_v2=first; ltuid_v2=123; ltmid_v2=synthetic";
	const second = "ltoken_v2=second; ltuid_v2=456; ltmid_v2=synthetic";
	const work = fixture(t, { cookies: { main: first }, accounts: [{ data: [{ cookie: first }, { cookie: second }]}]});
	const originalSecrets = {
		[main]: `${first}; _MHYUUID=11111111-1111-4111-8111-111111111111`,
		[account]: `${second}; _MHYUUID=22222222-2222-4222-8222-222222222222`
	};
	const secretText = work.writeSecrets(originalSecrets);
	work.load();
	assert.equal(fs.readFileSync(work.secretsPath, "utf8"), secretText);
	assert.deepEqual(JSON5.parse(fs.readFileSync(work.configPath, "utf8")).accounts[0].data, [{ cookie: main }, { cookie: account }]);
});

test("only the sibling secrets file is considered and unresolved references stop startup", t => {
	const ref = { accounts: [{ data: [{ cookieKey: "main" }]}]};
	const work = fixture(t, ref);
	const ignored = join(work.directory, "other.json5");
	fs.writeFileSync(ignored, "{cookies: {main: 'synthetic'}}", { mode: 0o600 });
	const previous = process.env.SECRETS_PATH;
	process.env.SECRETS_PATH = ignored;
	t.after(() => {
		if (previous === undefined) {
			delete process.env.SECRETS_PATH;
		}
		else {
			process.env.SECRETS_PATH = previous;
		}
	});
	assert.throws(work.load, /Invalid secrets or credential references/);
	assert.equal(fs.readFileSync(work.configPath, "utf8"), work.configText);
	assert.equal(fs.existsSync(work.secretsPath), false);
});

test("a clean configuration without credentials starts without writing either file", t => {
	const work = fixture(t, { platforms: [{ id: 1, type: "telegram", active: false }]});
	assert.deepEqual(work.load(), JSON5.parse(work.configText));
	assert.equal(fs.readFileSync(work.configPath, "utf8"), work.configText);
	assert.equal(fs.existsSync(work.secretsPath), false);
});

test("legacy placeholders become named references without creating a secrets file", t => {
	const work = fixture(t, {
		cookies: { unused: "" },
		accounts: [
			{
				type: "honkai",
				data: [{ cookie: "" }]
			}
		],
		platforms: [{ id: 1, type: "telegram", token: "(YOUR_TELEGRAM_BOT_TOKEN)" }]
	});
	work.load();
	assert.equal(JSON5.parse(fs.readFileSync(work.configPath, "utf8")).platforms[0].token, platformReference(1, "token"));
	assert.equal(fs.existsSync(work.secretsPath), false);
});

test("secrets file must be a regular private file without links", posix, t => {
	const work = fixture(t, { cookies: { main: "inline" } });
	fs.mkdirSync(work.secretsPath);
	assert.throws(work.load, /must be a regular file/);
	fs.rmdirSync(work.secretsPath);
	const text = work.writeSecrets({ cookies: { main: "synthetic" } });
	for (const mode of [0o644, 0o640, 0o400, 0o700]) {
		fs.chmodSync(work.secretsPath, mode);
		assert.throws(work.load, /must have verifiable mode 600/);
	}
	fs.chmodSync(work.secretsPath, 0o600);
	const alias = join(work.directory, "alias.json5");
	fs.renameSync(work.secretsPath, alias);
	fs.symlinkSync(alias, work.secretsPath);
	assert.throws(work.load, /must be a regular file without links/);
	assert.equal(fs.readFileSync(alias, "utf8"), text);
	fs.unlinkSync(alias);
	assert.throws(work.load, /must be a regular file without links/);
	assert.equal(fs.readFileSync(work.configPath, "utf8"), work.configText);
});

test("inline credentials update an existing secrets file without losing unrelated entries", t => {
	const work = fixture(t, {
		cookies: { main: "inline", shared: "@secret" },
		accounts: [{ data: [{ cookieKey: "main" }, { cookie: "another-cookie" }]}],
		platforms: [{ id: 1, type: "telegram", token: "new-token", webhook: { host: "127.0.0.1" } }]
	});
	work.writeSecrets({
		cookies: { main: "old-cookie", shared: "keep-cookie", "account-1": "reserved" },
		platforms: { 1: { token: "old-token", webhook: { secretToken: "keep-secret" } } }
	});
	const config = work.load();
	const clean = JSON5.parse(fs.readFileSync(work.configPath, "utf8"));
	assert.deepEqual(clean.cookies, { main: cookieReference("main"), shared: cookieReference("shared") });
	assert.deepEqual(clean.accounts[0].data, [{ cookie: cookieReference("main") }, { cookie: cookieReference("account-2") }]);
	assert.deepEqual(clean.platforms[0], {
		id: 1,
		type: "telegram",
		token: platformReference(1, "token"),
		webhook: { host: "127.0.0.1", secretToken: platformReference(1, "webhook.secretToken") }
	});
	assert.deepEqual(config.cookies, {
		main: "inline", shared: "keep-cookie", "account-1": "reserved", "account-2": "another-cookie"
	});
	assert.equal(config.platforms[0].token, "new-token");
	assert.equal(config.platforms[0].webhook.secretToken, "keep-secret");
	assert.deepEqual(work.load(), config);
});

test("existing separated credentials gain placeholders without rewriting the secrets file", t => {
	const work = fixture(t, {
		platforms: [
			{ id: 1, type: "telegram", token: "(YOUR_TELEGRAM_BOT_TOKEN)" },
			{ id: 2, type: "discord" }
		]
	});
	const existing = work.writeSecrets("// comment\n{ '@secret:platform.1.token': 'telegram', '@secret:platform.2.token': 'discord' }");
	assert.deepEqual(work.load().platforms.map(platform => platform.token), ["telegram", "discord"]);
	assert.deepEqual(JSON5.parse(fs.readFileSync(work.configPath, "utf8")).platforms.map(platform => platform.token),
		[platformReference(1, "token"), platformReference(2, "token")]);
	assert.equal(fs.readFileSync(work.secretsPath, "utf8"), existing);
});

test("exact flat keys can be shared and survive platform ID changes", t => {
	const shared = "@secret:shared.bot";
	const cookie = "@secret:alternate-login";
	const work = fixture(t, {
		accounts: [{ data: [{ cookie }]}],
		platforms: [{ id: 51, type: "telegram", active: true, token: shared }, { id: 99, type: "telegram", token: shared }]
	});
	const existing = work.writeSecrets({ [shared]: "synthetic-token", [cookie]: "synthetic-cookie", "@secret:spare": "unused" });
	const config = work.load();
	assert.equal(config.accounts[0].data[0].cookie, "synthetic-cookie");
	assert.deepEqual(config.platforms.map(platform => platform.token), ["synthetic-token", "synthetic-token"]);
	assert.equal(fs.readFileSync(work.configPath, "utf8"), work.configText);
	assert.equal(fs.readFileSync(work.secretsPath, "utf8"), existing);
});

test("a legacy secrets file can be flattened without rewriting config", t => {
	const work = fixture(t, { accounts: [{ data: [{ cookie: cookieReference("main") }]}]});
	work.writeSecrets({ cookies: { main: "synthetic-cookie" } });
	assert.equal(work.load().cookies.main, "synthetic-cookie");
	assert.equal(fs.readFileSync(work.configPath, "utf8"), work.configText);
	assert.deepEqual(JSON5.parse(fs.readFileSync(work.secretsPath, "utf8")), { [cookieReference("main")]: "synthetic-cookie" });
});

test("unresolved named cookie placeholders stop startup without writes", t => {
	const work = fixture(t, { cookies: { missing: "@secret" } });
	const existing = work.writeSecrets({ cookies: { keep: "synthetic" } });
	assert.throws(work.load, /Invalid secrets or credential references/);
	assert.equal(fs.readFileSync(work.configPath, "utf8"), work.configText);
	assert.equal(fs.readFileSync(work.secretsPath, "utf8"), existing);
});

test("migration refuses a linked source configuration and leaves the original intact", t => {
	const work = fixture(t, { cookies: { main: "inline" } });
	const alias = join(work.directory, "linked-config.json5");
	fs.linkSync(work.configPath, alias);
	assert.throws(work.load, /Could not finish secrets migration/);
	assert.equal(fs.readFileSync(alias, "utf8"), work.configText);
	assert.equal(fs.readFileSync(work.configPath, "utf8"), work.configText);
	assert.equal(fs.existsSync(work.secretsPath), false);
});

test("interrupted migration resumes after secrets have been published", t => {
	const work = fixture(t, { accounts: [{ data: [{ cookie: "synthetic" }]}]});
	const failPublication = () => {
		throw new Error("synthetic publication failure");
	};
	const publish = windowsFiles.publish;
	const secretsFailure = windows
		? t.mock.method(windowsFiles, "publish", failPublication)
		: t.mock.method(fs, "linkSync", failPublication);
	assert.throws(work.load, /Could not finish secrets migration/);
	assert.equal(fs.existsSync(work.secretsPath), false);
	assert.equal(fs.readFileSync(work.configPath, "utf8"), work.configText);
	secretsFailure.mock.restore();

	const configFailure = windows
		? t.mock.method(windowsFiles, "publish", (path, ...args) => {
			if (path === work.configPath) {
				failPublication();
			}
			publish(path, ...args);
		})
		: t.mock.method(fs, "renameSync", failPublication);
	assert.throws(work.load, /Could not finish secrets migration/);
	assert.equal(fs.readFileSync(work.configPath, "utf8"), work.configText);
	const secretText = fs.readFileSync(work.secretsPath, "utf8");
	assert.deepEqual(JSON5.parse(secretText), { [cookieReference("account-1")]: "synthetic" });
	assert.equal(fs.readdirSync(work.directory).some(name => name.endsWith(".tmp")), false);
	configFailure.mock.restore();

	assert.equal(work.load().cookies["account-1"], "synthetic");
	assert.deepEqual(JSON5.parse(fs.readFileSync(work.configPath, "utf8")).accounts[0].data, [{ cookie: cookieReference("account-1") }]);
	assert.equal(fs.readFileSync(work.secretsPath, "utf8"), secretText);
});

test("a secrets file created during migration is preserved", t => {
	const work = fixture(t, { cookies: { main: "inline" } });
	const existing = "{ cookies: { main: 'manual' } }";
	if (windows) {
		const publish = windowsFiles.publish;
		t.mock.method(windowsFiles, "publish", (path, ...args) => {
			assert.equal(path, work.secretsPath);
			work.writeSecrets(existing);
			publish(path, ...args);
		});
	}
	else {
		const link = fs.linkSync;
		t.mock.method(fs, "linkSync", (source, destination) => {
			assert.equal(destination, work.secretsPath);
			work.writeSecrets(existing);
			link(source, destination);
		});
	}
	assert.throws(work.load, /Could not finish secrets migration/);
	assert.equal(fs.readFileSync(work.configPath, "utf8"), work.configText);
	assert.equal(fs.readFileSync(work.secretsPath, "utf8"), existing);
});

test("the editor and migration share the configuration lock", { skip: !supportsFileLock }, t => {
	const work = fixture(t, { cookies: { main: "inline" } });
	const { configFiles } = require("../object/config-editor.js");
	const lock = acquireFileLock(join(work.directory, ".hoyoutils-secrets.lock"));
	try {
		assert.throws(work.load, /Could not lock the configuration/);
		assert.throws(() => configFiles(work.configPath).load());
		assert.equal(fs.readFileSync(work.configPath, "utf8"), work.configText);
		assert.equal(fs.existsSync(work.secretsPath), false);
	}
	finally {
		lock.release();
	}
	assert.equal(work.load().cookies.main, "inline");
});

test("missing active platform credentials fail before creating any files", t => {
	const work = fixture(t, {
		cookies: { main: "inline" },
		platforms: [{ id: 1, type: "telegram", active: true, mode: "webhook", token: "synthetic" }]
	});
	assert.throws(work.load, /Invalid secrets or credential references/);
	assert.equal(fs.readFileSync(work.configPath, "utf8"), work.configText);
	assert.equal(fs.existsSync(work.secretsPath), false);
});

test("malformed configuration and secrets are rejected without leaking values", t => {
	const work = fixture(t);
	const malformed = "{ cookies: { main: 'synthetic-hidden\n' } }";
	fs.writeFileSync(work.configPath, malformed);
	assert.throws(work.load, e => /as a JSON5 object/.test(e.message) && !e.stack.includes("synthetic-hidden") && !e.cause);
	fs.writeFileSync(work.configPath, work.configText);
	work.writeSecrets(malformed);
	assert.throws(work.load, e => /as JSON5/.test(e.message) && !e.stack.includes("synthetic-hidden") && !e.cause);
	work.writeSecrets({ cookies: { main: ["synthetic-hidden"]} });
	assert.throws(work.load, e => /Invalid secrets or credential references/.test(e.message) && !e.stack.includes("synthetic-hidden"));
});

test("Windows and macOS reserve case variants of the secrets filename", { skip: !windows && process.platform !== "darwin" }, t => {
	const work = fixture(t);
	const loadConfig = require("../object/config-secrets.js");
	assert.throws(() => loadConfig(join(work.directory, "SECRETS.JSON5")), /configuration file must be separate/);
});

test("startup and reload replace legacy Notes settings with thresholds and preserve the secrets file", t => {
	const legacy = {
		crons: { stamina: "retired",
			expedition: "retired",
			realmCurrency: "retired",
			blacklist: ["realm-currency"],
			shopStatus: "0 * * * *" },
		accounts: [
			{ type: "genshin",
				data: [{ cookieKey: "main",
					stamina: { check: true, threshold: 179.1, persistent: true },
					expedition: { check: true },
					realm: { check: true },
					allowedPlatforms: [4]}]},
			{ type: "starrail", data: [{ stamina: { check: true, threshold: 200 }, notesAlerts: { stamina: ["90%"]} }]},
			{ type: "zenless", data: [{ stamina: { check: false, persistent: true } }]}
		]
	};
	const work = fixture(t, legacy);
	const flatSecrets = { [cookieReference("main")]: "separated-cookie" };
	const secretText = work.writeSecrets(`// keep formatting\n${JSON5.stringify(flatSecrets)}\n`);
	const expected = {
		crons: { blacklist: ["realm-currency"], shopStatus: "0 * * * *" },
		accounts: [
			{ type: "genshin",
				data: [{ cookieKey: "main",
					allowedPlatforms: [4],
					notesAlerts: { stamina: [180], expedition: ["all"], realmCurrency: ["full"]} }]},
			{ type: "starrail", data: [{ notesAlerts: { stamina: ["90%"]} }]},
			{ type: "zenless", data: [{ notesAlerts: {} }]}
		]
	};
	const migrated = work.load();
	const text = fs.readFileSync(work.configPath, "utf8");
	const persisted = structuredClone(expected);
	const account = persisted.accounts[0].data[0];
	delete account.cookieKey;
	account.cookie = cookieReference("main");
	assert.deepEqual(JSON5.parse(text), persisted);
	assert.deepEqual(migrated.accounts, expected.accounts);
	assert.deepEqual(work.load(), migrated);
	assert.equal(fs.readFileSync(work.configPath, "utf8"), text);

	fs.writeFileSync(work.configPath, work.configText);
	assert.deepEqual(loadConfig(work.configPath, { reload: true }), migrated);
	assert.equal(fs.readFileSync(work.secretsPath, "utf8"), secretText);
	assert.equal(fs.readFileSync(work.configPath, "utf8"), text);

	fs.writeFileSync(work.configPath, work.configText);
	work.writeSecrets({ cookies: { main: "separated-cookie" } });
	assert.deepEqual(loadConfig(work.configPath, { reload: true }), migrated);
	assert.deepEqual(JSON5.parse(fs.readFileSync(work.secretsPath, "utf8")), flatSecrets);
	assert.deepEqual(JSON5.parse(fs.readFileSync(work.configPath, "utf8")), persisted);
});

test("an unresolved credential reference prevents a Notes migration from changing either file", t => {
	const work = fixture(t, { accounts: [{ type: "genshin",
		data: [{
			cookie: cookieReference("missing"), stamina: { check: true, threshold: 100 }
		}]}]});
	const original = work.writeSecrets("{}");
	assert.throws(work.load, /Invalid secrets or credential references/u);
	assert.equal(fs.readFileSync(work.configPath, "utf8"), work.configText);
	assert.equal(fs.readFileSync(work.secretsPath, "utf8"), original);
});

test("startup and reload validate before rewriting invalid legacy settings", t => {
	const { validateRuntime } = require("../object/runtime-config.js");
	const work = fixture(t, {
		crons: { checkIn: "invalid expression", stamina: "retired" },
		accounts: [{ type: "genshin", active: false, data: [{ stamina: { check: true, threshold: 160 } }]}],
		platforms: [{ type: "gotify", active: false }]
	});
	const original = `// retain comments on rejection\n${work.configText}`;
	fs.writeFileSync(work.configPath, original);
	for (const reload of [false, true]) {
		assert.throws(() => loadConfig(work.configPath, { validate: validateRuntime, reload }));
		assert.equal(fs.readFileSync(work.configPath, "utf8"), original);
		assert.equal(fs.existsSync(work.secretsPath), false);
	}
});
