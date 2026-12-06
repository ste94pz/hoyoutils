const { t } = require("../localization/index.js");
const { assertUniqueNotesCharacters } = require("../hoyolab-modules/notes-alert-settings.js");
const { smartNotes } = require("../hoyolab-modules/smart-notes.js");
const commands = require("./command-lifecycle.js");
const { isDeepStrictEqual } = require("node:util");

const games = new Set(["genshin", "honkai", "starrail", "termis", "zenless", "petit"]);
const channels = new Set(["discord", "telegram", "webhook", "gotify"]);
const logLevels = new Set(["error", "warn", "info", "http", "verbose", "debug", "silly"]);
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const provided = value => value !== undefined && value !== null;

function buildRegistry (config, key, types, registry, current) {
	const previous = current.config;
	const next = [];
	const live = registry.list;
	registry.list = [];
	try {
		for (const definition of config[key] ?? []) {
			if (!definition.active) {
				continue;
			}
			if (!types.has(definition.type)) {
				throw new Error("Unsupported type");
			}
			const saved = (current[key] ?? []).find(entry => isDeepStrictEqual(entry.definition, definition)
				&& !next.includes(entry));
			const cookiesMatch = key !== "accounts" || definition.data?.every(({ cookieKey }) => (
				config.cookies?.[cookieKey] === previous?.cookies?.[cookieKey]
			));
			if (saved && cookiesMatch) {
				next.push(saved);
			}
			else {
				const instance = registry.create(definition.type, structuredClone(definition), { strict: true, staged: true });
				next.push({ definition, instance });
			}
		}
	}
	catch (e) {
		if (e.code === "ERR_NOTES_THRESHOLD_TIME") {
			throw e;
		}
		throw new Error(key === "accounts" ? "Check active account settings and cookie references." : "Check active notification platform settings.");
	}
	finally {
		registry.list = live;
	}
	return next;
}

function validateRuntime (config) {
	const previous = globalThis.app;
	try {
		globalThis.app = {
			Config: require("../classes/config.js"),
			Error: require("./error.js"),
			HoyoLab: require("../hoyolab-modules/template.js"),
			Platform: require("../platforms/template.js"),
			RegionalTaskManager: require("./regional-task-manager.js"),
			Utils: new (require("../singleton/utils.js"))(),
			Logger: { info () {}, warn () {}, error () {} },
			...previous
		};
		prepareRuntime(config);
	}
	finally {
		if (previous === undefined) {
			delete globalThis.app;
		}
		else {
			globalThis.app = previous;
		}
	}
}

function charactersFrom (entries) {
	return entries.flatMap(({ instance: platform }) => platform.accounts?.map(account => ({ account, platform })) ?? []);
}

function configuredCharacters ({ instance: platform }) {
	return (platform.data ?? []).map(({ character: account }) => ({ account, platform }));
}

function prepareRuntime (config, current = {}, { http = false } = {}) {
	for (const key of ["accounts", "platforms"]) {
		if (!Array.isArray(config[key]) || config[key].length === 0) {
			throw new Error(`Keep a definition in ${key}. Set active to false to disable it.`);
		}
	}
	if ((provided(config.crons) && !isObject(config.crons))
		|| (provided(config.retry) && !isObject(config.retry))
		|| (provided(config.language) && typeof config.language !== "string")
		|| (config.loglevel && !logLevels.has(config.loglevel))) {
		throw new Error("Check the general, request and scheduling settings.");
	}

	const { Config, HoyoLab, Platform, Got } = app;
	const entries = Config.entries(config);
	return Config.withData(entries, () => {
		const accounts = buildRegistry(config, "accounts", games, HoyoLab, current);
		assertUniqueNotesCharacters(accounts.flatMap(configuredCharacters));
		const platforms = buildRegistry(config, "platforms", channels, Platform, current);
		const settings = config.crons ?? {};
		const gameNames = accounts.map(({ instance }) => instance.name);
		const { initCrons } = require("../crons/index.js");
		const jobs = initCrons(gameNames, settings);
		for (const { job } of jobs) {
			job?.nextDate();
		}
		let requests;
		if (http) {
			requests = Got.buildData(require("../gots/index.js"));
		}
		return { config, entries, accounts, platforms, jobs, requests };
	});
}

function handles (jobs) {
	return jobs.flatMap(({ job, jobs = [], additionalJobs = []}) => [
		...(job ? [job] : []),
		...jobs,
		...additionalJobs
	]);
}

async function stopSchedules (jobs) {
	const timers = handles(jobs);
	const tasks = jobs.map(cron => cron.taskManager).filter(Boolean);
	for (const timer of timers) {
		timer.stop();
	}
	for (const task of tasks) {
		task.pause();
	}
	await Promise.all([...timers, ...tasks].map(item => item.drain()));
}

async function prepareSchedules (jobs) {
	const randomized = jobs.flatMap(({ jobs = [], additionalJobs = []}) => [...jobs, ...additionalJobs]);
	const results = await Promise.allSettled(randomized.map(job => job.start({ arm: false })));
	if (results.some(({ status }) => status === "rejected")) {
		throw new Error("Could not persist the schedules.");
	}
}

async function startSchedules (jobs, resume = false) {
	for (const cron of jobs) {
		cron.taskManager?.resume();
		cron.job?.start();
		for (const job of [...(cron.jobs ?? []), ...(cron.additionalJobs ?? [])]) {
			job.arm();
		}
	}
	if (resume) {
		await Promise.allSettled(jobs.map(cron => cron.resumeTask?.()));
	}
}

const instances = entries => entries.map(entry => entry.instance);

async function applyRuntime (config, current = { accounts: [], platforms: [], jobs: []}) {
	const next = prepareRuntime(config, current, { http: true });
	const accounts = next.accounts.filter(entry => !current.accounts.includes(entry));
	const added = instances(next.platforms.filter(entry => !current.platforms.includes(entry)));
	const removed = instances(current.platforms.filter(entry => !next.platforms.includes(entry)));
	const sameEntries = (before, after) => before.length === after.length
		&& before.every((entry, index) => entry === after[index]);
	const nonPetit = entries => entries.filter(({ instance }) => instance.name !== "petit");
	const retainedSchedulers = new Set();
	if (sameEntries(current.platforms, next.platforms)
		&& sameEntries(nonPetit(current.accounts), nonPetit(next.accounts))) {
		next.jobs = next.jobs.map(job => {
			const matching = current.jobs.find(previous => isDeepStrictEqual(previous.signature, job.signature));
			if (matching) {
				return matching;
			}
			if (!["check-in", "missed-check-in"].includes(job.name) || !job.jobs) {
				return job;
			}
			const previous = current.jobs.find(entry => entry.name === job.name && entry.jobs
				&& isDeepStrictEqual(entry.signature.slice(0, 3), job.signature.slice(0, 3)));
			if (!previous) {
				return job;
			}
			const previousByKey = new Map(previous.jobs.map(entry => [entry.key, entry]));
			job.jobs = job.jobs.map(scheduler => {
				const retained = previousByKey.get(scheduler.key);
				if (retained) {
					retainedSchedulers.add(retained);
				}
				return retained ?? scheduler;
			});
			return job;
		});
	}
	const withoutRetained = job => job.jobs?.some(item => retainedSchedulers.has(item))
		? { ...job, jobs: job.jobs.filter(item => !retainedSchedulers.has(item)) }
		: job;
	const retiredSchedules = current.jobs.filter(job => !next.jobs.includes(job)).map(withoutRetained);
	const newSchedules = next.jobs.filter(job => !current.jobs.includes(job)).map(withoutRetained);
	const disconnected = [];
	const previousTelegrams = instances(current.platforms).filter(platform => platform.name === "telegram");
	const telegramChanges = [];
	const pausedPollers = [];
	let commandsPaused = false;
	let paused = false;

	try {
		const login = async () => {
			for (const { instance } of accounts) {
				await instance.login();
			}
		};
		await app.Config.withData(next.entries, () => app.Got.withData(next.requests,
			() => app.HoyoLab.withLoginAccounts(instances(next.accounts), instances(accounts), login)));
		assertUniqueNotesCharacters(charactersFrom(next.accounts));
		for (const platform of added) {
			if (platform.name === "telegram") {
				continue;
			}
			await platform.connect({ staged: true });
		}
		const webhooks = added.filter(entry => entry.webhookAddress);
		for (const platform of webhooks.filter(entry => !entry.webhookAddress.port
			|| !removed.some(previous => previous.webhookAddress?.port === entry.webhookAddress.port))) {
			await platform.connect();
		}
		await Promise.all(previousTelegrams.map(platform => platform.pauseWebhook()));
		commands.pause();
		commandsPaused = true;
		for (const platform of previousTelegrams) {
			platform.cancelPendingInput();
		}
		await commands.drain();
		for (const platform of webhooks) {
			const { port } = platform.webhookAddress;
			for (const previous of removed) {
				if (port !== 0 && port === previous.webhookAddress?.port && !disconnected.includes(previous)) {
					await previous.disconnectWebhook();
					disconnected.push(previous);
				}
			}
			await platform.connect();
		}
		paused = true;
		await stopSchedules(retiredSchedules);
		await prepareSchedules(newSchedules);
		for (const platform of added) {
			if (platform.name === "discord") {
				await platform.registerSlashCommands();
			}
		}
		await app.Got.withData(next.requests, async () => {
			try {
				for (const platform of added.filter(platform => platform.name === "telegram")) {
					const previous = previousTelegrams.find(entry => entry.token === platform.token);
					const change = await platform.stageUpdateMode(previous);
					if (change) {
						if (next.platforms.filter(({ instance }) => instance.name === "telegram"
							&& instance.token === platform.token).length > 1) {
							throw new Error(t("Use one Telegram configuration per bot token when switching modes"));
						}
						if (previous && !previous.webhookAddress) {
							pausedPollers.push(previous);
							await previous.pausePolling();
						}
						telegramChanges.push(change);
					}
				}
				for (const change of telegramChanges) {
					await change.apply();
				}
			}
			catch (e) {
				app.Logger.error("Telegram", e.message);
				throw e;
			}
		});
	}
	catch (e) {
		if (paused) {
			for (const timer of handles(newSchedules)) {
				timer.stop();
			}
			try {
				await prepareSchedules(retiredSchedules);
			}
			catch {
				app.Logger.error("Configuration", "Some previous schedules could not be restored.");
			}
			try {
				await startSchedules(retiredSchedules, true);
			}
			catch {
				app.Logger.error("Configuration", "Some previous schedules could not restart.");
			}
		}
		await Promise.allSettled(added.map(async platform => platform.destroy()));
		const restored = await Promise.allSettled(disconnected.map(platform => platform.connect()));
		if (restored.some(({ status }) => status === "rejected")) {
			app.Logger.error("Configuration", "A previous Telegram webhook listener could not be restored.");
		}
		// Startup has no published HTTP profiles yet. On reload prefer the previous profiles.
		await app.Got.withData(current.requests ?? next.requests, async () => {
			for (const change of telegramChanges.reverse()) {
				try {
					await change.rollback();
				}
				catch {
					app.Logger.error("Telegram", t("The previous Telegram webhook registration could not be restored"));
				}
			}
		});
		for (const platform of previousTelegrams) {
			platform.resumeWebhook();
		}
		if (commandsPaused) {
			commands.resume();
		}
		for (const platform of pausedPollers) {
			platform.resumePolling();
		}
		if (e.code === "ERR_DUPLICATE_NOTES_CHARACTER") {
			throw e;
		}
		throw new Error("Could not initialize the changed accounts, notification platforms or schedules.");
	}

	app.Config.load(config);
	app.Got.data = next.requests;
	app.HoyoLab.list = instances(next.accounts);
	app.Platform.list = instances(next.platforms);
	smartNotes.configure(charactersFrom(next.accounts), config.crons ?? {}, { startup: !current.config });
	if (current.config && current.config.loglevel !== config.loglevel) {
		app.Logger.setLevel(config.loglevel);
	}

	const closing = Promise.allSettled(removed.map(async platform => platform.destroy()));
	for (const platform of added) {
		if (platform.name === "discord") {
			platform.initListeners();
		}
	}
	await closing;
	for (const { instance } of next.platforms) {
		instance.resumeWebhook?.();
	}
	commands.resume();
	for (const platform of added) {
		platform.activate?.(removed.find(previous => previous.name === "telegram" && previous.token === platform.token));
	}

	await startSchedules(newSchedules, Boolean(current.config));
	app.Logger.info("Cron", t `Initialized ${next.jobs.length} cron jobs`);
	return next;
}

module.exports = { applyRuntime, prepareRuntime, validateRuntime };
