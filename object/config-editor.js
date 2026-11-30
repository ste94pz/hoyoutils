const fs = require("node:fs");
const { createHash } = require("node:crypto");
const { dirname, join } = require("node:path");
const JSON5 = require("json5");
const { migrateNotesAlerts } = require("../hoyolab-modules/notes-alert-settings.js");
const { paths, journalName, readSecrets, prepare, publishFile, syncDirectory, lockDirectory, resolveCredentials, serialize } = require("./config-secrets.js");

const windowsFiles = process.platform === "win32" ? require("./windows-config-file.js") : null;
const fileLimit = 512 * 1024;
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function readText (path) {
	let fd;
	try {
		fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
		const stat = fs.fstatSync(fd);
		if (!stat.isFile() || stat.nlink !== 1 || stat.size > fileLimit || !fs.lstatSync(path).isFile()) {
			throw new Error("Expected a regular configuration file of at most 512 KiB.");
		}
		return fs.readFileSync(fd, "utf8");
	}
	catch (e) {
		if (e.code === "ENOENT" && fd === undefined) {
			return null;
		}
		throw e;
	}
	finally {
		if (fd !== undefined) {
			fs.closeSync(fd);
		}
	}
}

function parseObject (text, name) {
	try {
		if (typeof text !== "string" || Buffer.byteLength(text) > fileLimit) {
			throw new Error();
		}
		const value = JSON5.parse(text);
		if (value === null || typeof value !== "object" || Array.isArray(value)) {
			throw new Error();
		}
		return value;
	}
	catch {
		throw new Error(`Enter a valid JSON5 object for ${name} (up to 512 KiB).`);
	}
}

function conflict () {
	const error = new Error("The files changed after you opened them. Copy your edits before reloading.");
	error.status = 409;
	return error;
}

function configFiles (path) {
	const { configPath, secretsPath } = paths(path);
	const directory = dirname(configPath);
	const journalPath = join(directory, journalName);
	const read = () => {
		const config = readText(configPath);
		const secrets = readSecrets(secretsPath, true) ?? null;
		if (Buffer.byteLength(secrets ?? "") > fileLimit) {
			throw new Error("The secrets file exceeds 512 KiB.");
		}
		return { config, secrets };
	};
	const write = (kind, values, previous, lock) => {
		const target = kind === "secrets" ? secretsPath : configPath;
		if (values[kind] === null) {
			fs.rmSync(target, { force: true });
		}
		else {
			publishFile(target, values[kind], previous[kind] === null, lock);
		}
	};
	const clearJournal = () => {
		syncDirectory(directory);
		fs.unlinkSync(journalPath);
		syncDirectory(directory);
	};

	const targets = [configPath, secretsPath];
	const pendingWindowsBackup = target => windowsFiles && fs.existsSync(windowsFiles.backupPath(target));
	const recover = lock => {
		for (const target of targets.filter(pendingWindowsBackup)) {
			windowsFiles.recover(target, lock.fd);
		}
		const marker = readSecrets(journalPath, true);
		if (marker === undefined) {
			return;
		}
		const { before, after } = JSON.parse(marker);
		const current = read();
		for (const kind of ["secrets", "config"]) {
			if (current[kind] !== before[kind] && hash(current[kind]) !== after[kind]) {
				throw new Error("Configuration files changed during an interrupted save. Review both files before recovering.");
			}
		}
		// A complete publication can be kept. Roll back any partial publication.
		if (hash(current.config) !== after.config || hash(current.secrets) !== after.secrets) {
			for (const kind of ["config", "secrets"]) {
				if (current[kind] !== before[kind]) {
					write(kind, before, current, lock);
				}
			}
		}
		clearJournal();
	};

	return {
		recover () {
			if (!fs.existsSync(journalPath) && !targets.some(pendingWindowsBackup)) {
				return;
			}
			const lock = lockDirectory(directory);
			try {
				recover(lock);
			}
			finally {
				lock.release();
			}
		},

		load (validate) {
			const lock = lockDirectory(directory);
			try {
				recover(lock);
				const values = read();
				let migrated;
				let invalid = false;
				if (values.config !== null && validate) {
					try {
						const settings = parseObject(values.config, "configuration");
						const changed = migrateNotesAlerts(settings);
						const supplied = values.secrets === null ? undefined : parseObject(values.secrets, "secrets");
						const config = structuredClone(settings);
						const prepared = prepare(config, secretsPath, supplied);
						validate(resolveCredentials({ config, secrets: prepared.secrets }));
						if (changed) {
							migrated = serialize(settings);
						}
					}
					catch {
						// Invalid files remain available in the text editor for repair.
						invalid = true;
					}
				}
				if (migrated !== undefined) {
					if (hash(values) !== hash(read())) {
						throw conflict();
					}
					publishFile(configPath, migrated, false, lock);
					syncDirectory(directory);
					values.config = migrated;
				}
				return { ...values, revision: hash(values), ...(invalid && { invalid: true }) };
			}
			finally {
				lock.release();
			}
		},

		save ({ revision, config, secrets }, validate) {
			const lock = lockDirectory(directory);
			try {
				recover(lock);
				const before = read();
				if (revision !== hash(before)) {
					throw conflict();
				}
				const settings = parseObject(config, "configuration");
				const original = hash(settings);
				const supplied = secrets === null ? undefined : parseObject(secrets, "secrets");
				// A draft with inline credentials can only replace a config that had no separated secrets.
				if (before.secrets !== null && supplied === undefined) {
					throw new Error("Enter a secrets object. Use {} when no credentials are needed.");
				}
				const migratedNotes = migrateNotesAlerts(settings);
				const prepared = prepare(settings, secretsPath, supplied);
				validate(resolveCredentials({ config: structuredClone(settings), secrets: prepared.secrets }));
				const next = supplied === undefined
					? {
						config: hash(settings) === original ? config : serialize(settings),
						secrets: prepared.needsMigration ? serialize(prepared.secrets) : null
					}
					: { config: migratedNotes ? serialize(settings) : config, secrets };
				const kinds = ["secrets", "config"].filter(kind => before[kind] !== next[kind]);
				if (revision !== hash(read())) {
					throw conflict();
				}
				if (kinds.length === 2) {
					publishFile(journalPath, JSON.stringify({
						before,
						after: { config: hash(next.config), secrets: hash(next.secrets) }
					}), true, lock);
					syncDirectory(directory);
				}
				try {
					for (const kind of kinds) {
						write(kind, next, before, lock);
					}
				}
				catch (e) {
					recover(lock);
					throw e;
				}
				if (kinds.length === 2) {
					clearJournal();
				}
				else if (kinds.length === 1) {
					syncDirectory(directory);
				}
				return { ...next, revision: hash(next) };
			}
			finally {
				lock.release();
			}
		}
	};
}

module.exports = { configFiles, fileLimit };
