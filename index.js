const { t } = require("./localization/index.js");

const Command = require("./classes/command.js");
const Config = require("./classes/config.js");
const Got = require("./classes/got.js");

const Cache = require("./singleton/cache.js");
const Logger = require("./singleton/logger.js");
const Utils = require("./singleton/utils.js");
const TestNotification = require("./singleton/test-notification.js");

const HoyoLab = require("./hoyolab-modules/template.js");
const Platform = require("./platforms/template.js");

const Date = require("./object/date.js");
const AppError = require("./object/error.js");
const RegionalTaskManager = require("./object/regional-task-manager.js");
const acquireCacheWriterLock = require("./object/cache-writer-lock.js");

const config = require("./config.js");

(async () => {
	const start = process.hrtime.bigint();

	const platformsConfig = config.platforms;
	if (!platformsConfig || platformsConfig.length === 0) {
		console.warn(t("No platforms configured! Exiting."));
		process.exit(0);
	}

	try {
		acquireCacheWriterLock();
	}
	catch (e) {
		console.error(t `Cache writer lock unavailable (./data/cache-writer.lock): ${e.message}`);
		process.exitCode = 1;
		return;
	}

	globalThis.app = {
		Date,
		Error: AppError,
		RegionalTaskManager,

		Config,
		Command,

		Got: await Got.initialize(),
		Cache: new Cache(),
		Logger: new Logger(config.loglevel),
		Utils: new Utils(),
		TestNotification
	};

	app.Logger.info("Client", t("Loading configuration data"));
	Config.load(config);
	app.Logger.info("Client", t `Loaded ${Config.data.size} configuration entries`);

	const { loadCommands } = require("./commands/index.js");
	const commands = await loadCommands();
	await Command.importData(commands.definitions);

	const accountsConfig = config.accounts;
	if (!accountsConfig || accountsConfig.length === 0) {
		app.Logger.warn("Client", t("No accounts configured! Exiting."));
		process.exit(0);
	}

	Object.assign(app, { Platform, HoyoLab });

	const { applyRuntime, prepareRuntime } = require("./object/runtime-config.js");
	let runtime = await applyRuntime(config);

	const watchConfig = require("./object/config-watch.js");
	try {
		watchConfig(process.env.CONFIG_PATH || "./config.json5", config, async candidate => {
			runtime = await applyRuntime(candidate, runtime);
			app.Logger.info("Configuration", "Configuration reloaded.");
		}, message => app.Logger.error("Configuration", message), candidate => prepareRuntime(candidate, runtime, { http: true }));
	}
	catch {
		app.Logger.error("Configuration", "Could not watch the configuration directory.");
	}

	// Send test notifications to confirm platform functionality
	if (config.testNotification?.enabled !== false) {
		await TestNotification.sendTestNotifications(new Set(Platform.list));
	}

	const end = process.hrtime.bigint();
	app.Logger.info("Client", t `Initialize completed (${Number(end - start) / 1e6}ms)`);

	process.on("unhandledRejection", (reason) => {
		if (!(reason instanceof AppError)) {
			return;
		}

		app.Logger.log("Client", {
			message: t("Unhandled promise rejection"),
			args: { reason }
		});
	});
})().catch(() => {
	console.error("HoYoUtils could not initialize. Check the configuration, credentials and connectivity.");
	process.exit(1);
});
