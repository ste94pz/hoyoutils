const { progress, countdown } = require("../../hoyolab-modules/notes-display.js");
const { t } = require("../../localization/index.js");

const remind = async (account) => {
	if (account.dailiesCheck === false) {
		return;
	}

	const platform = app.HoyoLab.get(account.platform);
	const notes = await platform.notes(account);
	if (notes.success === false) {
		return false;
	}

	const { data } = notes;
	const { stamina, dailies } = data;
	if (!Number.isFinite(Number(dailies.task ?? NaN)) || !Number.isFinite(Number(dailies.maxTask ?? NaN)) || dailies.task === dailies.maxTask) {
		return;
	}
	const energy = progress(stamina.currentStamina, stamina.maxStamina, Math.floor);
	const delta = countdown(stamina.recoveryTime);

	const platforms = app.Platform.getForAccount(account);
	const embed = {
		color: data.assets.color,
		title: t("Dailies Reminder"),
		author: {
			name: data.assets.author,
			icon_url: data.assets.logo
		},
		description: t("Don't forget to complete your dailies!"),
		fields: [
			{ name: "UID", value: account.uid, inline: true },
			{ name: t("Username"), value: account.nickname, inline: true },
			{ name: t("Region"), value: app.HoyoLab.getRegion(account.region), inline: true },
			{ name: t("Completed Dailies"), value: `${data.dailies.task}/${data.dailies.maxTask}`, inline: true },
			{ name: t("Current Stamina"), value: `${energy} (${delta})`, inline: true }
		],
		timestamp: new Date(),
		footer: {
			text: t("Dailies Reminder"),
			icon_url: data.assets.logo
		}
	};

	for (const destination of app.Platform.getEmbedPlatforms(platforms)) {
		const userId = destination.createUserMention(account.discord);
		await destination.send(embed, {
			content: userId,
			author: data.assets.author,
			icon: data.assets.logo,
			notificationType: "dailies"
		});
	}

	const messageText = [
		t `📢 Dailies Reminder, Don't Forget to Do Your Dailies!`,
		t `🎮 **Game**: ${data.assets.game}`,
		t `🆔 **UID**: ${account.uid} ${account.nickname}`,
		t `🌍 **Region**: ${app.HoyoLab.getRegion(account.region)}`,
		t `📅 **Completed Dailies**: ${data.dailies.task}/${data.dailies.maxTask}`,
		t `🔋 **Current Stamina**: ${energy} (${delta})`
	].join("\n");

	const escapedMessage = app.Utils.escapeCharacters(messageText);
	for (const telegram of platforms.filter(p => p.name === "telegram")) {
		await telegram.send(escapedMessage);
	}
};

module.exports = {
	name: "dailies-reminder",
	expression: "* * * * *",
	description: t("Reminds you to complete your dailies."),
	taskSettings (settings) {
		return [settings.dailiesReminderHour ?? 21, settings.dailiesReminderMinute ?? 0, settings.dailiesReminderTimeZone || null];
	},
	createTask (settings) {
		const [hour, minute, timeZone] = this.taskSettings(settings);
		if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59) {
			throw new Error("Daily reminder requires an hour from 0 to 23 and a minute from 0 to 59.");
		}
		const manager = new app.RegionalTaskManager();
		manager.registerTask("DailiesReminder", hour, minute, remind, { timeZone });
		return manager;
	},
	runTask (manager) {
		// eslint-disable-next-line object-curly-spacing
		return manager.executeTasks({ whitelist: ["genshin", "starrail", "nap"] });
	}
};
