const { t } = require("../../localization/index.js");
const descriptor = require("./check-in-descriptor.js");
const { runCheckIn } = require("../check-in.js");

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
			accounts.push({
				platform: this.name,
				uid: `hoyolab:${account.ltuid}`,
				hoyolabUid: account.ltuid,
				characterUid: card?.game_role_id ? String(card.game_role_id) : undefined,
				nickname: card?.nickname || t("Unknown"),
				region: card?.region,
				timezone: card?.region ? app.HoyoLab.getRegion(card.region) : undefined,
				level: card?.level ?? t("Unknown"),
				cookie: account.cookie,
				allowedPlatforms: account.allowedPlatforms ?? null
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
};
