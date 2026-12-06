const { t } = require("../../localization/index.js");
const { canRestoreRedemption } = require("../../hoyolab-modules/redemption-request.js");
const { notifyRedemption } = require("../../hoyolab-modules/redemption-notification.js");
const { fetchCodes, checkAndRedeem, supportedPlatforms } = require("./utils");

module.exports = {
	name: "code-redeem",
	expression: "* * * * *",
	description: t("Check and redeem codes for supported games from HoyoLab."),
	gamePlatforms: games => games.filter(game => supportedPlatforms.includes(game)),
	code: async function codeRedeem ({ gameName } = {}) {
		if (gameName && !supportedPlatforms.includes(gameName)) {
			return;
		}
		const accountData = app.HoyoLab.getActiveAccounts({ whitelist: gameName ?? supportedPlatforms });

		if (accountData.length === 0) {
			app.Logger.info(t("No active accounts found"));
			return;
		}

		const redeemDisabled = accountData.every(account => account.redeemCode === false && !canRestoreRedemption(account));
		if (redeemDisabled) {
			app.Logger.info("CodeRedeem", t("All accounts have redeem disabled"));

			return;
		}

		const codes = await fetchCodes(gameName);
		if (Object.keys(codes).length > 0 && Object.values(codes).every((i) => i.length === 0)) {
			app.Logger.debug("CodeRedeem", {
				message: t("No codes found")
			});
		}

		const { success, failed, manual } = await checkAndRedeem(codes, gameName);
		for (const data of success) {
			await notifyRedemption("success", data);
		}
		for (const data of failed.filter(entry => !entry.loginExpired)) {
			await notifyRedemption("failed", data);
		}
		for (const data of manual) {
			await notifyRedemption("manual", data);
		}
	}
};
