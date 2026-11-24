const { t } = require("../localization/index.js");
const { randomUUID } = require("node:crypto");
const { confirmationPrompt, redeemForCommand } = require("../commands/redeem/index.js");
const internet = require("../object/internet-connection.js");

module.exports = class Telegram extends require("./template.js") {
	lastUpdatedId = 0;
	firstRun = true;
	disableNotification = false;
	messageListeners = [];

	handlingCallbackQuery = false;
	#pollPromise = null;
	#pollTimer = null;
	#pollDelay = 5000;
	#pollFailures = 0;
	#destroyed = false;
	#redemptionConfirmation;

	static possibleCommands = [
		"/stamina",
		"/expedition",
		"/notes",
		"/redeem"
	];

	constructor (config) {
		super("telegram", config);

		if (!this.chatId) {
			throw new app.Error({
				message: t("No chat ID provided for Telegram controller")
			});
		}
		else if (!this.token) {
			throw new app.Error({
				message: t("Telegram token has not been configured for the bot")
			});
		}

		this.#pollTimer = setTimeout(() => this.connect(), this.#pollDelay);
	}

	connect () {
		if (this.#destroyed) {
			return Promise.resolve();
		}
		if (this.#pollPromise) {
			return this.#pollPromise;
		}
		clearTimeout(this.#pollTimer);
		this.#pollPromise = this.#poll().finally(() => {
			this.#pollPromise = null;
			if (!this.#destroyed) {
				this.#pollTimer = setTimeout(() => this.connect(), this.#pollDelay);
			}
		});
		return this.#pollPromise;
	}

	async #poll () {
		const recovery = internet.waitForRecovery();
		if (recovery) {
			await recovery;
			if (this.#destroyed) {
				return;
			}
		}
		try {
			await this.#getUpdates();
			this.#pollFailures = 0;
			this.#pollDelay = 5000;
		}
		catch (e) {
			this.#pollFailures++;
			const statusCode = e?.args?.statusCode;
			const retryAfter = e?.args?.body?.parameters?.retry_after;
			this.#pollDelay = Math.min(5000 * (2 ** Math.min(this.#pollFailures, 4)), 60000);
			if (statusCode === 409) {
				this.#pollDelay = Math.max(this.#pollDelay, 30000);
			}
			if (Number.isFinite(retryAfter) && retryAfter > 0) {
				this.#pollDelay = Math.max(this.#pollDelay, retryAfter * 1000);
			}
			app.Logger.warn("Telegram", t `Telegram polling failed (HTTP ${statusCode ?? "N/A"}); retrying in ${this.#pollDelay}ms`);
		}
	}

	destroy () {
		this.#destroyed = true;
		clearTimeout(this.#pollTimer);
		this.#redemptionConfirmation?.resolve(false);
	}

	async #getUpdates () {
		const res = await app.Got("API", {
			url: `https://api.telegram.org/bot${this.token}/getUpdates`,
			method: "POST",
			responseType: "json",
			throwHttpErrors: false,
			json: {
				offset: this.lastUpdatedId + 1,
				allowed_updates: ["message", "callback_query"]
			}
		});

		if (this.#destroyed) {
			return;
		}
		if (res.body?.ok !== true) {
			throw new app.Error({
				message: t("Failed to get telegram updates"),
				args: {
					statusCode: res.statusCode,
					statusMessage: res.statusMessage,
					body: res.body
				}
			});
		}

		if (this.firstRun) {
			this.firstRun = false;
			return;
		}

		const { result } = res.body;

		if (result.length > 0) {
			await this.processMessageUpdates(result);
			this.lastUpdatedId = result[result.length - 1].update_id;
		}
	}

	async send (message, options = {}) {
		if (typeof message !== "string") {
			throw new app.Error({
				message: t("Provided message is not a string"),
				args: {
					message: {
						type: typeof message,
						constructor: message?.constructor?.name ?? "N/A"
					}
				}
			});
		}

		const res = await app.Got("API", {
			url: `https://api.telegram.org/bot${this.token}/sendMessage`,
			method: "POST",
			responseType: "json",
			throwHttpErrors: false,
			json: {
				chat_id: this.chatId,
				text: message,
				parse_mode: "MarkdownV2",
				disable_notification: this.disableNotification,
				...options
			}
		});

		if (res.body.ok !== true) {
			throw new app.Error({
				message: t("Failed to send telegram message"),
				args: {
					statusCode: res.statusCode,
					statusMessage: res.statusMessage,
					body: res.body
				}
			});
		}

		return true;
	}

	async handleCommand (data) {
		const { command, args, channelData, userData } = data;

		if (command === "redeem") {
			// eslint-disable-next-line object-curly-spacing
			const accounts = app.HoyoLab.getActiveAccounts({ blacklist: ["honkai"] })
				.filter(account => account.redemptionRoleAvailable !== false);
			if (accounts.length === 0) {
				await this.send(t("There are no accounts available for redeeming codes."));
				return;
			}

			const keyboard = [];
			for (const account of accounts) {
				const game = account.game.short.toLowerCase();
				const region = app.HoyoLab.getRegion(account.region);

				const text = `(${region}) ${account.game.short} - (${account.uid}) ${account.nickname}`;
				keyboard.push([
					{
						text,
						callback_data: `redeem:${game}:${account.uid}`
					}
				]);
			}

			await this.send(
				t("Please select the account you want to redeem the code for:"),
				{
					reply_markup: {
						inline_keyboard: keyboard
					}
				}
			);
			return;
		}

		const execution = await app.Command.checkAndRun(
			command,
			args,
			channelData,
			userData,
			{
				platform: {
					id: 2,
					name: "Telegram"
				}
			}
		);

		if (!execution) {
			return;
		}

		const { reply } = execution;

		const message = this.prepareMessage(reply);
		if (message) {
			await this.send(message);
		}
	}

	async handleMessage (messageData, options = {}) {
		if (messageData.callback_query) {
			this.handlingCallbackQuery = true;

			try {
				const data = messageData.callback_query.data;
				if (typeof data === "string" && data.startsWith("redeem:")) {
					const parts = data.split(":");

					let game = parts[1];
					const uid = parts[2];

					await this.send(t("Please enter the code you want to redeem:"));

					const { from, message } = messageData.callback_query;
					const code = await this.waitForUserInput(from.id, message?.chat?.id);

					if (code?.trim()) {
						if (game === "zzz") {
							game = "nap";
						}
						else if (game === "hsr") {
							game = "starrail";
						}
						else if (game === "gi") {
							game = "genshin";
						}

						const res = await redeemForCommand(game, uid, code, code => this.#confirmRedemption(from.id, code));
						await this.send(res.reply, { parse_mode: undefined });
					}
					return;
				}
			}
			finally {
				this.handlingCallbackQuery = false;
			}
		}

		const message = this.prepareMessage(messageData, options);
		if (message) {
			return message;
		}
	}

	async #confirmRedemption (userId, code) {
		const prefix = `redeem-confirm:${randomUUID()}:`;
		const decision = new Promise(resolve => {
			this.#redemptionConfirmation = { userId, prefix, resolve };
		});
		const timer = setTimeout(() => this.#redemptionConfirmation?.resolve(false), 60_000);
		try {
			await this.send(confirmationPrompt(code), {
				parse_mode: undefined,
				reply_markup: { inline_keyboard: [[
					{ text: t("Try again"), callback_data: `${prefix}yes` },
					{ text: t("Cancel"), callback_data: `${prefix}no` }
				]]}
			});
			return await decision;
		}
		finally {
			clearTimeout(timer);
			this.#redemptionConfirmation = undefined;
		}
	}

	async #handleRedemptionConfirmation (query) {
		const pending = this.#redemptionConfirmation;
		if (pending && query.from.id === pending.userId && String(query.message?.chat?.id) === String(this.chatId)
			&& (query.data === `${pending.prefix}yes` || query.data === `${pending.prefix}no`)) {
			pending.resolve(query.data.endsWith(":yes"));
		}
		await app.Got("API", {
			url: `https://api.telegram.org/bot${this.token}/answerCallbackQuery`,
			method: "POST",
			json: { callback_query_id: query.id }
		});
	}

	prepareMessage (messageData) {
		const escapedMessage = app.Utils.escapeCharacters(messageData);

		return escapedMessage;
	}

	addMessageListener (listener) {
		this.messageListeners.push(listener);
	}

	removeMessageListener (listener) {
		this.messageListeners = this.messageListeners.filter((l) => l !== listener);
	}

	async waitForUserInput (userId, chatId) {
		return new Promise((resolve) => {
			const listener = async (msgData) => {
				if (msgData.message?.from.id === userId && (chatId === undefined || msgData.message.chat.id === chatId)) {
					const code = msgData.message.text;
					this.removeMessageListener(listener);
					resolve(code);
				}
			};
			this.addMessageListener(listener);
		});
	}

	async processMessageUpdates (result) {
		for (const update of result) {
			if (update.callback_query?.data?.startsWith("redeem-confirm:")) {
				void this.#handleRedemptionConfirmation(update.callback_query).catch(() => {
					app.Logger.error("Telegram", t("Telegram callback handling failed"));
				});
			}
			else if (update.callback_query && !this.handlingCallbackQuery) {
				// Redemption waits for a later update containing the user's code.
				// Keep polling while that conversation is pending and handle its errors.
				void this.handleMessage(update).catch(() => {
					app.Logger.error("Telegram", t("Telegram callback handling failed"));
				});
			}
			else if (update.message) {
				const { message } = update;
				let handled = false;

				if (typeof message.text === "string") {
					const command = message.text.split(" ")[0];
					if (Telegram.possibleCommands.includes(command)) {
						const args = message.text.split(" ").slice(1);
						const channelData = {
							id: message.chat.id,
							name: message.chat.title ?? null
						};
						const userData = {
							id: message.from.id,
							username: message.from.first_name ?? null
						};
						await this.handleCommand({
							command: command.slice(1),
							args,
							channelData,
							userData
						});
						handled = true;
					}
				}

				if (!handled) {
					for (const listener of this.messageListeners) {
						await listener(update);
					}
				}
			}
		}
	}
};
