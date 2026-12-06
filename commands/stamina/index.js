const { progress, countdown } = require("../../hoyolab-modules/notes-display.js");
const { t } = require("../../localization/index.js");

const getStaminaData = async (accounts, game) => {
	const data = [];
	for (const account of accounts) {
		const platform = app.HoyoLab.get(game);
		const notes = await platform.notes(account, { fresh: true });
		if (notes.success === false) {
			continue;
		}

		data.push({
			uid: account.uid,
			region: account.region,
			username: account.nickname,
			...notes.data.stamina
		});
	}
	return data;
};

const formatStaminaMessage = (data, discord = false) => {
	let text = "";
	for (const { uid, region, username, currentStamina, maxStamina, recoveryTime, reserveStamina } of data) {
		const delta = countdown(recoveryTime);
		const fixedRegion = app.HoyoLab.getRegion(region);

		const description = [
			discord ? `\n\`\`\`yaml\n${username} (${uid}) - ${fixedRegion}\`\`\`` : `\n${username} (${uid}) - ${fixedRegion}`,
			t `Current: ${progress(currentStamina, maxStamina, Math.floor)}`,
			t `Recovery Time: ${delta}`
		];

		if (reserveStamina !== null && typeof reserveStamina !== "undefined") {
			description.push(t `Reserve Stamina: ${reserveStamina}`);
		}

		text += `${description.join("\n")}\n\n`;
	}
	return text;
};

module.exports = {
	name: "stamina",
	description: t("Check your specified game stamina"),
	params: [
		{
			name: "game",
			description: t("The game you want to check stamina for."),
			type: "string",
			choices: [
				{ name: "Genshin Impact", value: "genshin" },
				{ name: "Honkai: Star Rail", value: "starrail" },
				{ name: "Zenless Zone Zero", value: "nap" }
			],
			required: true
		}
	],
	run: (async function stamina (context, game) {
		const { interaction } = context;
		const supportedGames = app.HoyoLab.supportedGames({ whitelist: ["genshin", "starrail", "nap"]});

		if (supportedGames.length === 0) {
			const message = t("There are no accounts available for checking stamina.");
			return interaction
				? interaction.reply({ content: message, ephemeral: true })
				: { success: false, reply: message };
		}

		if (!game) {
			const message = t `Please specify a game. Supported games are: ${supportedGames.join(", ")}`;
			return interaction
				? interaction.reply({ content: message, ephemeral: true })
				: { success: false, reply: message.replace(/nap/, "zenless") };
		}

		game = game.toLowerCase() === "zenless" || game.toLowerCase() === "zzz" ? "nap" : game.toLowerCase();

		if (!supportedGames.includes(game)) {
			const message = t `Invalid game specified. Supported games are: ${supportedGames.join(", ")}`;
			return interaction
				? interaction.reply({ content: message, ephemeral: true })
				: { success: false, reply: message.replace(/nap/, "zenless") };
		}

		const accounts = app.HoyoLab.getActiveAccounts({ whitelist: game });
		if (accounts.length === 0) {
			const message = t("You don't have any accounts for that game.");
			return interaction
				? interaction.reply({ content: message, ephemeral: true })
				: { success: false, reply: message.replace(/nap/, "zenless") };
		}

		await interaction?.deferReply({ ephemeral: true });
		const staminaData = await getStaminaData(accounts, game);

		if (staminaData.length === 0) {
			const message = t("No stamina data found for this type of account");
			return interaction
				? interaction.editReply({ content: message })
				: { success: false, reply: message.replace(/nap/, "zenless") };
		}

		if (interaction) {
			const discordData = {
				embeds: [{
					title: t("Stamina"),
					description: formatStaminaMessage(staminaData, true)
				}]
			};
			return await interaction.editReply({ embeds: discordData.embeds });
		}
		else {
			const text = formatStaminaMessage(staminaData);
			return { success: true, reply: text };
		}
	})
};
