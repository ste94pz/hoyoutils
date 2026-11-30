const assert = require("node:assert/strict");
const { test } = require("node:test");
const HoyoLab = require("../../hoyolab-modules/template.js");
const notesCommand = require("../../commands/notes/index.js");
const { smartNotes } = require("../../hoyolab-modules/smart-notes.js");

const notesKey = ({ platform, region, uid }) => `notes:${JSON.stringify([platform, region, String(uid)])}`;

const deferred = () => {
	let resolve;
	const promise = new Promise(done => {
		resolve = done;
	});
	return { promise, resolve };
};

const createNotesConsumers = (game, replies, deliveryGate) => {
	const [account] = game.accounts;
	const { uid } = account;
	app.HoyoLab = HoyoLab;
	const manualReplies = [];
	const telegramMessages = [];
	const notifications = [];
	const discord = {
		createUserMention: () => "",
		send: async (embed, options) => {
			await deliveryGate?.();
			notifications.push({ embed, options });
		}
	};
	app.Platform = {
		get: id => {
			assert.equal(id, 2);
			return { send: async message => telegramMessages.push(message) };
		},
		getForAccount: () => [discord],
		getEmbedPlatforms: platforms => platforms
	};
	const runManual = () => notesCommand.run({
		platform: { id: 1 },
		interaction: { deferReply: async () => {}, editReply: async reply => manualReplies.push(reply) }
	}, account.platform, uid);
	const runManualTelegram = () => notesCommand.run({ platform: { id: 2 } }, account.platform, uid);
	const holdReply = (reply) => {
		const started = deferred();
		const response = deferred();
		replies.push(() => {
			started.resolve();
			return response.promise;
		});
		return { started: started.promise, release: () => response.resolve(reply) };
	};
	return { account, manualReplies, telegramMessages, notifications, runManual, runManualTelegram, holdReply };
};

const testStaminaNotesRace = (gameName, setup, card, noteWithStamina, assertNotesRequest) => {
	test(`${gameName} Notes: a manual request and a smart verification share the same fresh snapshot`, { timeout: 5000 }, async (t) => {
		const { game, requests, replies, cache, writes } = await setup(t);
		replies.push(card());
		await game.login();
		const delivery = deferred();
		const deliveryStarted = deferred();
		t.after(delivery.resolve);
		const { account, manualReplies, notifications, runManual, holdReply } = createNotesConsumers(game, replies, () => {
			deliveryStarted.resolve();
			return delivery.promise;
		});
		smartNotes.configure([{ account, platform: game }]);
		t.after(() => smartNotes.configure([]));
		const response = holdReply(noteWithStamina(110));

		const manual = runManual();
		await response.started;
		const verification = game.notes(account, { fresh: true });
		response.release();
		await Promise.all([manual, verification]);
		await deliveryStarted.promise;
		assert.equal(manualReplies.length, 1);
		assert.equal(notifications.length, 0);
		delivery.resolve();
		await smartNotes.drain();

		assert.equal(requests.length, 2);
		assertNotesRequest(requests[1]);
		assert.equal(cache.get(notesKey(account)).stamina.currentStamina, 110);
		assert.equal(notifications.length, 1);
		assert.equal(notifications[0].options.notificationType, "stamina");
		assert.match(manualReplies[0].embeds[0].fields[0].value, /^110\//u);
		assert.deepEqual(writes.filter(entry => entry.key === notesKey(account)).map(entry => entry.value.stamina.currentStamina), [110]);
	});
};

module.exports = { createNotesConsumers, notesKey, testStaminaNotesRace };
