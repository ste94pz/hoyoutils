const { t } = require("../localization/index.js");

const { CronJob } = require("cron");
const { RandomizedScheduler, validate } = require("./randomized-scheduler.js");
const internet = require("../object/internet-connection.js");

const CheckIn = require("./check-in/index.js");
const CodeRedeem = require("./code-redeem/index.js");
const DailiesReminder = require("./dailies-reminder/index.js");
const Hilichurl = require("./hilichurl/index.js");
const HowlScratchCard = require("./howl-scratch-card/index.js");
const Mimo = require("./mimo/index.js");
const MissedCheckIn = require("./missed-check-in/index.js");
const NotesRefresh = require("./notes-refresh/index.js");
const ShopStatus = require("./shop-status/index.js");
const WeekliesReminder = require("./weeklies-reminder/index.js");

const definitions = [
	CheckIn,
	CodeRedeem,
	DailiesReminder,
	Hilichurl,
	HowlScratchCard,
	Mimo,
	MissedCheckIn,
	NotesRefresh,
	ShopStatus,
	WeekliesReminder
];

const FixedScheduleCrons = [
	"dailies-reminder",
	"howl-scratch-card",
	"weeklies-reminder"
];

const scheduleCron = (name, expression, code, timeZone) => {
	const pending = new Set();
	const run = () => {
		const result = code();
		if (result?.then) {
			pending.add(result);
			return Promise.resolve(result).finally(() => pending.delete(result));
		}
		return result;
	};
	let deferred = false;
	const job = new CronJob(expression, () => {
		if (deferred) {
			return;
		}
		const recovery = internet.waitForRecovery();
		if (!recovery) {
			return run();
		}
		deferred = true;
		return recovery.then(() => job.running && run()).catch(() => {
			app.Logger.error("Scheduler", t `${name}: deferred job failed`);
		}).finally(() => {
			deferred = false;
		});
	}, null, false, timeZone);
	job.drain = () => Promise.allSettled(pending);
	job.runNow = run;
	return job;
};

const initCrons = (activeGames, settings) => {
	const { blacklist = [], whitelist = []} = settings;
	if (!Array.isArray(blacklist) || !Array.isArray(whitelist)) {
		throw new Error("Expected cron filters to be arrays");
	}
	if (blacklist.length > 0 && whitelist.length > 0) {
		throw new Error(t `Cannot have both a blacklist and a whitelist for crons`);
	}

	if (settings.randomization !== undefined) {
		throw new Error("Move crons.randomization entries directly to crons.<name> and remove enabled; select mode: cron to use a fixed schedule");
	}
	const selected = definitions.filter(definition => !blacklist.includes(definition.name)
		&& (whitelist.length === 0 || whitelist.includes(definition.name))).map(definition => {
		const name = app.Utils.convertCase(definition.name, "kebab", "camel");
		const value = settings[name];
		if (definition.optional && (value === undefined || value === null)) {
			return null;
		}
		if (FixedScheduleCrons.includes(definition.name)) {
			if (value && typeof value === "object") {
				throw new Error(`crons.${name}: this job uses a built-in fixed schedule and does not support schedule objects`);
			}
			// Legacy overrides for these jobs were ignored; retain that behavior.
			return { definition, name };
		}
		// Existing strings (including empty fallback values) retain their behavior.
		const options = (!definition.optional && !value) || typeof value === "string"
			? { mode: "cron", expression: value || definition.expression }
			: value;
		validate(name, options, settings);
		return { definition, name, options };
	}).filter(Boolean);

	const crons = [];
	const configuredGames = [...new Set(activeGames)];
	for (const { definition, name, options } of selected) {
		if (!options) {
			const taskManager = definition.createTask?.(settings) ?? definition.taskManager;
			const code = definition.runTask ? () => definition.runTask(taskManager) : definition.code;
			const job = scheduleCron(name, definition.expression, code, definition.timeZone);
			crons.push({
				name,
				job,
				taskManager,
				resumeTask: taskManager && job.runNow,
				signature: [definition.name, definition.expression, definition.timeZone, definition.taskSettings?.(settings)]
			});
			continue;
		}

		const games = options.mode !== "cron"
			? definition.gamePlatforms?.(configuredGames) ?? [undefined]
			: [];
		const restocks = (definition.additionalSchedules || [])
			.filter(schedule => settings.mimoRestock !== false && configuredGames.includes(schedule.gameName));
		const cron = {
			name: definition.name,
			description: definition.description,
			code: definition.code,
			signature: [definition.name, definition.timeZone, options, games, restocks]
		};

		const additionalJobs = restocks.map(schedule => new RandomizedScheduler({
			name: schedule.name,
			gameName: schedule.gameName,
			options: schedule.options,
			utcWeekday: schedule.utcWeekday,
			code: () => cron.code({ ...cron, gameName: schedule.gameName, restock: true }),
			cache: app.Cache,
			logger: app.Logger
		}));

		if (options.mode === "cron") {
			const job = scheduleCron(name, options.expression, () => cron.code(cron), definition.timeZone);
			crons.push({ ...cron, job, additionalJobs });
			continue;
		}

		const jobs = games.map(gameName => new RandomizedScheduler({
			name,
			gameName,
			options,
			code: () => cron.code({ ...cron, gameName }),
			cache: app.Cache,
			logger: app.Logger
		}));
		crons.push({ ...cron, jobs, additionalJobs });
	}

	return crons;
};

module.exports = {
	initCrons
};
