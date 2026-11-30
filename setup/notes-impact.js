const { CronTime } = require("cron");
const { parseDuration, validate } = require("../crons/randomized-scheduler.js");
const shop = require("../crons/shop-status/index.js");
const { enabledNotesAlerts, normalizeNotesAlerts } = require("../hoyolab-modules/notes-alert-settings.js");
const { REDISCOVER } = require("../hoyolab-modules/smart-notes.js");

const DAYS = 7;
const WEEK = DAYS * 24 * 60 * 60_000;
const games = { genshin: "genshin", starrail: "starrail", zenless: "nap" };

function shopRuns (value, now) {
	const options = typeof value === "string" || !value
		? { mode: "cron", expression: value || shop.expression }
		: value;
	validate("shopStatus", options);
	if (options.mode === "interval") {
		return [Math.floor(WEEK / parseDuration(options.max)), Math.ceil(WEEK / parseDuration(options.min))];
	}
	if (options.mode === "daily-window") {
		return [DAYS, DAYS];
	}

	const [seconds, ...fields] = new CronTime(options.expression).toJSON();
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
			rows[type] ??= { characters: 0, thresholds: 0, smart: 0, dailies: 0, weeklies: 0, howl: 0, shop: [0, 0]};
			const row = rows[type];
			row.characters++;
			const alerts = enabledNotesAlerts(normalizeNotesAlerts(account, games[type]), crons);
			if (account.withDestination) {
				const thresholds = Object.values(alerts).reduce((sum, rules) => sum + rules.length, 0);
				row.thresholds += thresholds;
				if (thresholds > 0) {
					row.smart += WEEK / REDISCOVER;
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
				shopSchedule ??= shopRuns(crons.shopStatus, now);
				row.shop[0] += shopSchedule[0];
				row.shop[1] += shopSchedule[1];
			}
		}
	}
	return { games: rows, days: DAYS, rediscoveryHours: REDISCOVER / 3_600_000 };
}

module.exports = calculateNotesImpact;
