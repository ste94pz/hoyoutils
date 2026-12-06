const { t } = require("../../localization/index.js");
const { buildCheckInFields, buildCheckInText } = require("../../hoyolab-modules/check-in-notification.js");

function canSendResult (message, destination) {
	if (message?.platform !== "petit" || !destination?.id) {
		return true;
	}
	const account = app.HoyoLab.getAccountById(message.uid, message.platform);
	return account && app.Platform.getForAccount(account).some(({ id }) => id === destination.id);
}

function buildErrorEmbed (errors) {
	return {
		color: 0xFF0000,
		title: t("❌ Check-In Errors"),
		description: errors.map(error => `**${error.game}**: ${error.error}`).join("\n"),
		timestamp: new Date()
	};
}

module.exports = {
	name: "checkin",
	description: t("Manually run check-in for all games or a specific game."),
	params: [
		{
			name: "game",
			description: t("The game you want to check-in for. Leave empty to check-in for all games."),
			type: "string",
			choices: [
				{ name: t("All Games"), value: "all" },
				{ name: "Genshin Impact", value: "genshin" },
				{ name: "Honkai Impact 3rd", value: "honkai" },
				{ name: "Honkai: Star Rail", value: "starrail" },
				{ name: "Zenless Zone Zero", value: "nap" },
				{ name: "Tears of Themis", value: "tot" },
				{ name: "Petit Planet", value: "petit" }
			],
			required: false
		}
	],
	run: (async function checkin (context, game) {
		const { interaction, platform } = context;

		const gameMapping = {
			zenless: "nap",
			zzz: "nap",
			hsr: "starrail",
			hi3: "honkai"
		};

		if (game) {
			game = gameMapping[game.toLowerCase()] || game.toLowerCase();
		}

		const activeGameAccounts = game && game !== "all"
			? [game].filter(g => app.HoyoLab.get(g))
			: app.HoyoLab.getActivePlatform();

		if (activeGameAccounts.length === 0) {
			const message = t("No active game accounts found.");
			return interaction
				? interaction.reply({ content: message, ephemeral: true })
				: { success: false, reply: message };
		}

		if (interaction) {
			await interaction.deferReply({ ephemeral: true });
		}

		const results = [];
		const errors = [];

		for (const name of activeGameAccounts) {
			const gamePlatform = app.HoyoLab.get(name);
			if (!gamePlatform) {
				continue;
			}

			try {
				const execution = await gamePlatform.checkIn();
				if (execution.length === 0) {
					continue;
				}

				for (const result of execution) {
					if (result.failed) {
						errors.push({
							game: `${result.assets.game} (${result.characterUid ?? result.hoyolabUid ?? result.uid})`,
							error: result.result,
							message: result
						});
					}
					else {
						results.push(result);
					}
				}
			}
			catch (e) {
				app.Logger.error("Command:CheckIn", {
					message: t("Check-in failed"),
					game: name,
					error: e.message
				});
				errors.push({ game: name, error: e.message });
			}
		}

		if (results.length === 0 && errors.length === 0) {
			const message = t("All accounts have already checked in today or no accounts found.");
			return interaction
				? interaction.editReply({ content: message })
				: { success: true, reply: message };
		}

		if (platform.id === 1) {
			const embeds = results.map((message, i) => ({
				color: message.assets.color,
				title: message.assets.game,
				author: {
					name: message.assets.author,
					icon_url: message.assets.logo
				},
				thumbnail: {
					url: message.award.icon
				},
				fields: buildCheckInFields(message),
				timestamp: new Date(),
				footer: {
					text: t `Manual Check-In (${i + 1}/${results.length})`,
					icon_url: message.assets.logo
				}
			}));

			const resultEmbeds = embeds.filter((_, index) => canSendResult(results[index], platform));
			const visibleErrors = errors.filter(({ message }) => canSendResult(message, platform));
			if (visibleErrors.length > 0) {
				resultEmbeds.push(buildErrorEmbed(visibleErrors));
			}
			if (interaction) {
				await interaction.editReply(resultEmbeds.length > 0
					? { embeds: resultEmbeds.slice(0, 10) }
					: { content: t("Check-in complete.") });
			}

			const webhook = app.Platform.get(3);
			if (webhook) {
				const webhookEmbeds = embeds.filter((_, index) => canSendResult(results[index], webhook));
				const webhookErrors = errors.filter(({ message }) => canSendResult(message, webhook));
				if (webhookErrors.length > 0) {
					webhookEmbeds.push(buildErrorEmbed(webhookErrors));
				}
				for (const embed of webhookEmbeds) {
					await webhook.send(embed, {
						author: "HoYoUtils",
						icon: embed.author?.icon_url,
						notificationType: "checkIn"
					});
				}
			}
		}
		else if (platform.id === 2) {
			const telegram = app.Platform.get(2);
			if (telegram) {
				for (const message of results.filter(result => canSendResult(result, telegram))) {
					const messageText = buildCheckInText(message, t `🎮 **${message.assets.game}** Manual Check-In`);
					const escapedMessage = app.Utils.escapeCharacters(messageText);
					await telegram.send(escapedMessage);
				}

				const visibleErrors = errors.filter(({ message }) => canSendResult(message, telegram));
				if (visibleErrors.length > 0) {
					const errorText = visibleErrors.map(e => `❌ ${e.game}: ${e.error}`).join("\n");
					await telegram.send(app.Utils.escapeCharacters(errorText));
				}
			}
		}
		else {
			const summary = [];
			if (results.length > 0) {
				summary.push(t `✅ Successfully checked in for ${results.length} account(s):`);
				for (const r of results) {
					summary.push(`  • ${r.assets.game}: ${r.username} - ${r.award.name} x${r.award.count}`);
				}
			}
			if (errors.length > 0) {
				summary.push(t `❌ Failed for ${errors.length} game(s):`);
				for (const e of errors) {
					summary.push(`  • ${e.game}: ${e.error}`);
				}
			}

			return interaction
				? interaction.editReply({ content: summary.join("\n") })
				: { success: true, reply: summary.join("\n") };
		}

		return { success: true };
	})
};
