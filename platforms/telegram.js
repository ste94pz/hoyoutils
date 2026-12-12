const { t } = require("../localization/index.js");
const { randomUUID } = require("node:crypto");
const { confirmationPrompt, redeemForCommand } = require("../commands/redeem/index.js");
const internet = require("../object/internet-connection.js");
const commands = require("../object/command-lifecycle.js");
const TelegramWebhook = require("./telegram-webhook.js");

const allowedUpdates = ["message", "callback_query"];

module.exports = class Telegram extends require("./template.js") {
	lastUpdatedId = 0;
	firstRun = true;
	messageListeners = [];

	handlingCallbackQuery = false;
	#pollPromise = null;
	#pollTimer = null;
	#pollDelay = 5000;
	#pollFailures = 0;
	#destroyed = false;
	#staged;
	#pollRequest;
	#pollPaused = false;
	#redemptionConfirmation;
	#cancelUserInput;
	#incomingChatId;
	#webhook;
	#webhookUrl;
	#webhookSecret;

	static possibleCommands = [
		"/stamina",
		"/expedition",
		"/notes",
		"/redeem"
	];

	constructor (config, { staged = false } = {}) {
		super("telegram", config);
		this.#staged = staged;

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

		const chatId = typeof this.chatId === "string" || typeof this.chatId === "number" ? String(this.chatId).trim() : "";
		const numericChatId = Number(chatId);
		if (/^-?\d+$/.test(chatId) && Number.isSafeInteger(numericChatId) && numericChatId !== 0) {
			this.#incomingChatId = numericChatId;
		}

		const mode = config.mode ?? "polling";
		const publicUrl = config.webhook?.url;
		if (publicUrl !== undefined && publicUrl !== "") {
			const url = typeof publicUrl === "string" && URL.canParse(publicUrl) ? new URL(publicUrl) : null;
			if (url?.protocol !== "https:" || url.username || url.password || url.hash) {
				throw new Error(t("Telegram webhook URL must be a public HTTPS URL"));
			}
			this.#webhookUrl = url.href;
		}
		this.#webhookSecret = config.webhook?.secretToken;
		if (mode === "webhook") {
			if (this.#incomingChatId === undefined) {
				throw new Error(t("Telegram webhook requires a numeric chat ID"));
			}
			const { host = "127.0.0.1", port = 8787, secretToken } = config.webhook ?? {};
			if (typeof host !== "string" || !host.trim() || !Number.isInteger(port) || port < 0 || port > 65535) {
				throw new Error(t("Invalid Telegram webhook listen address"));
			}
			const listener = new TelegramWebhook(secretToken, {
				authorize: update => this.#staged ? undefined : this.#isAuthorizedUpdate(update),
				dispatch: update => this.processMessageUpdates([update])
			});
			this.#webhook = { listener, host, port };
		}
		else if (mode !== "polling") {
			throw new Error(t("Invalid Telegram update mode"));
		}
		else if (!staged) {
			this.#pollTimer = setTimeout(() => this.connect(), this.#pollDelay);
		}
	}

	get webhookAddress () {
		return this.#webhook;
	}

	async stageUpdateMode (previous) {
		const url = this.#webhookUrl;
		const secret = this.#webhookSecret;
		const oldSecret = previous?.#webhookSecret;
		if (this.#webhook) {
			if (!url) {
				if (previous && !previous.#webhook) {
					throw new Error(t("Set the public Telegram webhook URL before switching from polling"));
				}
				return;
			}
			if (previous?.#webhook && url === previous.#webhookUrl && secret === oldSecret) {
				return;
			}
		}
		else if (!previous?.#webhook && (previous || !url)) {
			return;
		}

		const parameters = (url, secret_token) => ({
			url, secret_token, allowed_updates: allowedUpdates, max_connections: 1
		});
		let before;
		if (previous?.#webhook && previous.#webhookUrl) {
			before = parameters(previous.#webhookUrl, oldSecret);
		}
		else if (!previous || previous.#webhook) {
			const info = await this.#webhookRequest("getWebhookInfo", {});
			if (typeof info?.url !== "string") {
				throw new Error(t("Telegram returned invalid webhook information"));
			}
			if (info.url) {
				before = {
					url: info.url,
					secret_token: oldSecret ?? secret,
					allowed_updates: info.allowed_updates ?? [],
					max_connections: info.max_connections
				};
			}
		}
		const after = this.#webhook ? parameters(url, secret) : undefined;
		if (!before && !after) {
			return;
		}
		if (!after) {
			this.firstRun = false;
		}
		let attempted = false;
		return {
			apply: async () => {
				attempted = true;
				try {
					await this.#writeWebhook(after);
				}
				catch (e) {
					attempted = e.code !== "ERR_TELEGRAM_WEBHOOK_REJECTED";
					throw e;
				}
			},
			rollback: () => attempted && this.#writeWebhook(before)
		};
	}

	async #webhookRequest (method, json) {
		let response;
		try {
			response = await app.Got("API", {
				url: `https://api.telegram.org/bot${this.token}/${method}`,
				method: "POST",
				responseType: "json",
				throwHttpErrors: false,
				json
			});
		}
		catch {
			throw new Error(t `Telegram webhook request failed (${method})`);
		}
		if (response?.body?.ok !== true) {
			const error = new Error(t `Telegram webhook request failed (${method})`);
			if (response?.body?.ok === false && response.statusCode < 500) {
				error.code = "ERR_TELEGRAM_WEBHOOK_REJECTED";
			}
			throw error;
		}
		return response.body.result;
	}

	async #writeWebhook (registration) {
		const method = registration ? "setWebhook" : "deleteWebhook";
		const result = await this.#webhookRequest(method, { ...registration, drop_pending_updates: false });
		if (result !== true) {
			throw new Error(t `Telegram webhook request failed (${method})`);
		}
	}

	async pausePolling () {
		if (this.#webhook) {
			return;
		}
		this.#pollPaused = true;
		clearTimeout(this.#pollTimer);
		const request = this.#pollRequest;
		request?.cancel?.();
		await request?.catch(() => {});
	}

	resumePolling () {
		if (this.#pollPaused) {
			this.#pollPaused = false;
			void this.connect();
		}
	}

	cancelPendingInput () {
		this.#cancelUserInput?.();
		this.#redemptionConfirmation?.resolve(false);
	}

	pauseWebhook () {
		return this.#webhook?.listener.pause();
	}

	resumeWebhook () {
		this.#webhook?.listener.resume();
	}

	disconnectWebhook () {
		return this.#webhook?.listener.disconnect();
	}

	activate (previous) {
		this.#staged = false;
		if (!this.#webhook && previous?.#webhook) {
			this.firstRun = false;
		}
		else if (previous?.token === this.token) {
			this.lastUpdatedId = previous.lastUpdatedId;
			this.firstRun = previous.firstRun;
		}
		if (!this.#webhook) {
			void this.connect();
		}
	}

	connect () {
		if (this.#destroyed || this.#pollPaused) {
			return Promise.resolve();
		}
		if (this.#webhook) {
			const { listener, host, port } = this.#webhook;
			return listener.connect(host, port);
		}
		if (this.#pollPromise) {
			return this.#pollPromise;
		}
		clearTimeout(this.#pollTimer);
		this.#pollPromise = this.#poll().finally(() => {
			this.#pollPromise = null;
			if (!this.#destroyed && !this.#pollPaused) {
				this.#pollTimer = setTimeout(() => this.connect(), this.#pollDelay);
			}
		});
		return this.#pollPromise;
	}

	async #poll () {
		const recovery = internet.waitForRecovery();
		if (recovery) {
			await recovery;
			if (this.#destroyed || this.#pollPaused) {
				return;
			}
		}
		try {
			await this.#getUpdates();
			this.#pollFailures = 0;
			this.#pollDelay = 5000;
		}
		catch (e) {
			if (this.#destroyed || this.#pollPaused) {
				return;
			}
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
		this.#pollRequest?.cancel?.();
		const closed = this.#webhook?.listener.destroy();
		this.cancelPendingInput();
		return closed;
	}

	async #getUpdates () {
		this.#pollRequest = app.Got("API", {
			url: `https://api.telegram.org/bot${this.token}/getUpdates`,
			method: "POST",
			responseType: "json",
			throwHttpErrors: false,
			json: {
				offset: this.lastUpdatedId + 1,
				allowed_updates: allowedUpdates
			}
		});

		let res;
		try {
			res = await this.#pollRequest;
		}
		finally {
			this.#pollRequest = undefined;
		}

		if (this.#destroyed || this.#pollPaused) {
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
			await commands.run(async () => {
				await this.processMessageUpdates(result);
				this.lastUpdatedId = result[result.length - 1].update_id;
			});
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
			const accounts = app.HoyoLab.getActiveAccounts({ whitelist: ["genshin", "starrail", "nap", "tot", "petit"] })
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

					const { from, message } = messageData.callback_query;
					const code = await this.waitForUserInput(from.id, message.chat.id);

					if (!this.#destroyed && code?.trim()) {
						if (game === "zzz") {
							game = "nap";
						}
						else if (game === "hsr") {
							game = "starrail";
						}
						else if (game === "gi") {
							game = "genshin";
						}

						await commands.run(async () => {
							const res = await redeemForCommand(game, uid, code, code => this.#confirmRedemption(from.id, code));
							await this.send(res.reply, { parse_mode: undefined });
						});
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
		if (this.#destroyed || !commands.accepting) {
			return false;
		}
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
		if (pending && query.from.id === pending.userId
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
		let resolveInput;
		const input = new Promise(resolve => {
			resolveInput = resolve;
		});
		const listener = ({ message }) => {
			if (message?.from?.id === userId && message.chat.id === chatId && typeof message.text === "string") {
				this.removeMessageListener(listener);
				resolveInput(message.text);
			}
		};
		this.#cancelUserInput = () => resolveInput();
		this.addMessageListener(listener);
		try {
			await this.send(t("Please enter the code you want to redeem:"));
			return await input;
		}
		finally {
			this.#cancelUserInput = undefined;
			this.removeMessageListener(listener);
		}
	}

	#isAuthorizedUpdate (update) {
		const callback = update?.callback_query;
		const chat = callback ? callback.message?.chat : update?.message?.chat;
		return !this.#destroyed && !this.#staged && !(callback && update.message)
			&& this.#incomingChatId !== undefined && chat?.id === this.#incomingChatId;
	}

	async processMessageUpdates (result) {
		for (const update of result) {
			if (!this.#isAuthorizedUpdate(update)) {
				continue;
			}
			const { callback_query: callback, message } = update;

			if (callback?.from && typeof callback.data === "string" && callback.data.startsWith("redeem-confirm:")) {
				void this.#handleRedemptionConfirmation(callback).catch(() => {
					app.Logger.error("Telegram", t("Telegram callback handling failed"));
				});
			}
			else if (callback?.from && !this.handlingCallbackQuery) {
				// Redemption waits for a later update containing the user's code.
				// Keep polling while that conversation is pending and handle its errors.
				void this.handleMessage(update).catch(() => {
					app.Logger.error("Telegram", t("Telegram callback handling failed"));
				});
			}
			else if (message) {
				let handled = false;

				if (message.from && typeof message.text === "string") {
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
