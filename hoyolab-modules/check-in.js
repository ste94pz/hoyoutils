const { t } = require("../localization/index.js");
const { readSignResponse, readSignInfoResponse, readAwardsResponse } = require("./check-in-response.js");

function requestCheckIn (game, descriptor, endpoint, cookie) {
	const { ACT_ID, url } = game.config;
	const options = endpoint === "sign" ? descriptor.signOptions(ACT_ID) : descriptor.readOptions(ACT_ID);
	return app.Got(descriptor.profile, {
		...options,
		url: url[endpoint],
		responseType: "json",
		headers: { ...options.headers, Cookie: cookie }
	});
}

function getCheckInAward (awards, { total, issign }) {
	const award = awards[issign ? total - 1 : total];
	return { name: award.name, count: award.cnt, icon: award.icon };
}

function createCheckInResultBuilder (game) {
	const { logo, color } = game;
	return (account, { failed, result, total, award }, region = app.HoyoLab.getRegion(account.region)) => ({
		...(failed && { failed }),
		uid: account.checkInUid ?? account.uid,
		...(account.hoyolabUid && { hoyolabUid: account.hoyolabUid, characterUid: account.characterUid }),
		platform: game.name,
		rank: account.level,
		username: account.nickname,
		region,
		...(!failed && { total }),
		result: failed ? result ?? t("Unknown error") : result,
		assets: { ...game.config.assets, logo, color },
		...(!failed && { award })
	});
}

async function runCheckIn (game, descriptor, noAccountsMessage, signContext = game.fullName) {
	const accounts = game.accounts;
	if (accounts.length === 0) {
		app.Logger.warn(t(noAccountsMessage));
		return;
	}

	const results = [];
	const buildResult = createCheckInResultBuilder(game);
	const context = `${game.fullName}:CheckIn`;
	for (const account of accounts) {
		let outcome;
		try {
			outcome = await checkAccount(game, descriptor, account, context, signContext);
		}
		catch (e) {
			if (!descriptor.reportAccountErrors) {
				throw e;
			}
			app.Logger.warn(context, t("Check-in failed"));
			outcome = { failed: true, result: t("Check-in failed") };
		}
		if (outcome) {
			results.push(buildResult(account, outcome));
		}
	}
	return results;
}

async function checkAccount (game, descriptor, account, context, signContext) {
	const read = async (endpoint, reader, requestContext = game.fullName) => {
		const response = await requestCheckIn(game, descriptor, endpoint, account.cookie);
		const issue = descriptor.responseIssue?.(response);
		return issue ? { success: false, reason: issue } : reader(response, requestContext);
	};
	const info = await read("info", readSignInfoResponse);
	if (!info.success) {
		return { failed: true, result: info.reason };
	}

	const awards = await read("home", readAwardsResponse);
	if (!awards.success) {
		return { failed: true, result: awards.reason };
	}

	const state = info.data;
	const rawAward = awards.data[state.issign ? state.total - 1 : state.total];
	if (descriptor.reportAccountErrors && (!rawAward || typeof rawAward.name !== "string" || !rawAward.name
		|| !Number.isInteger(rawAward.cnt) || rawAward.cnt <= 0 || !/^https:\/\//u.test(rawAward.icon))) {
		return { failed: true, result: t("No awards data available (?)") };
	}
	const award = getCheckInAward(awards.data, state);
	if (state.issign) {
		app.Logger.info(context, descriptor.reportAccountErrors
			? t("Already signed in today")
			: t `${account.nickname} already signed in today`);
		return { total: state.total, result: t(game.config.signedMessage), award };
	}

	const sign = await read("sign", readSignResponse, signContext);
	if (!sign.success) {
		return { failed: true, result: sign.reason };
	}

	const confirmation = await read("info", readSignInfoResponse);
	if (!confirmation.success || confirmation.data.issign !== true || confirmation.data.today !== state.today
		|| (descriptor.reportAccountErrors && confirmation.data.total !== state.total + 1)) {
		const message = "Check-in could not be confirmed for today";
		app.Logger.warn(context, message);
		return descriptor.reportAccountErrors ? { failed: true, result: confirmation.reason ?? t(message) } : undefined;
	}

	app.Logger.info(context, descriptor.reportAccountErrors
		? t `Today's Reward: ${award.name} x${award.count}`
		: t `(${account.uid}) ${account.nickname} Today's Reward: ${award.name} x${award.count}`);
	return { total: confirmation.data.total, result: t(game.config.successMessage), award };
}

module.exports = { runCheckIn, requestCheckIn, getCheckInAward, createCheckInResultBuilder };
