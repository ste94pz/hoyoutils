const { t } = require("../../localization/index.js");

const supportedGames = ["genshin", "starrail", "nap"];
let fixedRunInProgress = false;

module.exports = {
	name: "notes-refresh",
	optional: true,
	expression: "0 */30 * * * *",
	description: t("Refresh Realtime Notes."),
	gamePlatforms: games => games.filter(game => supportedGames.includes(game)),
	async code ({ gameName } = {}) {
		if (gameName ? !supportedGames.includes(gameName) : fixedRunInProgress) {
			return;
		}
		if (!gameName) {
			fixedRunInProgress = true;
		}
		try {
			const games = gameName ? [gameName] : supportedGames;
			for (const platform of app.HoyoLab.list.filter(({ name }) => games.includes(name))) {
				for (const account of platform.accounts) {
					try {
						await platform.notes(account, { fresh: true });
					}
					catch {
						app.Logger.warn("Notes", "Could not refresh Realtime Notes.");
					}
				}
			}
		}
		finally {
			if (!gameName) {
				fixedRunInProgress = false;
			}
		}
	}
};
