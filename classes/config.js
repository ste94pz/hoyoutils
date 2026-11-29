const { AsyncLocalStorage } = require("node:async_hooks");
const stagedConfig = new AsyncLocalStorage();

const { setLanguage } = require("../localization/index.js");

module.exports = class Config extends require("./template.js") {
	#name;
	#value;

	static data = new Map();

	constructor (data) {
		super();

		this.#name = data.name;

		this.#value = data.value;
	}

	get name () { return this.#name; }
	get value () { return this.#value; }

	static async initialize () {
		Config.data = new Map();
		await Config.loadData();
		return Config;
	}

	static entries (data) {
		return new Map(Object.entries(data).map(([name, value]) => [name, new Config({ name, value })]));
	}

	static withData (entries, run) {
		return stagedConfig.run(entries, run);
	}

	static load (data) {
		setLanguage(data.language);
		Config.data = Config.entries(data);
	}

	static has (name) {
		const target = Config.get(name);

		return target !== undefined;
	}

	static get (name) {
		const target = (stagedConfig.getStore() ?? Config.data).get(name);

		if (!target) {
			return undefined;
		}

		return target.value;
	}
};
