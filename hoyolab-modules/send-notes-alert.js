const { t } = require("../localization/index.js");
const { countdown } = require("./notes-display.js");

const titles = {
	stamina: "Stamina Reminder",
	expedition: "Expedition Reminder",
	realmCurrency: "Realm Currency"
};

function destinationsFor (account) {
	const platforms = app.Platform.getForAccount(account);
	return [...app.Platform.getEmbedPlatforms(platforms), ...platforms.filter(platform => platform.name === "telegram")];
}

function describe (type, value, max) {
	if (type === "expedition") {
		return value === max ? t("All expeditions are completed!") : t("{0}/{1} expeditions completed.", value, max);
	}
	if (type === "realmCurrency") {
		return value >= max ? t("Your realm currency is full!") : t("Your realm currency is within the set threshold!");
	}
	return value >= max ? t("Your stamina is full!") : t("Your stamina is within the set threshold!");
}

function telegramLines (account, game, region, { type, value, max, description, recoveryTime }) {
	if (type === "realmCurrency") {
		return [
			t `💰 Realm Currency`,
			t `UID: ${account.uid} ${account.nickname}`,
			description
		];
	}
	const identity = [
		t `🎮 **Game**: ${game}`,
		t `🆔 **UID**: ${account.uid} ${account.nickname}`
	];
	if (type === "expedition") {
		const heading = value === max
			? t `📢 Expedition Reminder, All Expeditions are Completed!`
			: t `📢 Expedition Reminder, ${description}`;
		return [heading, ...identity];
	}
	return [
		t `📢 Stamina Reminder, ${description}`,
		...identity,
		t `🌍 **Region**: ${region}`,
		t `🔋 **Stamina**: ${value}/${max}`,
		t `🕒 **Recovery Time**: ${recoveryTime}`
	];
}

function alertEmbed (account, assets, region, { type, value, max, description, recoveryTime }) {
	const title = t(titles[type]);
	const progress = `${value}/${max}`;
	const fields = [
		{ name: "UID", value: account.uid, inline: true },
		{ name: t("Username"), value: account.nickname, inline: true },
		{ name: t("Region"), value: region, inline: true }
	];
	const embed = {
		color: assets.color,
		title,
		description,
		author: { name: assets.author, icon_url: assets.logo },
		fields,
		timestamp: new Date(),
		footer: { text: title, icon_url: assets.logo }
	};
	if (type === "stamina") {
		fields.push(
			{ name: t("Stamina"), value: progress, inline: true },
			{ name: t("Recovery Time"), value: recoveryTime, inline: true }
		);
	}
	else if (type === "realmCurrency") {
		embed.author.name = t `${region} Server - ${account.nickname}`;
		embed.fields = [{ name: t("Current Realm Currency"), value: progress, inline: true }];
		embed.thumbnail = { url: assets.logo };
	}
	return embed;
}

async function sendNotesAlert (account, assets, alert, destination) {
	const { type, value, max, remaining } = alert;
	const region = app.HoyoLab.getRegion(account.region);
	const display = {
		type,
		value,
		max,
		description: describe(type, value, max),
		recoveryTime: type === "stamina" ? countdown(remaining) : undefined
	};
	try {
		const delivered = destination.name === "telegram"
			? await destination.send(app.Utils.escapeCharacters(telegramLines(account, assets.game, region, display).join("\n")))
			: await destination.send(alertEmbed(account, assets, region, display), {
				content: destination.createUserMention(account.discord),
				author: assets.author,
				icon: assets.logo,
				notificationType: type
			});
		if (delivered !== false) {
			return true;
		}
	}
	catch {
		// Delivery errors may contain credential-bearing request details.
	}
	app.Logger.warn("Notes", t("Some Notes alert deliveries failed."));
	return false;
}

module.exports = { destinationsFor, sendNotesAlert };
