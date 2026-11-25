const assert = require("node:assert/strict");
const { test } = require("node:test");
const { EventEmitter, once } = require("node:events");
const Telegram = require("../platforms/telegram.js");
const Platform = require("../platforms/template.js");

const secretToken = "synthetic_webhook_secret";
const secretHeader = "x-telegram-bot-api-secret-token";
const config = {
	id: 2,
	token: "123:synthetic-bot-token",
	chatId: "42",
	mode: "webhook",
	webhook: { port: 0, secretToken }
};

const harness = async t => {
	const previousApp = globalThis.app;
	const previousPlatforms = [...Platform.list];
	const requests = [];
	const logs = [];
	globalThis.app = {
		Logger: { error: (...args) => logs.push(args) },
		Got: async (profile, request) => requests.push(request)
	};
	t.after(() => {
		Platform.list.splice(0, Platform.list.length, ...previousPlatforms);
		globalThis.app = previousApp;
	});
	const telegram = new Telegram(config);
	t.after(() => telegram.destroy());
	const startup = telegram.connect();
	assert.equal(telegram.connect(), startup);
	const { address, port } = await startup;
	assert.equal(address, "127.0.0.1");
	const url = `http://${address}:${port}/telegram/webhook`;
	const post = async (update, { headers, path = url } = {}) => {
		const body = typeof update === "string" ? update : JSON.stringify(update);
		const response = await fetch(path, {
			method: "POST",
			headers: { "content-type": "application/json; charset=utf-8", [secretHeader]: secretToken, ...headers },
			body
		});
		return response.status;
	};
	return { telegram, url, post, requests, logs };
};

const message = (update_id, text = "/notes", chatId = 42) => ({
	update_id,
	message: { chat: { id: chatId }, from: { id: 17 }, text }
});
const callback = (update_id, data, chatId = 42) => ({
	update_id,
	callback_query: { id: "synthetic-query", data, message: { chat: { id: chatId } }, from: { id: 17 } }
});

test("webhook authenticates HTTP delivery and dispatches only the configured chat", { timeout: 5000 }, async t => {
	const { telegram, url, post, requests } = await harness(t);
	const handled = [];
	const events = new EventEmitter();
	telegram.handleCommand = async ({ channelData }) => {
		handled.push(channelData.id);
		events.emit("command");
	};
	assert.equal((await fetch(url)).status, 405);
	assert.equal(await post(message(1), { path: `${url}/other` }), 404);
	assert.equal(await post(message(1), { headers: { [secretHeader]: "" } }), 403);
	assert.equal(await post(message(1), { headers: { [secretHeader]: "synthetic_webhook_secreU" } }), 403);
	assert.equal(await post(message(1), { headers: { "content-type": "text/plain" } }), 415);
	assert.equal(await post("{"), 400);
	assert.equal(await post({ update_id: -1 }), 400);
	assert.equal(await post("a".repeat(256 * 1024 + 1)), 413);
	assert.equal(await post(message(1, "/notes", 43)), 204);
	assert.equal(await post(callback(2, "redeem:tot:123", 43)), 204);
	assert.equal(await post({ ...callback(4, "redeem:tot:123"), ...message(4, "/notes", 43) }), 204);
	const received = once(events, "command");
	assert.equal(await post(message(3)), 204);
	await received;
	assert.equal(await post(message(3)), 204);
	assert.deepEqual(handled, [42]);
	assert.deepEqual(requests, []);
	telegram.destroy();
	await assert.rejects(fetch(url));
});

test("webhook bounds its queue and allows a rejected update to be retried", { timeout: 5000 }, async t => {
	const { telegram, post, logs } = await harness(t);
	const events = new EventEmitter();
	const handled = [];
	let unblock;
	const blocked = new Promise(resolve => {
		unblock = resolve;
	});
	telegram.processMessageUpdates = async ([{ update_id }]) => {
		if (update_id === 1) {
			await blocked;
			throw new Error("synthetic payload that must stay out of logs");
		}
		handled.push(update_id);
		events.emit(String(update_id));
	};
	try {
		for (let id = 1; id <= 64; id++) {
			assert.equal(await post(message(id)), 204);
		}
		assert.equal(await post(message(64)), 204);
		assert.equal(await post(message(65)), 503);
		assert.equal(await post(message(66, "/notes", 43)), 204);
	}
	finally {
		unblock();
	}
	const drained = once(events, "64");
	await drained;
	const retried = once(events, "65");
	assert.equal(await post(message(65)), 204);
	await retried;
	assert.deepEqual(handled, Array.from({ length: 64 }, (_, index) => index + 2));
	assert.equal(logs.length, 1);
	assert.doesNotMatch(JSON.stringify(logs), /synthetic payload/);
});

test("webhook handles redemption code and confirmation as separate deliveries", { timeout: 5000 }, async t => {
	const { telegram, post, requests } = await harness(t);
	const events = new EventEmitter();
	const redeemed = [];
	app.HoyoLab = { redeemCode: async (...args) => {
		redeemed.push(args);
		return args[3]?.force ? { success: true } : { success: false, alreadyRedeemed: true };
	} };
	let finishPrompt;
	const prompt = new Promise(resolve => {
		finishPrompt = resolve;
	});
	telegram.send = async (text, options) => {
		events.emit("sent", { text, options });
		if (text === "Please enter the code you want to redeem:") {
			await prompt;
		}
	};

	let sent = once(events, "sent");
	assert.equal(await post(callback(1, "redeem:tot:123")), 204);
	await sent;
	assert.equal(await post(message(2, "WRONG-CODE", 43)), 204);
	assert.equal(await post(message(3, "SYNTHETIC-CODE")), 204);
	sent = once(events, "sent");
	finishPrompt();
	const [{ options }] = await sent;
	const [[retry]] = options.reply_markup.inline_keyboard;
	assert.equal(await post(callback(4, retry.callback_data, 43)), 204);
	sent = once(events, "sent");
	assert.equal(await post(callback(5, retry.callback_data)), 204);
	assert.match((await sent)[0].text, /Successfully redeemed code/);
	assert.deepEqual(redeemed, [
		["tot", "123", "SYNTHETIC-CODE"],
		["tot", "123", "SYNTHETIC-CODE", { force: true }]
	]);
	assert.equal(requests.length, 1);
	assert.match(requests[0].url, /\/answerCallbackQuery$/);
});
