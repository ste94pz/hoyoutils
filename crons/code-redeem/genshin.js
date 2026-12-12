const { t } = require("../../localization/index.js");
const { REDEMPTION_URL, requestRedemption } = require("../../hoyolab-modules/genshin/redemption-request.js");

const { redemptionHttpFailure } = require("../../hoyolab-modules/redemption-request.js");

const { fetchApiCodes } = require("./api.js");

const fetchData = () => fetchApiCodes("genshin", "GenshinAPI", "genshin-api");

const redeemCodes = async (accountData, code, { persist = true } = {}) => {
	const res = await requestRedemption(accountData, code.code, REDEMPTION_URL, { persist });

	if (res.alreadyRedeemed) {
		return { success: false, alreadyRedeemed: true };
	}

	if (res.statusCode !== 200 || typeof res.body?.retcode !== "number") {
		return redemptionHttpFailure(res, () => {
			throw new app.Error({
				message: t("API returned non-200 status code"),
				args: {
					statusCode: res.statusCode,
					body: res.body
				}
			});
		});
	}

	const retcode = res.body.retcode;
	if (retcode === -2001 || retcode === -2003) {
		app.Logger.log(`CodeRedeem:Genshin:${accountData.uid}`, {
			code: code.code,
			message: t("Expired or invalid code")
		});

		return {
			success: false,
			reason: t("Expired or invalid code"),
			retcode
		};
	}

	if (retcode !== 0) {
		app.Logger.info(`CodeRedeem:Genshin:${accountData.uid}`, `${code.code} - ${res.body.message}`);
		return {
			success: false,
			reason: res.body.message,
			retcode
		};
	}

	app.Logger.info(`CodeRedeem:Genshin:${accountData.uid}`, t `${code.code} - Redeemed`);
	return {
		success: true
	};
};

module.exports = {
	fetchData,
	redeemCodes
};
