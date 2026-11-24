const { t } = require("../../localization/index.js");
const { requestRedemption } = require("./redemption-request.js");
const { redemptionHttpFailure } = require("../redemption-request.js");

module.exports = class RedeemCode {
	/** @type {import("../template")} */
	#instance;

	constructor (instance) {
		this.#instance = instance;
	}

	async redeemCode (accountData, code, options) {
		const res = await requestRedemption(accountData, code, this.#instance.config.url.redemption, { ...options, persist: true });

		if (res.alreadyRedeemed) {
			return { success: false, alreadyRedeemed: true };
		}

		if (res.statusCode !== 200 || typeof res.body?.retcode !== "number") {
			app.Logger.log(`${this.#instance.fullName}:RedeemCode`, {
				message: t("Request threw non-200 status code"),
				args: {
					code,
					status: res.statusCode,
					body: res.body
				}
			});

			return redemptionHttpFailure(res);
		}
		if (res.body.retcode !== 0) {
			app.Logger.log(`${this.#instance.fullName}:RedeemCode`, {
				message: t("Failed to redeem code"),
				args: {
					cause: app.HoyoLab.errorMessage(this.#instance.name, res.body.retcode),
					code,
					status: res.body.retcode,
					body: res.body
				}
			});

			return {
				success: false,
				retcode: res.body.retcode,
				message: res.body.message
			};
		}

		app.Logger.info(`${this.#instance.fullName}:RedeemCode`, t `(${accountData.uid}) ${accountData.nickname} redeemed code: ${code}`);

		return {
			success: true,
			message: t("Code redeemed successfully!")
		};
	}
};
