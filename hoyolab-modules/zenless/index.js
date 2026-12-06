const { selectCharacter } = require("../character-selection.js");
const { t } = require("../../localization/index.js");

const checkInDescriptor = require("./check-in-descriptor.js");
const { runCheckIn } = require("../check-in.js");
const { staminaMaximum } = require("../notes-alert-settings.js");
const { staminaTiming } = require("../notes-stamina-timing.js");
const Notes = require("./notes.js");
const RedeemCode = require("./redeem-code.js");
const TravelingMimo = require("./mimo.js");

const DEFAULT_CONSTANTS = {
	ACT_ID: checkInDescriptor.actId,
	successMessage: "Congratulations Proxy! You have successfully checked in today!~",
	signedMessage: "You have already checked in today, Proxy!~",
	regenRate: staminaTiming.nap.regenRate,
	maxStamina: staminaMaximum.nap,
	assets: {
		author: "Eous",
		game: "Zenless Zone Zero"
	},
	url: {
		...checkInDescriptor.urls,
		notes: "https://sg-act-public-api.hoyolab.com/event/game_record_zzz/api/zzz/note",
		redemption: "https://public-operation-nap.hoyoverse.com/common/apicdkey/api/webExchangeCdkeyRisk"
	}
};

module.exports = class ZenlessZoneZero extends require("../template.js") {
	#logo;
	#color;

	constructor (config) {
		super("nap", config, {
			gameId: 8,
			config: DEFAULT_CONSTANTS
		});

		if (!this.id) {
			throw new app.Error({
				message: t("No game ID provided for ZenlessZoneZero.")
			});
		}
		if (this.data.length === 0) {
			throw new app.Error({
				message: t("No ZenlessZoneZero account data provided.")
			});
		}
	}

	async login () {
		const accounts = this.data;

		for (const account of accounts) {
			const ltuid = account.ltuid;

			const { body, statusCode } = await app.Got("HoYoLabZZZGameRecordAppWebView", {
				url: "https://sg-act-public-api.hoyolab.com/game_record/card/wapi/getGameRecordCard",
				responseType: "json",
				throwHttpErrors: false,
				searchParams: {
					uid: ltuid
				},
				headers: {
					Cookie: account.cookie
				}
			});

			if (statusCode !== 200) {
				throw new app.Error({
					message: t("Failed to login to Zenless Zone Zero account"),
					args: {
						statusCode,
						body
					}
				});
			}

			const res = body;
			if (res.retcode !== 0) {
				throw new app.Error({
					message: t("Failed to login to Zenless Zone Zero account"),
					args: {
						retcode: res.retcode,
						message: res.message,
						res
					}
				});
			}

			if (typeof res.data !== "object" || !Array.isArray(res.data.list)) {
				throw new app.Error({
					message: t("Invalid data object received from Zenless Zone Zero account"),
					args: {
						data: res.data
					}
				});
			}

			const { list } = res.data;
			const card = list.find(account => account.game_id === this.gameId);
			const data = await selectCharacter(account, this.name, card);
			if (!data) {
				throw new app.Error({
					message: t("No Zenless Zone Zero account can be found with the provided game account"),
					args: {
						id: this.id,
						uid: ltuid
					}
				});
			}

			this.#logo = data.logo;
			this.#color = 0xFF8300;

			const offset = app.HoyoLab.getRegion(data.region);
			this.accounts.push({
				platform: this.name,
				uid: data.game_role_id,
				character: account.character,
				nickname: data.nickname,
				region: data.region,
				timezone: (offset === "TW/HK/MO") ? "SEA" : offset,
				level: data.level,
				redeemCode: account.redeemCode,
				redeemCodeConfigured: account.redeemCodeConfigured,
				redemptionDeviceUuid: account.redemptionDeviceUuid,
				dailiesCheck: account.dailiesCheck,
				weekliesCheck: account.weekliesCheck,
				dailyLotteryCheck: account.dailyLotteryCheck ?? true,
				game: {
					name: "Zenless Zone Zero",
					short: "ZZZ"
				},
				discord: (account?.discord?.userId?.length === 0) ? null : account.discord,
				assets: {
					...this.config.assets,
					...this.config.url,
					logo: this.#logo,
					color: this.#color
				},
				notesAlerts: account.notesAlerts,
				notesCacheThreshold: account.notesCacheThreshold,
				shop: {
					check: account.shopStatus,
					fired: false
				},
				mimo: {
					check: account.mimo?.check ?? false,
					shopPolicy: account.mimo?.shopPolicy ?? null,
					redeem: account.mimo?.redeem ?? true,
					redeemDraw: account.mimo?.redeemDraw ?? true,
					mentionOnSuccess: account.mimo?.mentionOnSuccess ?? true,
					lottery: account.mimo?.lottery ?? false,
					reservePoints: account.mimo?.reservePoints ?? 0,
					lastRun: null
				},
				cookie: account.cookie,
				allowedPlatforms: account.allowedPlatforms ?? null
			});

			const region = app.HoyoLab.getRegion(data.region);
			app.Logger.info(this.fullName, t `Logged into (${data.game_role_id}) ${data.nickname} (${region})`);
		}
	}

	get logo () { return this.#logo; }
	get color () { return this.#color; }

	async checkIn () {
		return runCheckIn(this, checkInDescriptor, "No active accounts found for Zenless Zone Zero");
	}

	async notes (accountData, options) {
		const rn = new Notes(this, {
			logo: this.#logo,
			color: this.#color
		});

		return await rn.notes(accountData, options);
	}

	async redeemCode (accountData, code, options) {
		const rc = new RedeemCode(this);
		return await rc.redeemCode(accountData, code, options);
	}

	async mimo (accountData) {
		const tm = new TravelingMimo(this, {
			logo: this.#logo,
			color: this.#color
		});

		return await tm.run(accountData);
	}

	async mimoGetRestockTime (accountData) {
		const tm = new TravelingMimo(this, {
			logo: this.#logo,
			color: this.#color
		});

		return await tm.getNextRestockTime(accountData);
	}
};
