const { t } = require("../../localization/index.js");
const { requestBrowserRedemption } = require("../browser-redemption-request.js");
const { redemptionHttpFailure, requiresRedemptionCaptcha } = require("../redemption-request.js");

const endpoint = "https://hyg-sdk-os.hoyoverse.com/common/apicdkey/api/webExchangeCdkeyRisk";
const redeemCode = async (account, code, { persist = true, force = false } = {}) => {
	const redemption = requestBrowserRedemption("petit", account, code, endpoint, { persist, force });
	if (redemption.error) {
		return { success: false, reason: redemption.error };
	}
	const res = await redemption.request;

	if (res.alreadyRedeemed) {
		return { success: false, alreadyRedeemed: true };
	}
	if (res.statusCode !== 200 || typeof res.body?.retcode !== "number") {
		return redemptionHttpFailure(res, () => ({ success: false, reason: t("The redemption request failed.") }));
	}
	const { retcode } = res.body;
	if (requiresRedemptionCaptcha(res)) {
		return { success: false, manualRequired: true, reason: t("Captcha required, please redeem manually") };
	}
	if (retcode === 0) {
		return { success: true };
	}
	const reason = [-2001, -2003].includes(retcode) ? t("Expired or invalid code") : res.body.message;
	return { success: false, retcode, reason: reason || t("The redemption request failed.") };
};

module.exports = { redeemCode };
