const { existsSync, watch } = require("node:fs");
const { basename, dirname, join } = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const { validateRuntime } = require("./runtime-config.js");
const loadConfig = require("./config-secrets.js");
const { journalName } = loadConfig;
const macOS = process.platform === "darwin";
const caseInsensitiveNames = macOS || process.platform === "win32";

function normalize (name) {
	// macOS directory events may use a different case or Unicode representation.
	const canonical = macOS ? name.normalize("NFC") : name;
	return caseInsensitiveNames ? canonical.toLowerCase() : canonical;
}

module.exports = function watchConfig (path, initial, apply, report) {
	const { configPath, secretsPath } = loadConfig.paths(path);
	const directory = dirname(configPath);
	const journal = join(directory, journalName);
	const names = new Set([basename(configPath), basename(secretsPath), journalName].map(normalize));
	let current = initial;
	let timer;
	let pending = false;
	let running = false;
	let closed = false;

	async function reload () {
		pending = true;
		if (running || closed) {
			return;
		}
		running = true;
		try {
			while (pending && !closed) {
				pending = false;
				try {
					if (existsSync(journal)) {
						continue;
					}
					const candidate = loadConfig(configPath, { reload: true, validate: validateRuntime });
					if (!isDeepStrictEqual(candidate, current)) {
						await apply(candidate);
						current = candidate;
					}
				}
				catch {
					report("Configuration reload rejected. The service kept its previous configuration.");
				}
			}
		}
		finally {
			running = false;
		}
	}

	const watcher = watch(directory, (_event, name) => {
		if (name === null || names.has(normalize(name))) {
			clearTimeout(timer);
			timer = setTimeout(reload, 175);
		}
	});
	const close = () => {
		closed = true;
		clearTimeout(timer);
		watcher.close();
	};
	watcher.on("error", () => {
		close();
		report("Configuration watcher stopped after a filesystem error.");
	});
	// Cover edits made while accounts and notification clients were connecting.
	void reload();
	return close;
};
