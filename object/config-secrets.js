const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const { basename, dirname, join, resolve } = require("node:path");
const JSON5 = require("json5");
const { t, setLanguage } = require("../localization/index.js");
const { migrateNotesAlerts } = require("../hoyolab-modules/notes-alert-settings.js");
const { acquireFileLock, supportsFileLock } = require("./file-lock.js");

const journalName = ".hoyoutils-config-transaction.json";
const secretsName = "secrets.json5";
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const isSecret = value => typeof value === "string" && value.trim().length > 0;
const serialize = data => `${JSON5.stringify(data, null, 4)}\n`;

const platformFields = {
	discord: ["token"],
	telegram: ["token", "secretToken"],
	webhook: ["url"],
	gotify: ["token"]
};

const placeholders = new Set([
	"YOUR_DISCORD_BOT_TOKEN",
	"YOUR_TELEGRAM_BOT_TOKEN",
	"YOUR_TELEGRAM_WEBHOOK_SECRET",
	"YOUR_WEBHOOK_URL",
	"YOUR_GOTIFY_APP_TOKEN"
].flatMap(value => [value, `(${value})`]));
placeholders.add("123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11");

function readConfig (path) {
	let fd;
	try {
		fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
		if (!fs.fstatSync(fd).isFile()) {
			throw new Error();
		}
		const text = fs.readFileSync(fd, "utf8");
		const config = JSON5.parse(text);
		if (!isObject(config)) {
			throw new Error();
		}
		return { config, text };
	}
	catch (e) {
		if (e.code === "ENOENT") {
			throw new Error(t `No config file (${path}) was found. Follow the installation guide.`);
		}
		throw new Error(t `Could not read the configuration file (${path}) as a JSON5 object.`);
	}
	finally {
		if (fd !== undefined) {
			fs.closeSync(fd);
		}
	}
}

function readSecrets (path, raw = false) {
	let current;
	try {
		current = fs.lstatSync(path, { bigint: true });
	}
	catch (e) {
		if (e.code === "ENOENT") {
			return undefined;
		}
		throw new Error(t `Could not open the secrets file (${path}). Check its location and permissions.`);
	}
	const invalidFile = () => new Error(t `The secrets path (${path}) must be a regular file without links.`);
	if (!current.isFile() || current.nlink !== 1n) {
		throw invalidFile();
	}

	let fd;
	try {
		fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW);
	}
	catch {
		throw new Error(t `Could not open the secrets file (${path}). Check its location and permissions.`);
	}

	try {
		const stat = fs.fstatSync(fd, { bigint: true });
		if (!stat.isFile() || stat.nlink !== 1n || stat.dev !== current.dev || stat.ino !== current.ino) {
			throw invalidFile();
		}
		if (process.platform !== "win32" && (stat.mode & 0o7777n) !== 0o600n) {
			throw new Error(t `The secrets file (${path}) must have verifiable mode 600.`);
		}
		try {
			const text = fs.readFileSync(fd, "utf8");
			return raw ? text : JSON5.parse(text);
		}
		catch {
			// The parser may quote some of the input.
			throw new Error(t `Could not read the secrets file (${path}) as JSON5.`);
		}
	}
	finally {
		fs.closeSync(fd);
	}
}

function credentialsFor (platforms, id, invalid) {
	const matches = platforms.filter(platform => typeof platform?.id === "number" && String(platform.id) === id);
	const [platform] = matches;
	if (matches.length !== 1 || !Object.hasOwn(platformFields, platform.type)) {
		throw invalid();
	}
	return platformFields[platform.type];
}

function prepare (config, path, existing) {
	const invalid = () => new Error(t `Invalid secrets or credential references (${path}). Check the installation guide.`);
	const data = existing === undefined ? {} : existing;
	const platforms = config.platforms ?? [];
	const accounts = config.accounts ?? [];
	if (!isObject(data) || Object.keys(data).some(key => key !== "cookies" && key !== "platforms")
		|| !Array.isArray(platforms) || !Array.isArray(accounts)) {
		throw invalid();
	}
	const cookies = Object.assign(Object.create(null), data.cookies);
	const platformSecrets = Object.assign(Object.create(null), data.platforms);
	if ((Object.hasOwn(data, "cookies") && !isObject(data.cookies))
		|| (Object.hasOwn(data, "platforms") && !isObject(data.platforms))
		|| !Object.values(cookies).every(isSecret)) {
		throw invalid();
	}
	for (const [id, credentials] of Object.entries(platformSecrets)) {
		const fields = credentialsFor(platforms, id, invalid);
		if (!isObject(credentials) || Object.entries(credentials).some(([key, value]) => key === "webhook"
			? !fields.includes("secretToken") || !isObject(value) || Object.keys(value).length !== 1
				|| !Object.hasOwn(value, "secretToken") || !isSecret(value.secretToken) || placeholders.has(value.secretToken)
			: key === "secretToken" || !fields.includes(key) || !isSecret(value) || placeholders.has(value))) {
			throw invalid();
		}
	}

	let needsMigration = false;
	const requireLegacyConfig = () => {
		if (existing !== undefined) {
			throw new Error(t `The secrets file (${path}) already exists and the configuration still has credential fields. Complete the separation manually before restarting.`);
		}
	};
	const takeInline = (source, key) => {
		requireLegacyConfig();
		const value = source[key];
		delete source[key];
		if (value !== null && value !== undefined && typeof value !== "string") {
			throw invalid();
		}
		return value;
	};
	const store = (target, key, value) => {
		target[key] = value;
		needsMigration = true;
	};

	if (Object.hasOwn(config, "cookies")) {
		requireLegacyConfig();
		const { cookies: inline } = config;
		if (!isObject(inline)) {
			throw invalid();
		}
		for (const key of Object.keys(inline)) {
			const cookie = takeInline(inline, key);
			if (isSecret(cookie)) {
				store(cookies, key, cookie);
			}
		}
		delete config.cookies;
	}

	let nextCookie = 1;
	for (const group of accounts) {
		if (!isObject(group) || (Object.hasOwn(group, "data") && !Array.isArray(group.data))) {
			throw invalid();
		}
		for (const account of group.data ?? []) {
			if (!isObject(account)) {
				throw invalid();
			}
			if (Object.hasOwn(account, "cookie")) {
				const cookie = takeInline(account, "cookie");
				if (isSecret(cookie)) {
					let key = Object.keys(cookies).find(name => cookies[name] === cookie);
					if (key === undefined) {
						do {
							key = `account-${nextCookie++}`;
						} while (Object.hasOwn(cookies, key));
						store(cookies, key, cookie);
					}
					account.cookieKey = key;
				}
			}
			if (Object.hasOwn(account, "cookieKey") && (!isSecret(account.cookieKey) || !Object.hasOwn(cookies, account.cookieKey))) {
				throw invalid();
			}
		}
	}

	for (const platform of platforms) {
		if (!isObject(platform)) {
			throw invalid();
		}
		const fields = Object.hasOwn(platformFields, platform.type) ? platformFields[platform.type] : [];
		if ((Object.hasOwn(platform, "token") && !fields.includes("token"))
			|| (Object.hasOwn(platform.webhook ?? {}, "secretToken") && !fields.includes("secretToken"))) {
			throw invalid();
		}
		const id = typeof platform.id === "number" ? String(platform.id) : undefined;
		for (const key of fields) {
			const source = key === "secretToken" ? platform.webhook : platform;
			if (source && Object.hasOwn(source, key)) {
				const value = takeInline(source, key);
				if (isSecret(value) && !placeholders.has(value)) {
					credentialsFor(platforms, id, invalid);
					platformSecrets[id] ??= {};
					const credentials = platformSecrets[id];
					if (key === "secretToken") {
						credentials.webhook ??= {};
					}
					const target = key === "secretToken" ? credentials.webhook : credentials;
					store(target, key, value);
				}
			}
			const credentials = id === undefined ? undefined : platformSecrets[id];
			const value = key === "secretToken" ? credentials?.webhook?.secretToken : credentials?.[key];
			if (platform.active && (key !== "secretToken" || platform.mode === "webhook") && !isSecret(value)) {
				throw invalid();
			}
		}
	}

	return { needsMigration, secrets: { cookies, platforms: platformSecrets } };
}

function publishFile (path, text, create = false, lock) {
	if (process.platform === "win32") {
		return require("./windows-config-file.js").publish(path, text, create, lock?.fd);
	}
	const temporary = join(dirname(path), `.hoyoutils-secrets-${randomUUID()}.tmp`);
	const fd = fs.openSync(temporary, "wx", 0o600);
	try {
		try {
			fs.fchmodSync(fd, 0o600);
			if ((fs.fstatSync(fd).mode & 0o7777) !== 0o600) {
				throw new Error();
			}
			fs.writeFileSync(fd, text, "utf8");
			fs.fsyncSync(fd);
		}
		finally {
			fs.closeSync(fd);
		}
		if (create) {
			// Publish the complete file without replacing an existing directory entry.
			fs.linkSync(temporary, path);
			fs.unlinkSync(temporary);
		}
		else {
			fs.renameSync(temporary, path);
		}
	}
	catch (e) {
		fs.rmSync(temporary, { force: true });
		throw e;
	}
}

function syncDirectory (dir) {
	if (process.platform === "win32") {
		return;
	}
	const fd = fs.openSync(dir, "r");
	try {
		fs.fsyncSync(fd);
	}
	finally {
		fs.closeSync(fd);
	}
}

function stamp (path) {
	const stat = fs.statSync(path, { bigint: true, throwIfNoEntry: false });
	return stat && [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
}

function load (configPath, secretsPath, { localize = false } = {}) {
	const journal = join(dirname(configPath), journalName);
	const changed = () => new Error("Configuration files are being updated. Retry after the save finishes.");
	if (fs.existsSync(journal)) {
		throw changed();
	}
	const before = [stamp(configPath), stamp(secretsPath)];
	const { config, text } = readConfig(configPath);
	if (localize) {
		setLanguage(config.language);
	}
	const secrets = readSecrets(secretsPath);
	if (fs.existsSync(journal) || before[0] !== stamp(configPath) || before[1] !== stamp(secretsPath)) {
		throw changed();
	}
	const migratedNotes = migrateNotesAlerts(config) ? serialize(config) : null;
	return { config, text, migratedNotes, ...prepare(config, secretsPath, secrets) };
}

function lockDirectory (dir) {
	if (supportsFileLock) {
		return acquireFileLock(join(dir, ".hoyoutils-secrets.lock"));
	}
	const path = join(dir, ".hoyoutils-secrets.lockdir");
	fs.mkdirSync(path, { mode: 0o700 });
	return { release: () => fs.rmdirSync(path) };
}

function migrate (configPath, secretsPath, { reload, validate }) {
	const dir = dirname(configPath);
	let lock;
	try {
		lock = lockDirectory(dir);
	}
	catch {
		throw new Error(t `Could not lock the configuration for secrets migration (${configPath}). Check directory permissions and concurrent startup.`);
	}

	try {
		const state = load(configPath, secretsPath);
		if (reload && state.needsMigration) {
			throw new Error("Separate inline credentials before reloading.");
		}
		const resolved = resolveCredentials({ ...state, config: structuredClone(state.config) });
		validate?.(resolved);
		if (!state.needsMigration && state.migratedNotes === null) {
			return resolved;
		}
		try {
			const stat = fs.lstatSync(configPath);
			if (!stat.isFile() || stat.nlink !== 1 || fs.readFileSync(configPath, "utf8") !== state.text) {
				throw new Error();
			}
			if (state.needsMigration) {
				publishFile(secretsPath, serialize(state.secrets), true, lock);
				// Publish the secrets before removing the inline copy.
				syncDirectory(dir);
			}
			publishFile(configPath, state.needsMigration ? serialize(state.config) : state.migratedNotes, false, lock);
			syncDirectory(dir);
		}
		catch {
			if (state.needsMigration) {
				throw new Error(t `Could not finish secrets migration for (${configPath}). Check both files and directory permissions.`);
			}
			throw new Error(t("Could not save the Notes configuration migration. Check the configuration directory permissions."));
		}
		return resolved;
	}
	finally {
		lock.release();
	}
}

function paths (path) {
	const configPath = resolve(path);
	const secretsPath = join(dirname(configPath), secretsName);
	const configName = basename(configPath);
	const caseInsensitiveNames = process.platform === "win32" || process.platform === "darwin";
	if ((caseInsensitiveNames ? configName.toLowerCase() : configName) === secretsName) {
		throw new Error(t `The configuration file must be separate from the secrets file (${secretsPath}).`);
	}
	return { configPath, secretsPath };
}

function resolveCredentials ({ config, secrets }) {
	if (Object.keys(secrets.cookies).length > 0) {
		config.cookies = { ...secrets.cookies };
	}
	for (const platform of config.platforms ?? []) {
		const credentials = typeof platform.id === "number" ? secrets.platforms[platform.id] : undefined;
		if (credentials) {
			const { webhook, ...fields } = credentials;
			Object.assign(platform, fields);
			if (webhook) {
				platform.webhook = { ...platform.webhook, ...webhook };
			}
		}
	}
	return config;
}

function loadConfig (path, { reload = false, validate } = {}) {
	const { configPath, secretsPath } = paths(path);
	const state = load(configPath, secretsPath, { localize: !reload });
	if (reload && state.needsMigration) {
		throw new Error("Separate inline credentials before reloading.");
	}
	if (state.needsMigration || state.migratedNotes !== null) {
		return migrate(configPath, secretsPath, { reload, validate });
	}
	const config = resolveCredentials(state);
	validate?.(config);
	return config;
}

module.exports = Object.assign(loadConfig, { paths, prepare, resolveCredentials, readSecrets, serialize, journalName, publishFile, syncDirectory, lockDirectory });
