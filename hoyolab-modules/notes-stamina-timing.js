const staminaTiming = {
	genshin: { regenRate: 480, minSpend: 10 },
	starrail: { regenRate: 360, minSpend: 10 },
	nap: { regenRate: 360, minSpend: 20 }
};

const REDISCOVER_SECONDS = 2 * 60 * 60;
const MIN_REFRESH_SECONDS = 60;
const JITTER_SECONDS = 30;

function staminaRediscovery (timing, points = timing.minSpend) {
	// The first regeneration tick may happen immediately after a spend.
	return Math.min(REDISCOVER_SECONDS,
		Math.max(MIN_REFRESH_SECONDS + JITTER_SECONDS, (points - 1) * timing.regenRate - 1));
}

module.exports = { staminaTiming, staminaRediscovery, REDISCOVER_SECONDS, MIN_REFRESH_SECONDS, JITTER_SECONDS };
