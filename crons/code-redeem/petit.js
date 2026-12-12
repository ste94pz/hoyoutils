const { fetchApiCodes } = require("./api.js");
const { redeemCode } = require("../../hoyolab-modules/petit/redemption.js");

module.exports = {
	fetchData: () => fetchApiCodes("petitplanet", "PetitPlanetAPI", "petit-api"),
	redeemCodes: (account, code, options) => redeemCode(account, code.code, options)
};
