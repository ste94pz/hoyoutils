const { normalizeCharacter } = require("./character-selection.js");
const { t } = require("../localization/index.js");
const { AsyncLocalStorage } = require("node:async_hooks");

const { requestPassportRefresh } = require("./passport-request.js");
const { canRestoreRedemption, redeemWithRefresh, REDEMPTION_GAME_BIZ, wasRedeemed } = require("./redemption-request.js");

const DataCache = require("./cache.js");
const CustomHoyoError = require("./error-messages.js");

const REFRESHABLE_TOKENS = ["ltoken_v2", "cookie_token_v2"];
const REFRESH_API = "https://sg-public-api.hoyoverse.com/account/ma-passport/token/getBySToken";

const validateHilichurlBindingConsent = (bindCharacter, character, game) => {
	if (bindCharacter !== undefined && typeof bindCharacter !== "boolean") {
		throw new app.Error({ message: t("hilichurl.bindCharacter must be a boolean.") });
	}
	if (bindCharacter === true && (!character || game !== "genshin")) {
		throw new app.Error({ message: t("Hilichurl binding requires an explicit Genshin character selection.") });
	}
};

const parseCookie = (cookie, separator = ";") => {
	const result = {};
	for (const rawPair of cookie.split(separator)) {
		const pair = rawPair.trim();
		const index = pair.indexOf("=");
		if (index > 0) {
			result[pair.slice(0, index)] = pair.slice(index + 1);
		}
	}
	return result;
};

const stringifyCookie = (cookie, separator = ";") => Object.entries(cookie)
	.map(([key, value]) => `${key}=${value}`)
	.join(`${separator} `);

const applyRenewedTokens = (account, cookie, tokens) => {
	account.cookie = stringifyCookie({
		...cookie,
		...tokens,
		account_id_v2: cookie.ltuid_v2,
		account_mid_v2: cookie.ltmid_v2
	});
	if (Object.hasOwn(account, "redeemCodeConfigured")) {
		account.redeemCode = account.redeemCodeConfigured;
	}
};

module.exports = class HoyoLab {
	#id;
	#name;
	#data = [];
	#gameId;
	#config;
	#dataCache;

	accounts = [];

	/** @type {HoyoLab[]} */
	static list = [];
	static #cookieRefreshes = new Map();
	static #renewedTokens = new WeakMap();
	static #loginScope = new AsyncLocalStorage();
	static webAPI = REFRESH_API;

	constructor (name, config, defaults = {}) {
		this.#name = name;
		this.#id = config.id;
		if (!this.#id) {
			throw new app.Error({
				message: t("No ID provided for HoyoLab.")
			});
		}
		else if (typeof this.#id !== "number") {
			throw new app.Error({
				message: t("Invalid ID must be a number.")
			});
		}

		const accounts = config.data;
		if (!Array.isArray(accounts)) {
			throw new app.Error({
				message: t("Invalid data provided for HoyoLab must be an array."),
				args: {
					data: accounts,
					type: typeof accounts
				}
			});
		}

		if (accounts.length === 0) {
			throw new app.Error({
				message: t `No accounts provided for ${name}, please provide at least one account or disable the platform.`
			});
		}

		for (const account of accounts) {
			if (!account.cookie && account.cookieKey !== undefined) {
				const cookies = app.Config.get("cookies") ?? {};
				const shared = Object.hasOwn(cookies, account.cookieKey) ? cookies[account.cookieKey] : undefined;
				if (typeof shared === "string" && shared.length > 0) {
					account.cookie = shared;
				}
				else {
					app.Logger.warn("HoyoLab", t `Cookie key "${account.cookieKey}" for ${name} was not found in the cookies list. Skipping this account.`);
					account.cookie = "";
				}
			}

			if (typeof account.cookie === "object") {
				throw new app.Error({
					message: t("This cookie method is deprecated, please follow the new cookie guide again: https://gist.github.com/torikushiii/59eff33fc8ea89dbc0b2e7652db9d3fd")
				});
			}

			if (!account.cookie) {
				// this will just skip the account if there is no cookie provided
				continue;
			}

			const character = normalizeCharacter(account.character, this.#name);

			if (this.#name === "honkai" || this.#name === "tot") {
				const parsedCookie = this.#parseCookie(account.cookie);
				if (this.#name === "tot" && account.redeemCode !== undefined && typeof account.redeemCode !== "boolean") {
					throw new app.Error({ message: t("Invalid redeemCode provided for HoyoLab expected boolean.") });
				}
				this.#data.push({
					cookie: parsedCookie.cookie,
					ltuid: parsedCookie.ltuid,
					redemptionDeviceUuid: parsedCookie.redemptionDeviceUuid,
					refreshCookie: parsedCookie.refreshCookie,
					...(this.#name === "tot" && {
						redeemCode: account.redeemCode === undefined ? undefined : account.redeemCode && parsedCookie.codeRedeem,
						redeemCodeConfigured: account.redeemCode
					}),
					allowedPlatforms: account.allowedPlatforms ?? null
				});
				break;
			}

			const { redeemCode, shopStatus, dailiesCheck, weekliesCheck, dailyLotteryCheck } = account;
			if (dailiesCheck && typeof dailiesCheck !== "boolean") {
				throw new app.Error({
					message: t("Invalid check provided for HoyoLab expected boolean."),
					args: {
						dailiesCheck,
						type: typeof dailiesCheck
					}
				});
			}
			if (weekliesCheck && typeof weekliesCheck !== "boolean") {
				throw new app.Error({
					message: t("Invalid check provided for HoyoLab expected boolean."),
					args: {
						weekliesCheck,
						type: typeof weekliesCheck
					}
				});
			}
			if (redeemCode && typeof redeemCode !== "boolean") {
				throw new app.Error({
					message: t("Invalid check provided for HoyoLab expected boolean."),
					args: {
						redeemCode,
						type: typeof redeemCode
					}
				});
			}
			if (shopStatus && typeof shopStatus !== "boolean") {
				throw new app.Error({
					message: t("Invalid check provided for HoyoLab expected boolean."),
					args: {
						shopStatus,
						type: typeof shopStatus
					}
				});
			}
			if (dailyLotteryCheck && typeof dailyLotteryCheck !== "boolean") {
				throw new app.Error({
					message: "Invalid check provided for HoyoLab expected boolean.",
					args: {
						dailyLotteryCheck,
						type: typeof dailyLotteryCheck
					}
				});
			}

			const { realm } = account;
			if (realm && typeof realm.check !== "boolean") {
				throw new app.Error({
					message: t("Invalid realm.check provided for HoyoLab expected boolean."),
					args: {
						realm,
						type: typeof realm.check
					}
				});
			}
			if (realm && typeof realm.persistent !== "boolean") {
				throw new app.Error({
					message: t("Invalid realm.persistent provided for HoyoLab expected boolean."),
					args: {
						realm,
						type: typeof realm.persistent
					}
				});
			}

			const { stamina } = account;
			if (!stamina || typeof stamina.check !== "boolean" || typeof stamina.threshold !== "number" || typeof stamina.persistent !== "boolean") {
				throw new app.Error({
					message: t("Invalid stamina object provided for HoyoLab."),
					args: {
						stamina
					}
				});
			}

			const maxStamina = defaults.config.maxStamina;
			if (stamina.threshold > maxStamina) {
				throw new app.Error({
					message: t `Invalid stamina threshold provided for ${name}. Maximum stamina is ${maxStamina}.`,
					args: {
						threshold: stamina.threshold
					}
				});
			}

			const { expedition } = account;
			if (expedition && typeof expedition.check !== "boolean") {
				throw new app.Error({
					message: t("Invalid expedition.check provided for HoyoLab expected boolean."),
					args: {
						expedition
					}
				});
			}
			if (expedition && typeof expedition.persistent !== "boolean") {
				throw new app.Error({
					message: t("Invalid expedition.persistent provided for HoyoLab expected boolean."),
					args: {
						expedition
					}
				});
			}

			validateHilichurlBindingConsent(account.hilichurl?.bindCharacter, character, this.#name);
			const parsedCookie = this.#parseCookie(account.cookie);
			if (redeemCode && ["starrail", "nap"].includes(this.#name) && !parsedCookie.redemptionDeviceUuid) {
				app.Logger.warn("HoyoLab", `The cookie for ${this.name} is missing _MHYUUID. Configure a newly acquired cookie to enable code redemption.`);
			}

			this.#data.push({
				cookie: parsedCookie.cookie,
				ltuid: parsedCookie.ltuid,
				redemptionDeviceUuid: parsedCookie.redemptionDeviceUuid,
				refreshCookie: parsedCookie.refreshCookie,
				redeemCode: parsedCookie.codeRedeem !== false ? redeemCode : parsedCookie.codeRedeem,
				redeemCodeConfigured: redeemCode,
				shopStatus,
				realm,
				dailiesCheck,
				dailyLotteryCheck,
				weekliesCheck,
				stamina,
				expedition,
				mimo: account.mimo,
				character,
				hilichurl: account.hilichurl,
				discord: account.discord ?? null,
				allowedPlatforms: account.allowedPlatforms ?? null
			});
		}

		this.#gameId = defaults.gameId;
		this.#config = defaults.config ?? {};

		if (this.#config.regenRate) {
			this.#dataCache = new DataCache(this.#name, this.#config.regenRate);
		}

		HoyoLab.list.push(this);
	}

	get id () { return this.#id; }
	get name () { return this.#name; }
	get data () { return this.#data; }
	get gameId () { return this.#gameId; }
	get config () { return this.#config; }
	get type () { return this.#name; }
	get dataCache () { return this.#dataCache; }
	get webAPI () { return HoyoLab.webAPI; }

	get fullName () {
		const nameMap = {
			honkai: "HonkaiImpact",
			genshin: "GenshinImpact",
			starrail: "StarRail",
			nap: "ZenlessZoneZero",
			tot: "TearsOfThemis"
		};

		return nameMap[this.name] || this.name;
	}

	destroy () {}

	#parseCookie (cookie) {
		const cookieMap = parseCookie(cookie);

		const {
			stoken,
			_MHYUUID: redemptionDeviceUuid,
			ltoken_v2,
			ltuid_v2,
			ltmid_v2,
			cookie_token_v2,
			account_mid_v2,
			account_id_v2
		} = cookieMap;

		if (!ltoken_v2 || !ltuid_v2 || !ltmid_v2) {
			throw new app.Error({
				message: t("No ltoken_v2, ltuid_v2, or ltmid_v2 found in cookie.")
			});
		}

		const refreshCookie = stoken
			? stringifyCookie({ stoken, mid: ltmid_v2 })
			: null;

		if (cookie_token_v2 && account_mid_v2 && account_id_v2) {
			return {
				cookie: this.#buildCookie(cookieMap, { token: true }),
				codeRedeem: true,
				ltuid: ltuid_v2,
				redemptionDeviceUuid: redemptionDeviceUuid || null,
				refreshCookie
			};
		}

		if (this.name !== "honkai") {
			app.Logger.warn("HoyoLab", t `No cookie_token_v2 or account_mid_v2 found in cookie for ${this.name}. This will disable "redeemCode" functionality.`);
		}

		return {
			cookie: this.#buildCookie(cookieMap),
			codeRedeem: false,
			ltuid: ltuid_v2,
			redemptionDeviceUuid: redemptionDeviceUuid || null,
			refreshCookie
		};
	}

	#buildCookie (cookie, options = {}) {
		const { token } = options;

		const cookieObj = {
			ltoken_v2: cookie.ltoken_v2,
			ltuid_v2: cookie.ltuid_v2,
			ltmid_v2: cookie.ltmid_v2
		};

		if (token) {
			cookieObj.cookie_token_v2 = cookie.cookie_token_v2;
			cookieObj.account_mid_v2 = cookie.account_mid_v2;
			cookieObj.account_id_v2 = cookie.account_id_v2;
		}

		return stringifyCookie(cookieObj);
	}

	static parseCookie (cookie, options = {}) {
		const { whitelist = [], blacklist = [], separator = ";" } = options;
		const cookieMap = parseCookie(cookie, separator);

		if (whitelist.length !== 0) {
			const filteredCookiesArray = Object.keys(cookieMap)
				.filter(key => whitelist.includes(key))
				.map(key => `${key}=${cookieMap[key]}`);

			return filteredCookiesArray.join(`${separator} `);
		}
		if (blacklist.length !== 0) {
			const filteredCookiesArray = Object.keys(cookieMap)
				.filter(key => !blacklist.includes(key))
				.map(key => `${key}=${cookieMap[key]}`);

			return filteredCookiesArray.join(`${separator} `);
		}

		return cookie;
	}

	static withLoginAccounts (registry, candidates, login) {
		// Read refresh credentials from the proposed registry, including retained accounts.
		// Only candidates may receive renewed tokens until the configuration is committed.
		return HoyoLab.#loginScope.run({ registry, candidates, refreshes: new Map(), tokens: new WeakMap() }, login);
	}

	static #findRefreshAccount (ltuid, registry) {
		for (let index = registry.length - 1; index >= 0; index--) {
			const platform = registry[index];
			const account = platform.data.findLast(item => item.ltuid === ltuid && item.refreshCookie);
			if (account) {
				return { account, platform };
			}
		}
		return null;
	}

	static async refreshStoredCookies (cookie) {
		const ltuid = cookie && parseCookie(cookie).ltuid_v2;
		const scope = HoyoLab.#loginScope.getStore();
		const entry = ltuid && HoyoLab.#findRefreshAccount(ltuid, scope?.registry ?? HoyoLab.list);
		if (!entry) {
			return false;
		}
		const { account, platform } = entry;
		const refreshes = scope?.refreshes ?? HoyoLab.#cookieRefreshes;
		let refresh = refreshes.get(account);
		if (!refresh) {
			const registry = scope?.candidates ?? HoyoLab.list;
			refresh = Promise.resolve().then(() => HoyoLab.#refreshCookieAccount(account, platform, registry, scope))
				.finally(() => refreshes.delete(account));
			refreshes.set(account, refresh);
		}
		return await refresh;
	}

	static async recoverRequestCookie (cookie) {
		const scope = HoyoLab.#loginScope.getStore();
		if (!scope && app.Got?.isStaging?.()) {
			return null;
		}
		const sent = parseCookie(cookie);
		const fields = REFRESHABLE_TOKENS.filter(key => Object.hasOwn(sent, key));
		const entry = sent.ltuid_v2 && fields.length > 0
			&& HoyoLab.#findRefreshAccount(sent.ltuid_v2, scope?.registry ?? HoyoLab.list);
		if (!entry) {
			return null;
		}

		const pending = (scope?.refreshes ?? HoyoLab.#cookieRefreshes).get(entry.account);
		const renewedTokens = scope?.tokens ?? HoyoLab.#renewedTokens;
		if (pending) {
			await pending;
		}
		// A different request may already have renewed the rejected tokens.
		let tokens = renewedTokens.get(entry.account);
		if (!tokens || fields.every(key => sent[key] === tokens[key])) {
			if (pending || !await HoyoLab.refreshStoredCookies(cookie)) {
				return null;
			}
			tokens = renewedTokens.get(entry.account);
		}
		if (!tokens || fields.every(key => sent[key] === tokens[key])) {
			return null;
		}

		// Retain the request's cookie projection and unrelated fields.
		for (const key of fields) {
			sent[key] = tokens[key];
		}
		return stringifyCookie(sent);
	}

	static async #refreshCookieAccount (account, platform, registry, scope) {
		try {
			const result = await platform.updateCookie(account);
			if (!result.success) {
				app.Logger.warn("HoyoAuth", t `Could not refresh the HoYoLAB cookie: ${result.reason}`);
				return false;
			}

			for (const item of registry.flatMap(instance => [...instance.data, ...instance.accounts])) {
				const cookie = parseCookie(item.cookie);
				if (cookie.ltuid_v2 === account.ltuid) {
					applyRenewedTokens(item, cookie, result.data);
				}
			}
			(scope?.tokens ?? HoyoLab.#renewedTokens).set(account, result.data);
			if (scope) {
				return true;
			}
			const refreshedAt = new Date().toISOString();
			app.Logger.log("HoyoAuth", t `HoYoLAB cookie refreshed at ${refreshedAt}.`);
			try {
				await app.Cache.set({ key: `hoyolab:cookie-refresh:${account.ltuid}:last-success`, value: refreshedAt });
			}
			catch {
				app.Logger.warn("HoyoAuth", t("Could not save the last successful HoYoLAB cookie refresh time."));
			}
			return true;
		}
		catch {
			app.Logger.error("HoyoAuth", t("HoYoLAB cookie refresh request failed."));
			return false;
		}
	}

	static hasRefreshCookie (cookie) {
		const ltuid = cookie && parseCookie(cookie).ltuid_v2;
		const registry = HoyoLab.#loginScope.getStore()?.registry ?? HoyoLab.list;
		return Boolean(ltuid && HoyoLab.#findRefreshAccount(ltuid, registry));
	}

	update (account) {
		const index = this.accounts.findIndex(i => i.uid === account.uid && i.region === account.region);
		if (index === -1) {
			throw new app.Error({
				message: t("Account not found in platform."),
				args: {
					uid: account.uid
				}
			});
		}

		this.accounts[index] = account;
	}

	static supportedGames (options = {}) {
		let { whitelist, blacklist } = options;
		if (whitelist && blacklist) {
			throw new app.Error({
				message: t("Cannot have both a whitelist and blacklist.")
			});
		}

		if (whitelist && !Array.isArray(whitelist)) {
			whitelist = [whitelist];
		}
		if (blacklist && !Array.isArray(blacklist)) {
			blacklist = [blacklist];
		}

		const platforms = HoyoLab.list.flatMap(i => {
			if (whitelist && !whitelist.includes(i.name)) {
				return null;
			}
			else if (blacklist && blacklist.includes(i.name)) {
				return null;
			}

			return i.name;
		}).filter(i => i !== null);

		return platforms;
	}

	static async redeemCode (game, uid, code, { force = false } = {}) {
		// eslint-disable-next-line object-curly-spacing
		const accountData = HoyoLab.getActiveAccounts({ whitelist: game, uid });
		if (accountData.length === 0) {
			return {
				success: false,
				data: {
					reason: t("No active accounts found for this type of game.")
				}
			};
		}

		const disabled = accountData.every(account => account.redeemCode === false && !canRestoreRedemption(account));
		if (disabled) {
			return {
				success: false,
				data: {
					reason: t("Redeem code functionality is currently disabled for this account.")
				}
			};
		}

		const platform = HoyoLab.get(game);
		const [account] = accountData;
		if (account.redemptionRoleAvailable === false) {
			return { success: false, data: { reason: t("No linked Tears of Themis character found. Link your game character to this HoYoverse account first.") } };
		}

		if (!force && await wasRedeemed(REDEMPTION_GAME_BIZ[account.platform], account.uid, code)) {
			return { success: false, alreadyRedeemed: true };
		}
		const res = await redeemWithRefresh(account, code, () => platform.redeemCode(account, code, { force }));
		if (res.success) {
			return { success: true };
		}
		if (res.alreadyRedeemed) {
			return { success: false, alreadyRedeemed: true };
		}
		else {
			return {
				success: false,
				data: {
					code,
					reason: res.message || res.reason || t("The redemption request failed."),
					retcode: res.retcode
				}
			};
		}
	}

	static getActiveAccounts (options = {}) {
		let { whitelist, blacklist } = options;

		if (whitelist && blacklist) {
			throw new app.Error({
				message: t("Cannot have both a whitelist and blacklist.")
			});
		}

		if (whitelist && !Array.isArray(whitelist)) {
			if (whitelist === "zenless") {
				whitelist = "nap";
			}
			whitelist = [whitelist];
		}
		if (blacklist && !Array.isArray(blacklist)) {
			if (blacklist === "zenless") {
				blacklist = "nap";
			}
			blacklist = [blacklist];
		}

		const accounts = HoyoLab.list.flatMap(i => {
			if (whitelist && !whitelist.includes(i.name)) {
				return null;
			}
			else if (blacklist && blacklist.includes(i.name)) {
				return null;
			}

			return i.accounts;
		}).filter(i => i !== null);

		if (options.uid) {
			const account = accounts.find(account => account.uid === options.uid);
			return account ? [account] : [];
		}

		return accounts;
	}

	static getActivePlatform () {
		return HoyoLab.list.map(platform => platform.name);
	}

	static getAccountById (uid) {
		if (typeof uid !== "string") {
			throw new app.Error({
				message: t("Invalid UID provided for getAccountById expected string."),
				args: {
					uid,
					type: typeof uid
				}
			});
		}

		const accounts = HoyoLab.list.flatMap(platform => platform.accounts);
		return accounts.find(account => account.uid === uid) ?? null;
	}

	static getRegion (region) {
		switch (region) {
			case "glb_prod_wd01":
			case "Global":
				return "Global";
			case "os_cht":
			case "prod_gf_sg":
			case "prod_official_cht":
				return "TW/HK/MO";
			case "os_asia":
			case "prod_gf_jp":
			case "prod_official_asia":
				return "SEA";
			case "eur01":
			case "os_euro":
			case "prod_gf_eu":
			case "prod_official_eur":
				return "EU";
			case "usa01":
			case "os_usa":
			case "prod_gf_us":
			case "prod_official_usa":
				return "NA";
			default:
				return t("Unknown");
		}
	}

	static errorMessage (type, code) {
		if (!type || !code) {
			throw new app.Error({
				message: t("Invalid type or code provided for HoyoError."),
				args: {
					type,
					code
				}
			});
		}

		return CustomHoyoError(type, code);
	}

	static get (identifier) {
		if (identifier instanceof HoyoLab) {
			return identifier;
		}
		else if (typeof identifier === "number") {
			return HoyoLab.list.find(i => i.id === identifier) ?? null;
		}
		else if (typeof identifier === "string") {
			return HoyoLab.list.find(i => i.name === identifier) ?? null;
		}
		else {
			throw new app.Error({
				message: t("Unrecognized identifier type."),
				args: typeof identifier
			});
		}
	}

	/**
	 * @abstract
	 */
	// eslint-disable-next-line no-unused-vars
	async notes (accountData) {
		throw new app.Error({
			message: t("This method is not implemented by the derived class.")
		});
	}

	/**
	 * @abstract
	 */
	async checkIn () {
		throw new app.Error({
			message: t("This method is not implemented by the derived class.")
		});
	}

	async updateCookie (accountData) {
		if (!accountData.refreshCookie) {
			return { success: false, reason: t("No stoken configured") };
		}

		const res = await requestPassportRefresh(this.webAPI, accountData.refreshCookie);

		if (res.statusCode !== 200) {
			app.Logger.log(`${this.fullName}:UpdateCookie`, {
				message: t("Failed to update cookie"),
				args: {
					platform: this.name,
					statusCode: res.statusCode
				}
			});

			return { success: false, reason: `HTTP ${res.statusCode}` };
		}

		if (res.body?.retcode !== 0 || !Array.isArray(res.body?.data?.tokens)) {
			app.Logger.log(`${this.fullName}:UpdateCookie`, {
				message: t("Failed to update cookie"),
				args: {
					platform: this.name,
					retcode: typeof res.body?.retcode === "number" ? res.body.retcode : undefined
				}
			});

			return { success: false, reason: t("Invalid response") };
		}

		const tokens = {};
		for (const token of res.body.data.tokens) {
			if (token.token_type === 2) {
				tokens.ltoken_v2 = token.token;
			}
			else if (token.token_type === 4) {
				tokens.cookie_token_v2 = token.token;
			}
		}

		if (!tokens.ltoken_v2 || !tokens.cookie_token_v2) {
			return { success: false, reason: t("Missing tokens in response") };
		}

		return {
			success: true,
			data: tokens
		};
	}

	static create (type, config, { strict = false } = {}) {
		try {
			const InstancePlatform = require(`./${type}/index.js`);
			return new InstancePlatform(config);
		}
		catch (e) {
			if (strict) {
				throw e;
			}
			console.log(t `Failed to create platform ${type}.`);
			console.error(e);
		}
	}
};
