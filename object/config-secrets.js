const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const { basename, dirname, join, resolve } = require("node:path");
const JSON5 = require("json5");
const { t, setLanguage } = require("../localization/index.js");
const { migrateNotesAlerts } = require("../hoyolab-modules/notes-alert-settings.js");
const { acquireFileLock, supportsFileLock } = require("./file-lock.js");

const journalName = ".hoyoutils-config-transaction.json";
const secretsName = "secrets.json5";
const { prefix, cookiePrefix, cookieReference, platformReference, platformFields, isReference, readMap } = require("./secret-references.js");
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const isSecret = value => typeof value === "string" && value.trim().length > 0;
const serialize = data => `${JSON5.stringify(data, null, 4)}\n`;
const appendedDeviceId = /; _MHYUUID=[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function isSameCookie (saved, incoming) {
	// A previous migration may have written the secret before replacing the inline cookie.
	return saved === incoming || saved?.replace(appendedDeviceId, "") === incoming;
}

function needsCookieDeviceId (cookie) {
	const fields = new Map(Array.from(cookie.matchAll(/(?:^|;)\s*(ltoken_v2|ltuid_v2|ltmid_v2|_MHYUUID)=([^;]*)/gu),
		([, key, value]) => [key, value.trim()]));
	return !fields.has("_MHYUUID") && ["ltoken_v2", "ltuid_v2", "ltmid_v2"].every(key => fields.get(key));
}

const placeholders = new Set([
	"YOUR_DISCORD_BOT_TOKEN",
	"YOUR_TELEGRAM_BOT_TOKEN",
	"YOUR_TELEGRAM_WEBHOOK_SECRET",
	"YOUR_WEBHOOK_URL",
	"YOUR_GOTIFY_APP_TOKEN"
].flatMap(value => [value, `(${value})`]));
placeholders.add("123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11");
placeholders.add("@secret");
const isCredential = value => isSecret(value) && !placeholders.has(value) && !value.startsWith(prefix);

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
		return config;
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

function platformCredentials (platform) {
	const fields = Object.hasOwn(platformFields, platform.type) ? platformFields[platform.type] : [];
	return fields.map(field => field === "webhook.secretToken"
		? { field, source: platform.webhook, key: "secretToken" }
		: { field, source: platform, key: field });
}

function prepare (config, path, existing, { generateDeviceIds = false } = {}) {
	const invalid = () => new Error(t `Invalid secrets or credential references (${path}). Check the installation guide.`);
	const { secrets, legacy } = readMap(existing, invalid);
	const platforms = config.platforms ?? [];
	const accounts = config.accounts ?? [];
	if (!Array.isArray(platforms) || !Array.isArray(accounts)
		|| Object.entries(secrets).some(([key, value]) => !isReference(key) || !isCredential(value))) {
		throw invalid();
	}

	let needsMigration = false;
	let secretsChanged = legacy;
	const cookieRefs = new Set(Object.keys(secrets).filter(key => key.startsWith(cookiePrefix)));
	const readInline = (source, key) => {
		const value = source[key];
		if (value === null || value === undefined) {
			return value;
		}
		if (typeof value !== "string" || (value.startsWith(prefix) && !isReference(value))) {
			throw invalid();
		}
		return value;
	};
	const store = (reference, value) => {
		if (secrets[reference] !== value) {
			secrets[reference] = value;
			secretsChanged = true;
		}
	};
	const setReference = (source, key, reference) => {
		if (source[key] !== reference) {
			source[key] = reference;
			needsMigration = true;
		}
	};

	if (Object.hasOwn(config, "cookies")) {
		if (!isObject(config.cookies)) {
			throw invalid();
		}
		for (const name of Object.keys(config.cookies)) {
			const cookie = readInline(config.cookies, name);
			const reference = isReference(cookie) ? cookie : cookieReference(name);
			if (isCredential(cookie) && !isSameCookie(secrets[reference], cookie)) {
				store(reference, cookie);
			}
			if (isReference(cookie) || cookie === "@secret" || isCredential(cookie)) {
				cookieRefs.add(reference);
				setReference(config.cookies, name, reference);
			}
		}
		if (Object.values(config.cookies).some(value => isReference(value) && !Object.hasOwn(secrets, value))) {
			throw invalid();
		}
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
			const cookie = readInline(account, "cookie");
			let reference = isReference(cookie) ? cookie : undefined;
			if (isCredential(cookie)) {
				reference = [...cookieRefs].find(key => key.startsWith(cookiePrefix) && isSameCookie(secrets[key], cookie));
				if (reference === undefined) {
					do {
						reference = cookieReference(`account-${nextCookie++}`);
					} while (Object.hasOwn(secrets, reference));
					store(reference, cookie);
				}
			}
			if (Object.hasOwn(account, "cookieKey")) {
				if (reference === undefined) {
					if (!isSecret(account.cookieKey)) {
						throw invalid();
					}
					const shared = Object.hasOwn(config.cookies ?? {}, account.cookieKey) && config.cookies[account.cookieKey];
					reference = isReference(shared) ? shared : cookieReference(account.cookieKey);
				}
				delete account.cookieKey;
				needsMigration = true;
			}
			if (reference !== undefined) {
				if (!Object.hasOwn(secrets, reference)) {
					throw invalid();
				}
				cookieRefs.add(reference);
				setReference(account, "cookie", reference);
			}
			else if (cookie === "@secret") {
				throw invalid();
			}
		}
	}

	for (const platform of platforms) {
		if (!isObject(platform)) {
			throw invalid();
		}
		const slots = platformCredentials(platform);
		if ((Object.hasOwn(platform, "token") && !slots.some(({ key }) => key === "token"))
			|| (Object.hasOwn(platform.webhook ?? {}, "secretToken") && !slots.some(({ key }) => key === "secretToken"))) {
			throw invalid();
		}
		const id = typeof platform.id === "number" ? platform.id : undefined;
		for (const { field, source, key } of slots) {
			const inline = source && Object.hasOwn(source, key) ? readInline(source, key) : undefined;
			const fallback = id === undefined ? undefined : platformReference(id, field);
			const reference = isReference(inline) ? inline : fallback;
			if (isCredential(inline)) {
				if (reference === undefined || platforms.filter(entry => entry?.id === id).length !== 1) {
					throw invalid();
				}
				store(reference, inline);
			}
			const value = reference === undefined ? undefined : secrets[reference];
			if (value !== undefined || (reference !== undefined && placeholders.has(inline))) {
				if (key === "secretToken") {
					platform.webhook ??= {};
					if (!isObject(platform.webhook)) {
						throw invalid();
					}
				}
				setReference(key === "secretToken" ? platform.webhook : platform, key, reference);
			}
		}
	}
	for (const platform of platforms.filter(entry => entry.active)) {
		if (platformCredentials(platform).some(({ source, key }) => (key !== "secretToken" || platform.mode === "webhook")
			&& !Object.hasOwn(secrets, source?.[key]))) {
			throw invalid();
		}
	}

	for (const reference of cookieRefs) {
		const cookie = secrets[reference];
		if (needsCookieDeviceId(cookie)) {
			secretsChanged = true;
			if (generateDeviceIds) {
				store(reference, `${cookie}; _MHYUUID=${randomUUID()}`);
			}
		}
	}

	return { needsMigration, secretsChanged, secrets };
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

function load (configPath, secretsPath, { localize = false, generateDeviceIds = false } = {}) {
	const journal = join(dirname(configPath), journalName);
	const changed = () => new Error("Configuration files are being updated. Retry after the save finishes.");
	if (fs.existsSync(journal)) {
		throw changed();
	}
	const before = [stamp(configPath), stamp(secretsPath)];
	const config = readConfig(configPath);
	if (localize) {
		setLanguage(config.language);
	}
	const secrets = readSecrets(secretsPath);
	if (fs.existsSync(journal) || before[0] !== stamp(configPath) || before[1] !== stamp(secretsPath)) {
		throw changed();
	}
	const migratedNotes = migrateNotesAlerts(config);
	return { config, configStamp: before[0], secretsStamp: before[1], migratedNotes, ...prepare(config, secretsPath, secrets, { generateDeviceIds }) };
}

function lockDirectory (dir) {
	if (supportsFileLock) {
		return acquireFileLock(join(dir, ".hoyoutils-secrets.lock"));
	}
	const path = join(dir, ".hoyoutils-secrets.lockdir");
	fs.mkdirSync(path, { mode: 0o700 });
	return { release: () => fs.rmdirSync(path) };
}

function migrate (configPath, secretsPath, validate) {
	const dir = dirname(configPath);
	let lock;
	try {
		lock = lockDirectory(dir);
	}
	catch {
		throw new Error(t `Could not lock the configuration for secrets migration (${configPath}). Check directory permissions and concurrent startup.`);
	}

	try {
		const state = load(configPath, secretsPath, { generateDeviceIds: true });
		const resolved = resolveCredentials({ ...state, config: structuredClone(state.config) });
		validate?.(resolved);
		if (!state.needsMigration && !state.secretsChanged && !state.migratedNotes) {
			return resolved;
		}
		try {
			const stat = fs.lstatSync(configPath);
			if (!stat.isFile() || stat.nlink !== 1 || stamp(configPath) !== state.configStamp
				|| stamp(secretsPath) !== state.secretsStamp) {
				throw new Error();
			}
			// Publish the secrets before removing the inline copy so a retry can finish safely.
			if (state.secretsChanged) {
				publishFile(secretsPath, serialize(state.secrets), state.secretsStamp === undefined, lock);
				syncDirectory(dir);
			}
			if (state.needsMigration || state.migratedNotes) {
				if (stamp(configPath) !== state.configStamp) {
					throw new Error();
				}
				publishFile(configPath, serialize(state.config), false, lock);
				syncDirectory(dir);
			}
		}
		catch {
			if (state.needsMigration || state.secretsChanged) {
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
	const cookies = Object.fromEntries(Object.entries(secrets).filter(([key]) => key.startsWith(cookiePrefix))
		.map(([key, value]) => [key.slice(cookiePrefix.length), value]));
	delete config.cookies;
	if (Object.keys(cookies).length > 0) {
		config.cookies = cookies;
	}
	for (const group of config.accounts ?? []) {
		for (const account of group.data ?? []) {
			const reference = account.cookie;
			if (isReference(reference) && reference.startsWith(cookiePrefix)) {
				account.cookieKey = reference.slice(cookiePrefix.length);
				delete account.cookie;
			}
			else if (isReference(reference)) {
				account.cookie = secrets[reference];
			}
			else {
				delete account.cookie;
			}
		}
	}
	for (const platform of config.platforms ?? []) {
		for (const { source, key } of platformCredentials(platform)) {
			if (isObject(source)) {
				const value = secrets[source[key]];
				if (value === undefined) {
					delete source[key];
				}
				else {
					source[key] = value;
				}
			}
		}
	}
	return config;
}

function loadConfig (path, { reload = false, validate } = {}) {
	const { configPath, secretsPath } = paths(path);
	const state = load(configPath, secretsPath, { localize: !reload });
	if (state.needsMigration || state.secretsChanged || state.migratedNotes) {
		return migrate(configPath, secretsPath, validate);
	}
	const config = resolveCredentials(state);
	validate?.(config);
	return config;
}

module.exports = Object.assign(loadConfig, { paths, prepare, resolveCredentials, readSecrets, serialize, journalName, publishFile, syncDirectory, lockDirectory });
