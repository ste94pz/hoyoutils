const { t } = require("../../localization/index.js");
const descriptor = require("./check-in-descriptor.js");
const { runCheckIn } = require("../check-in.js");
const { selectCharacter } = require("../character-selection.js");
const { redeemCode } = require("./redemption.js");

const settings = {
	ACT_ID: descriptor.actId,
	url: descriptor.urls,
	successMessage: "Successfully signed in",
	signedMessage: "Already signed in today",
	assets: { author: "Petit Planet", game: "Petit Planet" }
};

module.exports = class PetitPlanet extends require("../template.js") {
	constructor (config) {
		super("petit", config, { gameId: 10, config: settings });
		if (this.data.length === 0) {
			throw new app.Error({ message: t("No Petit Planet accounts provided") });
		}
		const ids = this.data.map(account => account.ltuid);
		if (new Set(ids).size !== ids.length) {
			throw new app.Error({ message: t("Configure each Petit Planet HoYoLAB account once.") });
		}
		if (this.data.some(({ allowedPlatforms }) => allowedPlatforms !== null
			&& (!Array.isArray(allowedPlatforms) || allowedPlatforms.some(id => !Number.isSafeInteger(id) || id < 1)))) {
			throw new app.Error({ message: t("Allowed notification platforms must be null or a list of platform IDs.") });
		}
	}

	get logo () { return "https://hyl-static-res-prod.hoyolab.com/communityweb/business/nxx_hoyoverse.png"; }
	get color () { return 0xF4C85D; }

	async login () {
		const accounts = [];
		for (const account of this.data) {
			const card = await this.#getGameCard(account);
			const role = await selectCharacter(account, this.name, card);
			const uid = String(role?.game_role_id ?? "");
			const region = role?.region;
			const hasCharacter = /^[1-9]\d*$/.test(uid) && typeof region === "string" && /^[a-z][a-z0-9_]*$/.test(region);
			const checkInUid = `hoyolab:${account.ltuid}`;
			accounts.push({
				platform: this.name,
				uid: hasCharacter ? uid : checkInUid,
				checkInUid,
				hoyolabUid: account.ltuid,
				characterUid: uid || undefined,
				character: account.character,
				nickname: role?.nickname || t("Unknown"),
				region,
				timezone: region ? app.HoyoLab.getRegion(region) : undefined,
				level: role?.level ?? t("Unknown"),
				cookie: account.cookie,
				redemptionDeviceUuid: account.redemptionDeviceUuid,
				redeemCode: hasCharacter && account.redeemCode,
				redeemCodeConfigured: hasCharacter && account.redeemCodeConfigured,
				redemptionRoleAvailable: hasCharacter && account.redeemCodeConfigured,
				allowedPlatforms: account.allowedPlatforms,
				discord: account.discord,
				game: { name: "Petit Planet", short: "PP" },
				assets: { ...this.config.assets, color: this.color, logo: this.logo }
			});
		}
		this.accounts = accounts;
	}

	async #getGameCard (account) {
		try {
			const { body, statusCode } = await app.Got("HoYoLabDesktopWeb", {
				url: "https://bbs-api-os.hoyolab.com/game_record/card/wapi/getGameRecordCard",
				searchParams: { uid: account.ltuid },
				headers: { Cookie: account.cookie }
			});
			if (statusCode === 200 && body?.retcode === 0 && Array.isArray(body.data?.list)) {
				return body.data.list.find(card => card?.game_id === this.gameId);
			}
		}
		catch {
			// Check-in can still use the HoYoLAB cookie without card metadata.
		}
		app.Logger.warn(this.fullName, t("Could not load the Petit Planet game record card."));
	}

	async checkIn () {
		return runCheckIn(this, descriptor, "No active accounts found for Petit Planet");
	}

	async redeemCode (account, code, options) {
		return redeemCode(account, code, options);
	}
};
