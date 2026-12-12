const { redeemCode } = require("../../hoyolab-modules/termis/redemption-request.js");

const { fetchApiCodes } = require("./api.js");

const fetchData = () => fetchApiCodes("themis", "TearsOfThemisAPI", "tot-api");

module.exports = {
	fetchData,
	redeemCodes: (account, code, options) => redeemCode(account, code.code, options)
};
