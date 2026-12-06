const { selectCharacter } = require("../character-selection.js");
const { t } = require("../../localization/index.js");

const checkInDescriptor = require("./check-in-descriptor.js");
const { runCheckIn } = require("../check-in.js");
const Diary = require("./diary.js");
const { staminaMaximum } = require("../notes-alert-settings.js");
const { staminaTiming } = require("../notes-stamina-timing.js");
const Notes = require("./notes.js");
const RedeemCode = require("./redeem-code.js");
const TravelingMimo = require("./mimo.js");

const DEFAULT_CONSTANTS = {
	ACT_ID: checkInDescriptor.actId,
	successMessage: "You have successfully checked in today, Trailblazer~",
	signedMessage: "You've already checked in today, Trailblazer~",
	regenRate: staminaTiming.starrail.regenRate,
	maxStamina: staminaMaximum.starrail,
	assets: {
		author: "PomPom",
		game: "Honkai: Star Rail"
	},
	url: {
		...checkInDescriptor.urls,
		notes: "https://sg-act-public-api.hoyolab.com/event/game_record/hkrpg/api/note",
		diary: "https://sg-act-public-api.hoyolab.com/event/srledger/month_info",
		redemption: "https://public-operation-hkrpg.hoyoverse.com/common/apicdkey/api/webExchangeCdkeyRisk"
	}
};

module.exports = class StarRail extends require("../template.js") {
	#logo;
	#color;

	constructor (config) {
		super("starrail", config, {
			gameId: 6,
			config: DEFAULT_CONSTANTS
		});

		if (!this.id) {
			throw new app.Error({
				message: t("No HoyoLab ID provided for StarRail controller")
			});
		}
		if (this.data.length === 0) {
			throw new app.Error({
				message: t("No StarRail accounts provided")
			});
		}
	}

	async login () {
		const accounts = this.data;

		for (const account of accounts) {
			const ltuid = account.ltuid;

			const { body, statusCode } = await app.Got("HoYoLabHSRGameRecordDesktopWeb", {
				url: "https://sg-act-public-api.hoyolab.com/event/game_record/card/wapi/getGameRecordCard",
				responseType: "json",
				throwHttpErrors: false,
				searchParams: {
					uid: ltuid
				},
				headers: {
					Cookie: account.cookie,
					DS: app.Utils.generateDS()
				}
			});

			if (statusCode !== 200) {
				throw new app.Error({
					message: t("Failed to login to Honkai: Star Rail account"),
					args: {
						statusCode,
						body
					}
				});
			}

			const res = body;
			if (res.retcode !== 0) {
				throw new app.Error({
					message: t("Failed to login to Honkai: Star Rail account"),
					args: {
						retcode: res.retcode,
						message: res.message,
						res
					}
				});
			}

			if (typeof res.data !== "object" || !Array.isArray(res.data.list)) {
				throw new app.Error({
					message: t("Invalid data object received from Honkai: Star Rail account"),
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
					message: t("No Honkai: Star Rail account can be found with the provided game account"),
					args: {
						id: this.id,
						uid: ltuid
					}
				});
			}

			this.#logo = data.logo;
			this.#color = 0xBB0BB5;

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
				cookie: account.cookie,
				game: {
					name: "Honkai: Star Rail",
					short: "HSR"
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
				allowedPlatforms: account.allowedPlatforms ?? null
			});

			const region = app.HoyoLab.getRegion(data.region);
			app.Logger.info(this.fullName, t `Logged into (${data.game_role_id}) ${data.nickname} (${region})`);
		}
	}

	get logo () { return this.#logo; }
	get color () { return this.#color; }

	async checkIn () {
		return runCheckIn(this, checkInDescriptor, "No active accounts found for Honkai: Star Rail", this.name);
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

	async diary (accountData) {
		const d = new Diary(this, {
			logo: this.#logo,
			color: this.#color
		});

		return await d.diary(accountData);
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
