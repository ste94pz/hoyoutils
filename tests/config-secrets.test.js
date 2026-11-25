const assert = require("node:assert/strict");
const fs = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const JSON5 = require("json5");
const Config = require("../classes/config.js");
const HoyoLab = require("../hoyolab-modules/template.js");
const acquireFileLock = require("../object/file-lock.js");

const configModule = require.resolve("../config.js");
const posix = { skip: process.platform === "win32" };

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
		delete require.cache[configModule];
		fs.rmSync(directory, { recursive: true, force: true });
	});

	return {
		directory,
		secretsPath,
		configPath,
		configText,
		load () {
			delete require.cache[configModule];
			return require(configModule);
		},
		writeSecrets (data) {
			const text = typeof data === "string" ? data : JSON5.stringify(data);
			fs.writeFileSync(secretsPath, text, { mode: 0o600 });
			fs.chmodSync(secretsPath, 0o600);
			return text;
		}
	};
}

test("startup migrates credentials, keeps parsed settings and loads the clean file on restart", posix, async t => {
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

	assert.equal(fs.statSync(work.secretsPath).mode & 0o777, 0o600);
	assert.equal(Object.hasOwn(clean, "cookies"), false);
	assert.deepEqual(clean.accounts.map(group => group.data), [
		[{ cookieKey: "main" }, {}],
		[{ cookieKey: "account-2" }],
		[{ cookieKey: "account-2", redeemCode: true }]
	]);
	assert.deepEqual(clean.platforms, [
		{ id: 40, type: "gotify", url: "https://gotify.example", priority: 5 },
		{
			id: 21,
			type: "telegram",
			active: true,
			mode: "webhook",
			chatId: 42,
			webhook: { host: "127.0.0.1", port: 8787 }
		},
		{ id: 30, type: "webhook" },
		{ id: 11, type: "discord", botId: "12" },
		{ id: 12, type: "discord" }
	]);
	assert.deepEqual(secrets.cookies, {
		"account-1": "reserved-key",
		main: cookie,
		reuse: "old-cookie",
		"account-2": inline
	});
	assert.deepEqual(secrets.platforms, {
		11: { token: "discord-token" },
		21: { token: "telegram-token", webhook: { secretToken: "telegram-secret" } },
		30: { url: "https://discord.com/api/webhooks/123/synthetic" },
		40: { token: "gotify-token" }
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

test("a configuration with only credential placeholders does not trigger migration", t => {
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
	assert.equal(fs.readFileSync(work.configPath, "utf8"), work.configText);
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

test("an existing secrets file and inline credentials always block startup without writes", posix, t => {
	const work = fixture(t, { cookies: { main: "inline" } });
	for (const data of [{}, { cookies: { main: "inline" } }, { cookies: { main: "separate" } }, { cookies: { other: "separate" } }]) {
		const existing = work.writeSecrets(data);
		assert.throws(work.load, /already exists and the configuration still has credential fields/);
		assert.equal(fs.readFileSync(work.configPath, "utf8"), work.configText);
		assert.equal(fs.readFileSync(work.secretsPath, "utf8"), existing);
	}
});

test("existing secrets require platform credential fields to be removed", posix, t => {
	const work = fixture(t, {
		platforms: [{ id: 1, type: "telegram", token: "(YOUR_TELEGRAM_BOT_TOKEN)" }]
	});
	const existing = work.writeSecrets({ platforms: { 1: { token: "synthetic" } } });
	assert.throws(work.load, /already exists and the configuration still has credential fields/);
	assert.equal(fs.readFileSync(work.configPath, "utf8"), work.configText);
	assert.equal(fs.readFileSync(work.secretsPath, "utf8"), existing);
});

test("migration refuses a linked source configuration and leaves the original intact", posix, t => {
	const work = fixture(t, { cookies: { main: "inline" } });
	const alias = join(work.directory, "linked-config.json5");
	fs.linkSync(work.configPath, alias);
	assert.throws(work.load, /Could not finish secrets migration/);
	assert.equal(fs.readFileSync(alias, "utf8"), work.configText);
	assert.equal(fs.readFileSync(work.configPath, "utf8"), work.configText);
	assert.equal(fs.existsSync(work.secretsPath), false);
});

test("interrupted migration blocks startup once secrets have been published", posix, t => {
	const work = fixture(t, { accounts: [{ data: [{ cookie: "synthetic" }]}]});
	const failPublication = () => {
		throw new Error("synthetic publication failure");
	};
	const secretsFailure = t.mock.method(fs, "linkSync", failPublication);
	assert.throws(work.load, /Could not finish secrets migration/);
	assert.equal(fs.existsSync(work.secretsPath), false);
	assert.equal(fs.readFileSync(work.configPath, "utf8"), work.configText);
	secretsFailure.mock.restore();

	const configFailure = t.mock.method(fs, "renameSync", failPublication);
	assert.throws(work.load, /Could not finish secrets migration/);
	assert.equal(fs.readFileSync(work.configPath, "utf8"), work.configText);
	const secretText = fs.readFileSync(work.secretsPath, "utf8");
	assert.deepEqual(JSON5.parse(secretText).cookies, { "account-1": "synthetic" });
	assert.equal(fs.readdirSync(work.directory).some(name => name.endsWith(".tmp")), false);
	configFailure.mock.restore();

	assert.throws(work.load, /already exists and the configuration still has credential fields/);
	assert.equal(fs.readFileSync(work.configPath, "utf8"), work.configText);
	assert.equal(fs.readFileSync(work.secretsPath, "utf8"), secretText);
});

test("a secrets file created during migration is preserved", posix, t => {
	const work = fixture(t, { cookies: { main: "inline" } });
	const link = fs.linkSync;
	const existing = "{ cookies: { main: 'manual' } }";
	t.mock.method(fs, "linkSync", (source, destination) => {
		assert.equal(destination, work.secretsPath);
		work.writeSecrets(existing);
		link(source, destination);
	});
	assert.throws(work.load, /Could not finish secrets migration/);
	assert.equal(fs.readFileSync(work.configPath, "utf8"), work.configText);
	assert.equal(fs.readFileSync(work.secretsPath, "utf8"), existing);
});

test("a concurrent migration lock prevents startup and leaves credentials untouched", { skip: process.platform !== "linux" }, t => {
	const work = fixture(t, { cookies: { main: "inline" } });
	const unlock = acquireFileLock(join(work.directory, ".hoyoutils-secrets.lock"));
	try {
		assert.throws(work.load, /Could not lock the configuration/);
		assert.equal(fs.readFileSync(work.configPath, "utf8"), work.configText);
		assert.equal(fs.existsSync(work.secretsPath), false);
	}
	finally {
		unlock();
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

test("malformed configuration and secrets are rejected without leaking values", posix, t => {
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

test("Windows requires manual migration and accepts the resulting sibling file", t => {
	const platform = Object.getOwnPropertyDescriptor(process, "platform");
	Object.defineProperty(process, "platform", { ...platform, value: "win32" });
	t.after(() => Object.defineProperty(process, "platform", platform));

	const work = fixture(t, {
		accounts: [
			{ data: [{ cookie: "synthetic-cookie" }], type: "honkai" }
		],
		platforms: [{ id: 7, type: "telegram", active: true, token: "synthetic-token" }]
	});
	assert.throws(work.load, /Windows requires manual credential migration/);
	assert.equal(fs.existsSync(work.secretsPath), false);
	assert.equal(fs.readFileSync(work.configPath, "utf8"), work.configText);

	const saved = work.writeSecrets({
		cookies: { main: "synthetic-cookie" },
		platforms: { 7: { token: "synthetic-token" } }
	});
	assert.throws(work.load, /already exists and the configuration still has credential fields/);
	assert.equal(fs.readFileSync(work.configPath, "utf8"), work.configText);
	assert.equal(fs.readFileSync(work.secretsPath, "utf8"), saved);

	const cleaned = JSON5.stringify({
		accounts: [
			{ data: [{ cookieKey: "main" }], type: "honkai" }
		],
		platforms: [{ id: 7, type: "telegram", active: true }]
	});
	fs.writeFileSync(work.configPath, cleaned);
	if (platform.value !== "win32") {
		// Exercise the Windows branch independently of POSIX mode bits.
		fs.chmodSync(work.secretsPath, 0o640);
	}
	const config = work.load();
	assert.equal(config.cookies.main, "synthetic-cookie");
	assert.equal(config.platforms[0].token, "synthetic-token");
	assert.equal(fs.readFileSync(work.configPath, "utf8"), cleaned);
	assert.equal(fs.readFileSync(work.secretsPath, "utf8"), saved);
});
