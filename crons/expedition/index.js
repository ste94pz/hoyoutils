const { t } = require("../../localization/index.js");

const unsupportedGames = ["honkai", "nap", "tot"];

module.exports = {
	name: "expedition",
	expression: "0 */30 * * * *",
	description: t("Check for ongoing expeditions every 30 minutes and send a notification if all expeditions are completed."),
	gamePlatforms: games => games.filter(game => !unsupportedGames.includes(game)),
	code: (async function expedition ({ gameName } = {}) {
		const accountList = app.HoyoLab.getActiveAccounts(gameName ? { whitelist: gameName } : { blacklist: unsupportedGames });
		if (accountList.length === 0) {
			app.Logger.warn("Cron:Expedition", t("No active accounts found to run expedition check for."));
			return;
		}

		const activeGameAccounts = gameName ? [gameName] : app.HoyoLab.getActivePlatform();
		for (const name of activeGameAccounts) {
			const platform = app.HoyoLab.get(name);
			const accounts = accountList.filter(account => account.platform === name);

			for (const account of accounts) {
				const expeditionCheck = account.expedition.check;
				if (expeditionCheck === false) {
					continue;
				}

				const notes = await platform.notes(account);
				if (notes.success === false) {
					continue;
				}

				const { data } = notes;
				const expeditions = data.expedition;
				if (expeditions.completed === false) {
					account.expedition.fired = false;
					platform.update(account);
					continue;
				}

				const { fired, persistent } = account.expedition;
				if (fired && !persistent) {
					continue;
				}

				account.expedition.fired = true;
				platform.update(account);

				const platforms = app.Platform.getForAccount(account);
				const embed = {
					color: data.assets.color,
					title: t("Expedition Reminder"),
					author: {
						name: data.assets.author,
						icon_url: data.assets.logo
					},
					description: t("All expeditions are completed!"),
					fields: [
						{ name: "UID", value: account.uid, inline: true },
						{ name: t("Username"), value: account.nickname, inline: true },
						{ name: t("Region"), value: app.HoyoLab.getRegion(account.region), inline: true }
					],
					timestamp: new Date(),
					footer: {
						text: t("Expedition Reminder"),
						icon_url: data.assets.logo
					}
				};

				for (const destination of app.Platform.getEmbedPlatforms(platforms)) {
					const userId = destination.createUserMention(account.discord);
					await destination.send(embed, {
						content: userId,
						author: data.assets.author,
						icon: data.assets.logo,
						notificationType: "expedition"
					});
				}

				const messageText = [
					t `📢 Expedition Reminder, All Expeditions are Completed!`,
					t `🎮 **Game**: ${data.assets.game}`,
					t `🆔 **UID**: ${account.uid} ${account.nickname}`
				].join("\n");

				const escapedMessage = app.Utils.escapeCharacters(messageText);
				for (const telegram of platforms.filter(p => p.name === "telegram")) {
					await telegram.send(escapedMessage);
				}
			}
		}
	})
};
