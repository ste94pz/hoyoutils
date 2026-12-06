const { REDISCOVER_SECONDS, staminaRediscovery } = require("./notes-stamina-timing.js");

function number (value) {
	if (typeof value !== "number" && (typeof value !== "string" || !/^\d+$/u.test(value))) {
		return NaN;
	}
	const parsed = Number(value);
	return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : NaN;
}

function readMeter (current, maximum, recovery) {
	const value = number(current);
	const max = number(maximum);
	if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0) {
		return null;
	}
	const countdown = number(recovery);
	const remaining = value >= max ? 0 : (countdown > 0 ? countdown : NaN);
	return { value, max, remaining };
}

function readExpeditions (expedition) {
	if (!Array.isArray(expedition?.list)) {
		return null;
	}
	let value = 0;
	const pending = [];
	for (const entry of expedition.list) {
		switch (typeof entry?.status === "string" && entry.status.toLowerCase()) {
			case "finished":
				value++;
				break;
			case "ongoing": {
				const duration = number(entry.remaining_time);
				pending.push(duration > 0 ? duration : NaN);
				break;
			}
			default:
				return null;
		}
	}
	pending.sort((a, b) => a - b);
	const remaining = pending.length === 0 ? 0 : Math.max(...pending);
	return { value, max: expedition.list.length, remaining, pending };
}

function readProgress (type, data) {
	if (type === "expedition") {
		return readExpeditions(data.expedition);
	}
	if (type === "realmCurrency") {
		const { currentCoin, maxCoin, recoveryTime } = data.realm ?? {};
		return readMeter(currentCoin, maxCoin, recoveryTime);
	}
	const { currentStamina, maxStamina, recoveryTime } = data.stamina ?? {};
	return readMeter(currentStamina, maxStamina, recoveryTime);
}

function getThreshold (rule, progress, rate) {
	const { value, max, remaining, pending } = progress;
	if (max === 0) {
		return { reached: false };
	}
	if (rule.unit === "time") {
		if (rate && remaining === 0) {
			return { reached: false };
		}
		return {
			reached: Number.isFinite(remaining) && remaining > 0 ? remaining <= rule.value : null,
			delay: remaining - rule.value
		};
	}
	let target = rule.value;
	if (rule.unit === "percent") {
		target = Math.ceil(max * rule.value / 100);
	}
	else if (rule.unit === "maximum") {
		target = max;
	}
	if (value >= target && target <= max) {
		return { reached: true, target };
	}
	if (target > max) {
		return { reached: false };
	}
	if (pending) {
		const delay = pending.every(Number.isFinite) ? pending[target - value - 1] : NaN;
		return { reached: false, delay };
	}
	if (target === max) {
		return { reached: false, delay: remaining, target };
	}
	// The phase of the next realm coin is unavailable. The observed mean only plans a check.
	let delay = remaining * (target - value) / (max - value);
	if (rate) {
		const nextPoint = remaining - (max - value - 1) * rate;
		delay = nextPoint > 0 && nextPoint <= rate ? nextPoint + (target - value - 1) * rate : NaN;
	}
	return { reached: false, delay, target };
}

function getRediscovery (timing, progress, status) {
	if (!timing) {
		return REDISCOVER_SECONDS;
	}
	const target = status?.target;
	if (target !== undefined) {
		const gap = status.reached ? target - (progress.value - timing.minSpend) : target - progress.value;
		if (gap > 0) {
			return staminaRediscovery(timing, Math.min(gap, timing.minSpend));
		}
	}
	return staminaRediscovery(timing);
}

function planNotesAlerts (data, rules, fired, staminaTiming, replayReached = false) {
	const deadlines = [];
	const alerts = [];
	const nextFired = {};
	let rediscovery = Infinity;
	for (const [type, conditions] of Object.entries(rules)) {
		const progress = readProgress(type, data);
		const timing = type === "stamina" ? staminaTiming : undefined;
		const active = [];
		const previous = new Set(fired[type]);
		const reachedNow = [];
		for (const rule of conditions) {
			const key = `${rule.unit}:${rule.value}`;
			const status = progress && getThreshold(rule, progress, timing?.regenRate);
			if (status?.reached === true) {
				if (!replayReached && previous.has(key)) {
					active.push(key);
				}
				else {
					reachedNow.push(key);
				}
				rediscovery = Math.min(rediscovery, getRediscovery(timing, progress, status));
				if (timing && rule.unit === "time") {
					deadlines.push(progress.remaining);
				}
			}
			else if (Number.isFinite(status?.delay) && status.delay > 0) {
				deadlines.push(status.delay);
			}
			else {
				if (status?.reached !== false && previous.has(key)) {
					active.push(key);
				}
				rediscovery = Math.min(rediscovery, getRediscovery(timing, progress, status));
			}
		}
		nextFired[type] = active;
		if (reachedNow.length > 0) {
			alerts.push({ type, ...progress, reachedNow });
		}
	}
	return { alerts, deadlines, rediscovery, fired: nextFired };
}

module.exports = planNotesAlerts;
