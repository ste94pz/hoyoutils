const { t } = require("../localization/index.js");
const { parseDuration } = require("../crons/randomized-scheduler.js");

const fields = {
	stamina: "stamina",
	expedition: "expedition",
	realmCurrency: "realm-currency"
};

const supported = {
	genshin: Object.keys(fields),
	starrail: ["stamina", "expedition"],
	nap: ["stamina"]
};

const MIN_THRESHOLD_TIME = 5 * 60_000;

const staminaMaximum = { genshin: 200, starrail: 300, nap: 240 };

function parseThreshold (value, type) {
	if (Number.isSafeInteger(value) && value >= (type === "expedition" ? 1 : 0)) {
		return { unit: "count", value };
	}
	if (value === (type === "expedition" ? "all" : "full")) {
		return { unit: "maximum", value: 0 };
	}
	if (typeof value === "string" && /^\d+(?:\.\d+)?%$/u.test(value)) {
		const percent = Number(value.slice(0, -1));
		if (percent > 0 && percent <= 100) {
			return percent === 100 ? { unit: "maximum", value: 0 } : { unit: "percent", value: percent };
		}
	}
	const duration = typeof value === "string" ? parseDuration(value) : NaN;
	if (Number.isSafeInteger(duration)) {
		if (duration < MIN_THRESHOLD_TIME) {
			const error = new Error(t("Time thresholds for Realtime Notes must be at least 5m."));
			error.code = "ERR_NOTES_THRESHOLD_TIME";
			throw error;
		}
		return { unit: "time", value: duration / 1000 };
	}
	throw new Error(`Invalid notesAlerts.${type} threshold. Use an integer, a percentage, a duration, or the maximum.`);
}

function legacyNotesAlerts (account, game) {
	const threshold = account.stamina?.threshold ?? 0;
	if (account.stamina?.check === true && !Number.isFinite(threshold)) {
		throw new Error(t("The previous Notes stamina threshold must be a number."));
	}
	const legacy = {
		...(account.stamina?.check === true && { stamina: [Math.max(0, Math.ceil(threshold))]}),
		...(account.expedition?.check === true && { expedition: ["all"]}),
		...(account.realm?.check === true && { realmCurrency: ["full"]})
	};
	return Object.fromEntries((supported[game] ?? []).filter(type => legacy[type]).map(type => [type, legacy[type]]));
}

function migrateNotesAlerts (config) {
	let changed = false;
	for (const key of Object.keys(fields)) {
		if (Object.hasOwn(config.crons ?? {}, key)) {
			delete config.crons[key];
			changed = true;
		}
	}
	for (const group of Array.isArray(config.accounts) ? config.accounts : []) {
		const game = group?.type === "zenless" ? "nap" : group?.type;
		if (!Object.hasOwn(supported, game) || !Array.isArray(group.data)) {
			continue;
		}
		for (const account of group.data) {
			if (!account || !["stamina", "expedition", "realm"].some(key => Object.hasOwn(account, key))) {
				continue;
			}
			if (!Object.hasOwn(account, "notesAlerts")) {
				account.notesAlerts = legacyNotesAlerts(account, game);
			}
			normalizeNotesAlerts(account, game);
			delete account.stamina;
			delete account.expedition;
			delete account.realm;
			changed = true;
		}
	}
	return changed;
}

function normalizeNotesAlerts (account, game, maxStamina = staminaMaximum[game]) {
	const explicit = account.notesAlerts;
	if (explicit !== undefined && (!explicit || typeof explicit !== "object" || Array.isArray(explicit))) {
		throw new Error("notesAlerts must be an object.");
	}
	const allowed = supported[game] ?? [];
	const thresholds = explicit ?? legacyNotesAlerts(account, game);
	const normalized = {};
	for (const [type, setting] of Object.entries(thresholds)) {
		if (!allowed.includes(type)) {
			throw new Error(`notesAlerts.${type} is unavailable for this game.`);
		}
		const values = Array.isArray(setting) ? setting : [setting];
		const rules = values.map(value => parseThreshold(value, type));
		if (type === "stamina" && rules.some(rule => rule.unit === "count" && rule.value > maxStamina)) {
			throw new Error("A notesAlerts.stamina threshold exceeds this game's maximum.");
		}
		if (rules.length > 0) {
			normalized[type] = [...new Map(rules.map(rule => [`${rule.unit}:${rule.value}`, rule])).values()];
		}
	}
	return normalized;
}

function enabledNotesAlerts (alerts, { whitelist = [], blacklist = []} = {}) {
	return Object.fromEntries(Object.entries(alerts).filter(([type]) => (
		!blacklist.includes(fields[type]) && (whitelist.length === 0 || whitelist.includes(fields[type]))
	)));
}

function notesIdentity (game, { region, uid }) {
	return JSON.stringify([game, region, String(uid)]);
}

function assertUniqueNotesCharacters (characters) {
	const keys = new Set();
	for (const { platform, account } of characters) {
		if (!Object.hasOwn(supported, platform.name) || !account) {
			continue;
		}
		const key = notesIdentity(platform.name, account);
		if (keys.has(key)) {
			const error = new Error(t("Configure each Realtime Notes character only once per game and region."));
			error.code = "ERR_DUPLICATE_NOTES_CHARACTER";
			throw error;
		}
		keys.add(key);
	}
}

module.exports = { normalizeNotesAlerts, enabledNotesAlerts, migrateNotesAlerts, staminaMaximum, notesIdentity, assertUniqueNotesCharacters };
