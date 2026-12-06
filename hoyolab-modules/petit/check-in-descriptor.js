const { getLanguage } = require("../../gots/hoyolab-contexts/language.js");
const { isCookieRejectedResponse } = require("../cookie-authentication.js");
const { t } = require("../../localization/index.js");

const base = "https://sg-act-public-api.hoyolab.com/event/luna/hyg/os/";
const headers = { "x-rpc-signgame": "hyg" };

module.exports = {
	profile: "HoYoLabDesktopWeb",
	actId: "e202611201450041",
	urls: { info: `${base}info`, home: `${base}home`, sign: `${base}sign` },
	readOptions: actId => ({ searchParams: { lang: getLanguage(), act_id: actId }, headers }),
	signOptions: actId => ({ method: "POST", searchParams: { lang: getLanguage() }, json: { act_id: actId }, headers }),
	reportAccountErrors: true,
	responseIssue (response) {
		if (isCookieRejectedResponse(response)) {
			return t("The provided cookie is either invalid or expired.");
		}
		if (response.statusCode !== 200) {
			return;
		}
		if (response.body?.retcode === -10002) {
			return t("Create a Petit Planet character in-game first.");
		}
		const risk = response.body?.data;
		if (risk?.is_risk || (risk?.risk_code && Number(risk.risk_code) !== 0)) {
			return t("Captcha required, please sign in manually");
		}
		if (response.body?.retcode !== 0) {
			return Number.isInteger(response.body?.retcode) ? `retcode ${response.body.retcode}` : t("Invalid response");
		}
	}
};
