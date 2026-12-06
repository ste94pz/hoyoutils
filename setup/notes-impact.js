const { CronTime } = require("cron");
const { parseDuration, validate } = require("../crons/randomized-scheduler.js");
const refresh = require("../crons/notes-refresh/index.js");
const shop = require("../crons/shop-status/index.js");
const { enabledNotesAlerts, normalizeNotesAlerts, staminaMaximum } = require("../hoyolab-modules/notes-alert-settings.js");
const planNotesAlerts = require("../hoyolab-modules/notes-alert-plan.js");
const { staminaTiming, JITTER_SECONDS } = require("../hoyolab-modules/notes-stamina-timing.js");

const DAYS = 7;
const WEEK = DAYS * 24 * 60 * 60_000;
const games = { genshin: "genshin", starrail: "starrail", zenless: "nap" };

function scheduleRuns (name, value, fallback, now) {
	const options = typeof value === "string"
		? { mode: "cron", expression: value || fallback }
		: value;
	const cron = validate(name, options);
	if (options.mode === "interval") {
		return [Math.floor(WEEK / parseDuration(options.max)), Math.ceil(WEEK / parseDuration(options.min))];
	}
	if (options.mode === "daily-window") {
		return [DAYS, DAYS];
	}

	const [seconds, ...fields] = cron.toJSON();
	const perMinute = seconds === "*" ? 60 : seconds.split(",").length;
	const schedule = new CronTime(`0 ${fields.join(" ")}`);
	const start = Math.ceil(now / 60_000) * 60_000;
	const first = new Date(start - 1000);
	let minutes = 0;
	for (let next = schedule.getNextDateFrom(first); next.toMillis() < start + WEEK; next = schedule.getNextDateFrom(next)) {
		minutes++;
	}
	return [minutes * perMinute, minutes * perMinute];
}

function calculateNotesImpact ({ accounts, crons = {} }, now = Date.now()) {
	const { whitelist = [], blacklist = []} = crons;
	if (!Array.isArray(accounts) || !Array.isArray(whitelist) || !Array.isArray(blacklist) || (whitelist.length && blacklist.length)) {
		throw new Error("Check the game accounts and schedule filters to calculate Notes impact.");
	}
	const enabled = name => !blacklist.includes(name) && (whitelist.length === 0 || whitelist.includes(name));
	const refreshSchedule = enabled(refresh.name) && crons.notesRefresh !== undefined && crons.notesRefresh !== null
		? scheduleRuns("notesRefresh", crons.notesRefresh, refresh.expression, now)
		: [0, 0];
	let shopSchedule;
	const rows = {};
	for (const { type, data } of accounts) {
		if (!Object.hasOwn(games, type) || !Array.isArray(data)) {
			continue;
		}
		for (const account of data) {
			if (!account.withCookie) {
				continue;
			}
			rows[type] ??= { characters: 0, thresholds: 0, smart: 0, refresh: [0, 0], dailies: 0, weeklies: 0, howl: 0, shop: [0, 0]};
			const row = rows[type];
			row.characters++;
			row.refresh[0] += refreshSchedule[0];
			row.refresh[1] += refreshSchedule[1];
			const alerts = enabledNotesAlerts(normalizeNotesAlerts(account, games[type]), crons);
			if (account.withDestination) {
				const thresholds = Object.values(alerts).reduce((sum, rules) => sum + rules.length, 0);
				row.thresholds += thresholds;
				if (thresholds > 0) {
					const game = games[type];
					const maximum = staminaMaximum[game];
					const full = { stamina: { currentStamina: maximum, maxStamina: maximum, recoveryTime: 0 } };
					const { rediscovery } = planNotesAlerts(full, alerts, {}, staminaTiming[game]);
					row.smart += Math.round(WEEK / ((rediscovery - JITTER_SECONDS / 2) * 1000));
				}
			}
			if (enabled("dailies-reminder") && account.dailiesCheck !== false) {
				row.dailies += DAYS;
			}
			if (enabled("weeklies-reminder") && account.weekliesCheck !== false) {
				row.weeklies++;
			}
			if (type === "zenless" && enabled("howl-scratch-card") && account.dailyLotteryCheck !== false) {
				row.howl += DAYS;
			}
			if (type === "zenless" && enabled(shop.name) && account.shopStatus !== false) {
				shopSchedule ??= scheduleRuns("shopStatus", crons.shopStatus || shop.expression, shop.expression, now);
				row.shop[0] += shopSchedule[0];
				row.shop[1] += shopSchedule[1];
			}
		}
	}
	return { games: rows, days: DAYS };
}

module.exports = calculateNotesImpact;
