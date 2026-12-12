const { t } = require("../../localization/index.js");

const {
	REDEMPTION_GAME_BIZ,
	FINAL_REDEMPTION_ERRORS,
	getPendingCodes,
	savePendingCode,
	waitForQueue,
	getRedemptionAccount,
	canRestoreRedemption,
	redeemWithRefresh
} = require("../../hoyolab-modules/redemption-request.js");

const GAME_CONFIG = [
	{
		key: "genshin",
		modulePath: "./genshin",
		cacheKey: "genshin-code",
		platform: "genshin",
		redeemable: true
	},
	{
		key: "starrail",
		modulePath: "./starrail",
		cacheKey: "starrail-code",
		platform: "starrail",
		redeemable: true
	},
	{
		key: "zenless",
		modulePath: "./zenless",
		cacheKey: "zenless-code",
		platform: "nap",
		redeemable: true
	},
	{
		key: "petit",
		modulePath: "./petit",
		cacheKey: "petit-code",
		platform: "petit",
		redeemable: true
	},
	{
		key: "honkai",
		modulePath: "./honkai",
		cacheKey: "honkai-code",
		platform: "honkai",
		redeemable: false,
		manualReason: t("Redeem this code via the in-game exchange center.")
	},
	{
		key: "tot",
		modulePath: "./tot",
		cacheKey: "tot-code",
		platform: "tot",
		redeemable: true,
		manualReason: t("Redeem this code from the in-game Exchange menu.")
	}
];

const toUpperCase = (value) => String(value).toUpperCase();
const formatCodeValue = (code) => String(code?.code ?? "").toUpperCase();
const selectGames = platform => platform ? GAME_CONFIG.filter(game => game.platform === platform) : GAME_CONFIG;

const getCachedCodes = async (cacheKey) => {
	const cachedCodes = await app.Cache.get(cacheKey);
	return Array.isArray(cachedCodes) ? cachedCodes.map(toUpperCase) : [];
};

const appendCodesToCache = async (cacheKey, codes) => {
	if (!Array.isArray(codes) || codes.length === 0) {
		return;
	}

	const existingCodes = await getCachedCodes(cacheKey);
	const codeSet = new Set(existingCodes);

	let hasUpdates = false;
	for (const code of codes) {
		const normalized = formatCodeValue(code);
		if (!normalized) {
			continue;
		}

		if (codeSet.has(normalized)) {
			continue;
		}

		codeSet.add(normalized);
		hasUpdates = true;
	}

	if (!hasUpdates) {
		return;
	}

	await app.Cache.set({
		key: cacheKey,
		value: Array.from(codeSet)
	});
};

const fetchCodes = async (platform) => {
	const games = selectGames(platform);
	const settled = await Promise.allSettled(
		games.map(async (game) => {
			const module = require(game.modulePath);
			return await module.fetchData();
		})
	);

	return settled.reduce((acc, result, index) => {
		const game = games[index];

		if (result.status === "fulfilled" && Array.isArray(result.value)) {
			acc[game.key] = result.value;
		}
		else {
			app.Logger.warn("CodeRedeem", t `Could not load the code feed for ${game.key}; will check again on the next run.`);
		}

		return acc;
	}, {});
};

const runningGames = new Set();

const accountCacheKeyFor = (game, account) => {
	const { uid, region } = getRedemptionAccount(account);
	return `${game.cacheKey}:${region}:${uid}`;
};

const observeCharacters = async (game, accounts, catalogInitialized) => {
	const key = `${game.cacheKey}:characters`;
	const stored = await app.Cache.get(key);
	const known = new Map(Array.isArray(stored) ? stored : []);
	let changed = false;
	for (const account of accounts) {
		const { uid, region } = getRedemptionAccount(account);
		if (!uid || !region || account.redemptionRoleAvailable === false) {
			continue;
		}
		const identity = accountCacheKeyFor(game, account);
		if (known.has(identity)) {
			continue;
		}
		// The first observation cannot distinguish old accounts from newly configured ones.
		const backfill = Array.isArray(stored) && catalogInitialized
			&& !Array.isArray(await app.Cache.get(identity))
			&& !(await app.Cache.get(`${identity}:expired-login`))
			&& (await getPendingCodes(REDEMPTION_GAME_BIZ[game.platform], account)).length === 0;
		known.set(identity, backfill);
		changed = true;
	}
	if (changed && await app.Cache.set({ key, value: [...known]}) === false) {
		throw new Error("Could not save the public code character registry");
	}
	return known;
};

const checkAndRedeem = async (codes, platform) => {
	const games = selectGames(platform).filter(game => !runningGames.has(game.key));
	for (const game of games) {
		runningGames.add(game.key);
	}
	try {
		return await redeemGameCodes(codes, games);
	}
	finally {
		for (const game of games) {
			runningGames.delete(game.key);
		}
	}
};

const redeemGameCodes = async (codes, games) => {
	const success = [];
	const failed = [];
	const manual = [];

	for (const game of games) {
		const activeCatalog = Array.isArray(codes[game.key]) ? codes[game.key] : [];
		const cachedCodes = new Set(await getCachedCodes(game.cacheKey));
		const accounts = app.HoyoLab.getActiveAccounts({
			whitelist: game.platform
		});

		const characters = game.redeemable
			? await observeCharacters(game, accounts, cachedCodes.size > 0)
			: new Map();
		const incoming = new Map(activeCatalog.map(code => [formatCodeValue(code), code]).filter(([code]) => code));
		if (cachedCodes.size === 0 && incoming.size > 0) {
			await app.Cache.set({ key: game.cacheKey, value: [...incoming.keys()]});
		}
		const pendingCodes = cachedCodes.size === 0
			? []
			: [...incoming.values()]
				.filter(code => !cachedCodes.has(formatCodeValue(code)));

		if (game.redeemable === false || game.key === "tot") {
			const manualEligibleAccounts = accounts.filter(acc => acc.redeemCode !== false && (game.key !== "tot" || acc.redeemCode === undefined));
			const manualCacheKey = `${game.cacheKey}:manual`;
			const notifiedCodes = new Set(await getCachedCodes(manualCacheKey));
			if (manualEligibleAccounts.length > 0) {
				const sampleAccount = manualEligibleAccounts[0];
				const platform = app.HoyoLab.get(sampleAccount.platform ?? game.platform);
				const platformAssets = platform?.config?.assets ?? {};
				const accountAssets = sampleAccount.assets ?? {};

				for (const code of pendingCodes) {
					if (game.key === "tot" && notifiedCodes.has(formatCodeValue(code))) {
						continue;
					}
					manual.push({
						gameKey: game.key,
						gameName: sampleAccount.game?.name ?? platformAssets.game ?? game.key.toUpperCase(),
						platform: game.platform,
						assets: {
							color: accountAssets.color ?? platform?.color ?? platformAssets.color ?? 0x5865F2,
							author: accountAssets.author ?? platformAssets.author ?? "HoYoUtils",
							logo: accountAssets.logo ?? platform?.logo ?? platformAssets.logo ?? null
						},
						reason: game.manualReason,
						code
					});
				}
			}

			if (manualEligibleAccounts.length > 0 && game.key === "tot") {
				await appendCodesToCache(manualCacheKey, pendingCodes);
			}
			if (game.redeemable === false || !accounts.some(acc => acc.redeemCode === true || canRestoreRedemption(acc))) {
				await appendCodesToCache(game.cacheKey, pendingCodes);
				continue;
			}
		}

		const { redeemCodes } = require(game.modulePath);
		const gameBiz = REDEMPTION_GAME_BIZ[game.platform];
		const publicCodes = new Map(pendingCodes.map(code => [formatCodeValue(code), code]));
		const completedByAccount = [];

		for (const account of accounts) {
			if (account.redemptionRoleAvailable === false) {
				continue;
			}
			const disabled = game.key === "tot" ? account.redeemCode !== true : account.redeemCode === false;
			if (disabled && !canRestoreRedemption(account)) {
				continue;
			}

			const savedCodes = new Set(await getPendingCodes(gameBiz, account));
			const accountCacheKey = accountCacheKeyFor(game, account);
			const accountCodes = new Map(publicCodes);
			const backfill = new Set();
			if (cachedCodes.size > 0 && characters.get(accountCacheKey)) {
				for (const [normalized, code] of incoming) {
					if (!accountCodes.has(normalized) && !savedCodes.has(normalized)) {
						accountCodes.set(normalized, code);
						backfill.add(normalized);
					}
				}
			}
			for (const code of savedCodes) {
				if (!accountCodes.has(code)) {
					accountCodes.set(code, { code, rewards: []});
				}
			}
			if (accountCodes.size === 0) {
				continue;
			}

			const completedCodes = new Set(await getCachedCodes(accountCacheKey));
			completedByAccount.push(completedCodes);

			for (const [normalized, code] of accountCodes) {
				if (completedCodes.has(normalized) && !savedCodes.has(normalized)) {
					continue;
				}

				if (savedCodes.has(normalized) && !publicCodes.has(normalized)) {
					await waitForQueue(gameBiz, account);
					const stillPending = await getPendingCodes(gameBiz, account);
					if (!stillPending.includes(normalized)) {
						continue;
					}
				}

				let result;
				try {
					result = await redeemWithRefresh(account, code.code, () => redeemCodes(account, code, { persist: !backfill.has(normalized) }), { automatic: true, persist: false });
				}
				catch {
					result = { success: false, reason: "Redemption request failed; will retry on the next run." };
				}

				if (result.loginExpired) {
					for (const publicCode of publicCodes.keys()) {
						if (!completedCodes.has(publicCode)) {
							await savePendingCode(gameBiz, account, publicCode);
						}
					}
					failed.push({ account, code, loginExpired: true });
					break;
				}

				if (result.success || result.alreadyRedeemed || result.manualRequired || FINAL_REDEMPTION_ERRORS.has(result.retcode)) {
					completedCodes.add(normalized);
					await app.Cache.set({
						key: accountCacheKey,
						value: [...completedCodes]
					});
				}

				if (result.success) {
					success.push({ account, code });
				}
				else if (!result.alreadyRedeemed && !(backfill.has(normalized) && result.retcode === -2017)) {
					failed.push({
						account,
						code,
						notificationKey: `${accountCacheKey}:failed:${normalized}`,
						reason: result.reason,
						retcode: result.retcode
					});
				}
			}
		}

		if (completedByAccount.length > 0) {
			const completedCodes = pendingCodes.filter(code => completedByAccount.every(completed => completed.has(formatCodeValue(code))));
			await appendCodesToCache(game.cacheKey, completedCodes);
		}
	}

	return {
		success,
		failed,
		manual
	};
};

module.exports = {
	fetchCodes,
	checkAndRedeem,
	supportedPlatforms: GAME_CONFIG.map(game => game.platform)
};
