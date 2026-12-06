const { smartNotes } = require("./smart-notes.js");
const { notesIdentity } = require("./notes-alert-settings.js");

const inFlight = new Map();

async function fetchSnapshot (instance, account, fetchNotes) {
	const cookie = account.cookie;
	const key = notesIdentity(instance.name, account);
	const pending = inFlight.get(key);
	if (pending?.account === account && pending.cookie === cookie) {
		return await pending.request;
	}
	const registration = smartNotes.registration(instance, account);
	const perform = async saveSnapshot => {
		if (account.cookie !== cookie) {
			return { success: false };
		}
		let accepted;
		const result = await fetchNotes(async snapshot => {
			if (await saveSnapshot(snapshot)) {
				accepted = snapshot;
			}
		});
		if (account.cookie === cookie && accepted && result?.success) {
			void smartNotes.observe(registration, result.data, accepted.lastUpdate, cookie);
		}
		return result;
	};
	const request = Promise.resolve().then(() => instance.dataCache.fetch(account, perform));
	inFlight.set(key, { account, cookie, request });
	try {
		return await request;
	}
	finally {
		if (inFlight.get(key)?.request === request) {
			inFlight.delete(key);
		}
	}
}

module.exports = async function requestNotes (instance, account, { logo, color }, fetchNotes, { fresh = false } = {}) {
	if (!fresh) {
		const pending = inFlight.get(notesIdentity(instance.name, account));
		if (pending?.account === account && pending.cookie === account.cookie) {
			return await pending.request;
		}
		const cachedData = await instance.dataCache.get(account);
		const threshold = account.notesCacheThreshold ?? account.stamina?.threshold;
		if (Number(cachedData?.stamina?.currentStamina ?? NaN) < threshold) {
			return {
				success: true,
				data: {
					...cachedData,
					assets: { ...instance.config.assets, logo, color }
				}
			};
		}
	}

	return await fetchSnapshot(instance, account, fetchNotes);
};
