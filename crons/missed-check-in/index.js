const { t } = require("../../localization/index.js");

module.exports = {
	name: "missed-check-in",
	expression: "0 0 23 * * *",
	timeZone: "Asia/Shanghai",
	description: t("This check if all accounts successfully checked in today before daily reset"),
	gamePlatforms: games => games,
	code: (async function missedCheckIn ({ gameName } = {}) {
		const accounts = app.HoyoLab.getActiveAccounts(gameName ? { whitelist: gameName } : undefined);
		if (accounts.length === 0) {
			app.Logger.warn("Cron:MissedCheckIn", t("No active accounts found for HoyoLab"));
			return;
		}

		const activeGameAccounts = gameName ? [gameName] : app.HoyoLab.getActivePlatform();
		for (const name of activeGameAccounts) {
			const platform = app.HoyoLab.get(name);
			await platform.checkIn();
		}
	})
};
