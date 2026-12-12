const { t } = require("../../localization/index.js");
const { ButtonStyle, ComponentType } = require("discord.js");
const { appendRedemptionLink } = require("../../hoyolab-modules/redemption-notification.js");
const games = ["genshin", "starrail", "nap", "tot", "petit"];

const confirmationPrompt = code => t `Code ${code} is already recorded as redeemed for this character. Try redeeming it again?`;

const redeemForCommand = async (game, uid, code, confirm) => {
	if (["pp", "petitplanet", "hyg"].includes(game)) {
		game = "petit";
	}
	code = code.trim().toUpperCase();
	let res = await app.HoyoLab.redeemCode(game, uid, code);
	if (res.alreadyRedeemed) {
		if (!confirm) {
			return { success: false, reply: confirmationPrompt(code) };
		}
		if (!await confirm(code)) {
			return { success: false, reply: t("Redemption cancelled.") };
		}
		res = await app.HoyoLab.redeemCode(game, uid, code, { force: true });
	}

	if (res.success) {
		return { success: true, reply: t `Successfully redeemed code: ${code}` };
	}
	const { reason, retcode, code: attemptedCode } = res.data;
	return {
		success: false,
		reply: appendRedemptionLink(t `Failed to redeem code: ${reason}`, game, attemptedCode, retcode)
	};
};

module.exports = {
	name: "redeem",
	description: t("Redeem provided codes for the specified game."),
	params: [
		{
			name: "game",
			description: t("The game you want to redeem codes for."),
			type: "string",
			choices: [
				{ name: "Genshin Impact", value: "genshin" },
				{ name: "Honkai: Star Rail", value: "starrail" },
				{ name: "Zenless Zone Zero", value: "nap" },
				{ name: "Tears of Themis", value: "tot" },
				{ name: "Petit Planet", value: "petit" }
			],
			required: true
		},
		{
			name: "account",
			description: t("Select the account you want to check notes for."),
			type: "string",
			required: true,
			accounts: true,
			redemption: true,
			accountWhitelist: games
		},
		{
			name: "code",
			description: t("The code you want to redeem. (Only one code per command)"),
			type: "string",
			required: true
		}
	],
	run: (async function redeem (context, game, uid, code) {
		const { interaction } = context;
		const supportedGames = app.HoyoLab.supportedGames({ whitelist: games });

		if (supportedGames.length === 0) {
			if (interaction) {
				return await interaction.reply({
					content: t("There are no accounts available for redeeming codes."),
					ephemeral: true
				});
			}

			return {
				success: false,
				reply: t("There are no accounts available for redeeming codes.")
			};
		}

		if (!game) {
			if (interaction) {
				return await interaction.reply({
					content: t("Please specify a game."),
					ephemeral: true
				});
			}

			return {
				success: false,
				reply: t `No game provided. Supported games are: ${supportedGames.join(", ")}`
			};
		}
		if (!code?.trim()) {
			if (interaction) {
				return await interaction.reply({
					content: t("Please specify a code."),
					ephemeral: true
				});
			}

			return {
				success: false,
				reply: t("No code provided.")
			};
		}

		if (game === "zenless" || game === "zzz") {
			game = "nap";
		}

		if (interaction) {
			await interaction.deferReply({ ephemeral: true });
		}

		let prompt;
		const confirm = async code => {
			const payload = {
				content: confirmationPrompt(code),
				components: [{
					type: ComponentType.ActionRow,
					components: [
						{ type: ComponentType.Button, custom_id: "redeem-again", style: ButtonStyle.Primary, label: t("Try again") },
						{ type: ComponentType.Button, custom_id: "redeem-cancel", style: ButtonStyle.Secondary, label: t("Cancel") }
					]
				}]
			};
			prompt = interaction ? await interaction.editReply(payload) : await context.channel.send(payload);
			const button = await prompt.awaitMessageComponent({
				componentType: ComponentType.Button,
				filter: button => button.user.id === (interaction?.user ?? context.user).id,
				time: 60_000
			}).catch(() => null);
			if (button) {
				await button.deferUpdate();
			}
			return button?.customId === "redeem-again";
		};
		const res = await redeemForCommand(game, uid, code, interaction || context.channel?.send ? confirm : undefined);
		if (prompt) {
			const payload = { content: res.reply, components: []};
			return interaction ? interaction.editReply(payload) : prompt.edit(payload);
		}

		if (interaction) {
			return interaction.editReply(res.reply);
		}

		return res;
	})
};

module.exports.redeemForCommand = redeemForCommand;
module.exports.confirmationPrompt = confirmationPrompt;
