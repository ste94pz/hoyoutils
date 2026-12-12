const redemptionRequest = require("./redemption-request.js");
const { REDEMPTION_GAME_BIZ } = redemptionRequest;
const { getLanguage, getLanguageOnly } = require("../gots/hoyolab-contexts/language.js");

const MISSING_DEVICE_MESSAGE = "Missing _MHYUUID required for browser redemption. Please configure a newly acquired cookie.";

const GAME_CONTRACTS = {
	starrail: {
		gameBiz: REDEMPTION_GAME_BIZ.starrail,
		origin: "https://hsr.hoyoverse.com"
	},
	zenless: {
		gameBiz: REDEMPTION_GAME_BIZ.nap,
		origin: "https://zenless.hoyoverse.com"
	},
	petit: {
		gameBiz: REDEMPTION_GAME_BIZ.petit,
		origin: "https://planet.hoyoverse.com",
		language: () => {
			const locale = getLanguage();
			return ["zh-cn", "zh-tw"].includes(locale) ? locale : locale.split("-")[0];
		}
	}
};

const requestBrowserRedemption = (game, accountData, code, url, options = {}) => {
	const deviceUuid = accountData.redemptionDeviceUuid;
	if (typeof deviceUuid !== "string" || deviceUuid.length === 0) {
		return {
			error: MISSING_DEVICE_MESSAGE
		};
	}

	const contract = GAME_CONTRACTS[game];
	// Preserve the controller's normalized auth cookies; a smaller subset is unverified.
	const cookie = `${accountData.cookie}; _MHYUUID=${deviceUuid}`;

	return {
		request: redemptionRequest({
			url,
			method: "POST",
			responseType: "json",
			throwHttpErrors: false,
			json: {
				t: Date.now(),
				lang: (contract.language ?? getLanguageOnly)(),
				game_biz: contract.gameBiz,
				uid: accountData.uid,
				region: accountData.region,
				cdkey: code,
				platform: "4",
				device_uuid: deviceUuid
			},
			headers: {
				Origin: contract.origin,
				Referer: `${contract.origin}/`,
				Cookie: cookie
			}
		}, { ...options, profile: "HoYoLabDesktopWeb" })
	};
};

module.exports = { MISSING_DEVICE_MESSAGE, requestBrowserRedemption };
