const { isDeepStrictEqual } = require("node:util");
const { enabledNotesAlerts, notesIdentity, assertUniqueNotesCharacters } = require("./notes-alert-settings.js");
const planNotesAlerts = require("./notes-alert-plan.js");
const { destinationsFor, sendNotesAlert } = require("./send-notes-alert.js");
const { staminaTiming, MIN_REFRESH_SECONDS, JITTER_SECONDS } = require("./notes-stamina-timing.js");

const COALESCE = 2 * 60_000;
const RETRY = 60_000;
const MIN_REFRESH = MIN_REFRESH_SECONDS * 1000;
const MAX_RETRY = 60 * 60_000;
const MAX_TIMEOUT = 2_147_483_647;
const STATE_TTL = 30 * 24 * 60 * 60_000;

class SmartNotes {
	#entries = new Map();
	#now;
	#random;
	#setTimer;
	#clearTimer;
	#cache;
	#destinations;
	#send;

	constructor ({
		now = Date.now, random = Math.random, setTimer = setTimeout, clearTimer = clearTimeout,
		cache = () => app.Cache, destinations = destinationsFor, send = sendNotesAlert
	} = {}) {
		this.#now = now;
		this.#random = random;
		this.#setTimer = setTimer;
		this.#clearTimer = clearTimer;
		this.#cache = cache;
		this.#destinations = destinations;
		this.#send = send;
	}

	configure (accounts, settings, { startup = false } = {}) {
		assertUniqueNotesCharacters(accounts);
		const previous = this.#entries;
		this.#entries = new Map();
		for (const { account, platform } of accounts) {
			const rules = enabledNotesAlerts(account.notesAlerts ?? {}, settings);
			if (Object.keys(rules).length === 0) {
				continue;
			}
			const destinations = this.#destinations(account);
			if (destinations.length === 0) {
				continue;
			}
			const key = notesIdentity(platform.name, account);
			const old = previous.get(key);
			if (old?.account === account && isDeepStrictEqual(old.rules, rules)
				&& destinations.length === old.destinations.length
				&& destinations.every((destination, index) => destination === old.destinations[index])) {
				this.#entries.set(key, old);
				continue;
			}
			const entry = {
				key,
				account,
				platform,
				rules,
				destinations,
				storageKey: `smart-notes:${key}`,
				startupPending: old?.startupPending ?? startup,
				delivered: {},
				due: 0,
				failures: 0
			};
			this.#entries.set(key, entry);
			entry.ready = this.#restore(entry, old);
		}
		for (const [key, entry] of previous) {
			if (entry !== this.#entries.get(key)) {
				this.#clearTimer(entry.timer);
			}
		}
	}

	#active (entry) {
		return this.#entries.get(entry.key) === entry;
	}

	async #restore (entry, old) {
		try {
			await old?.pending;
			const saved = await this.#cache()?.get(entry.storageKey);
			if (saved) {
				entry.delivered = saved.delivered ?? {};
				if (!entry.startupPending && isDeepStrictEqual(saved.rules, entry.rules)) {
					entry.due = Number.isFinite(saved.due) ? saved.due : 0;
				}
			}
		}
		catch {
			app.Logger.warn("Notes", "Could not restore smart Notes schedules.");
		}
		this.#arm(entry, Math.max(entry.due, this.#now() + Math.ceil(this.#random() * 30_000)));
	}

	#arm (entry, due) {
		if (!this.#active(entry)) {
			return;
		}
		this.#clearTimer(entry.timer);
		entry.due = due;
		const delay = Math.min(MAX_TIMEOUT, Math.max(0, due - this.#now()));
		entry.timer = this.#setTimer(() => this.#run(entry), delay);
	}

	async #run (entry) {
		if (!this.#active(entry)) {
			return;
		}
		if (entry.due > this.#now()) {
			this.#arm(entry, entry.due);
			return;
		}
		const previousDue = entry.due;
		const previousObservation = entry.pending;
		try {
			await entry.platform.notes(entry.account, { fresh: true });
		}
		catch {
			// A failed transport leaves the due time unchanged.
		}
		finally {
			if (entry.due === previousDue && entry.pending === previousObservation) {
				this.#retry(entry);
			}
		}
	}

	#retry (entry) {
		const delay = Math.min(MAX_RETRY, RETRY * 2 ** Math.min(entry.failures++, 6));
		this.#arm(entry, this.#now() + delay);
	}

	registration (instance, account) {
		const entry = this.#entries.get(notesIdentity(instance.name, account));
		return entry?.account === account && entry.platform === instance ? entry : null;
	}

	observe (entry, data, observedAt, cookie) {
		if (!entry || !this.#active(entry)) {
			return;
		}
		const pending = Promise.resolve(entry.pending ?? entry.ready)
			.then(() => this.#evaluate(entry, data, observedAt, cookie, pending))
			.catch(() => {
				app.Logger.warn("Notes", "Could not process smart Notes alerts.");
				this.#retry(entry);
			});
		entry.pending = pending;
		return pending;
	}

	async drain () {
		await Promise.all([...this.#entries.values()].map(entry => entry.pending));
	}

	async #evaluate (entry, data, observedAt, cookie, observation) {
		if (!this.#active(entry) || entry.account.cookie !== cookie) {
			return;
		}
		const canDeliver = () => this.#active(entry) && entry.account.cookie === cookie && entry.pending === observation;
		const replayReached = entry.startupPending && canDeliver();
		const timing = staminaTiming[entry.platform.name];
		const plans = entry.destinations.map((destination, index) => {
			const key = JSON.stringify([destination.name, destination.id ?? index]);
			const plan = planNotesAlerts(data, entry.rules, entry.delivered[key] ?? {}, timing, replayReached);
			return { key, destination, ...plan };
		});
		if (canDeliver()) {
			entry.startupPending = false;
			const checks = plans.flatMap(({ deadlines }) => deadlines.map(seconds => observedAt + Math.ceil(seconds * 1000)));
			const jitter = Math.floor(this.#random() * JITTER_SECONDS * 1000);
			const rediscovery = observedAt + Math.min(...plans.map(plan => plan.rediscovery)) * 1000 - jitter;
			const first = Math.min(rediscovery, ...checks);
			const grouped = Math.max(first, ...checks.filter(time => time <= first + COALESCE && time <= rediscovery));
			const due = Math.max(this.#now() + MIN_REFRESH, Math.min(rediscovery, grouped + jitter));
			this.#arm(entry, due);
			entry.failures = 0;
		}
		await Promise.all(plans.map(plan => this.#deliver(entry, plan, data.assets, canDeliver)));
		if (!canDeliver()) {
			return;
		}
		try {
			const saved = await this.#cache()?.set({
				key: entry.storageKey, value: { due: entry.due, delivered: entry.delivered, rules: entry.rules }, expiry: STATE_TTL
			});
			if (saved === false) {
				app.Logger.warn("Notes", "Could not persist smart Notes schedules.");
			}
		}
		catch {
			app.Logger.warn("Notes", "Could not persist smart Notes schedules.");
		}
	}

	async #deliver (entry, { key, destination, alerts, fired }, assets, canDeliver) {
		for (const alert of alerts) {
			if (!canDeliver()) {
				break;
			}
			if (await this.#send(entry.account, assets, alert, destination)) {
				fired[alert.type].push(...alert.reachedNow);
			}
		}
		entry.delivered[key] = fired;
	}
}

module.exports = { SmartNotes, smartNotes: new SmartNotes() };
