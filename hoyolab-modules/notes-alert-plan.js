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
		return { reached: true };
	}
	if (target > max) {
		return { reached: false };
	}
	if (pending) {
		const delay = pending.every(Number.isFinite) ? pending[target - value - 1] : NaN;
		return { reached: false, delay };
	}
	if (target === max) {
		return { reached: false, delay: remaining };
	}
	// The phase of the next realm coin is unavailable. The observed mean only plans a check.
	let delay = remaining * (target - value) / (max - value);
	if (rate) {
		const nextPoint = remaining - (max - value - 1) * rate;
		delay = nextPoint > 0 && nextPoint <= rate ? nextPoint + (target - value - 1) * rate : NaN;
	}
	return { reached: false, delay };
}

function planNotesAlerts (data, rules, fired, staminaRate, replayReached = false) {
	const deadlines = [];
	const alerts = [];
	const nextFired = {};
	let rediscover = false;
	for (const [type, conditions] of Object.entries(rules)) {
		const progress = readProgress(type, data);
		const active = [];
		const previous = new Set(fired[type]);
		const reachedNow = [];
		for (const rule of conditions) {
			const key = `${rule.unit}:${rule.value}`;
			const status = progress && getThreshold(rule, progress, type === "stamina" ? staminaRate : null);
			if (status?.reached === true) {
				if (!replayReached && previous.has(key)) {
					active.push(key);
				}
				else {
					reachedNow.push(key);
				}
				rediscover = true;
			}
			else if (Number.isFinite(status?.delay) && status.delay > 0) {
				deadlines.push(status.delay);
			}
			else {
				if (status?.reached !== false && previous.has(key)) {
					active.push(key);
				}
				rediscover = true;
			}
		}
		nextFired[type] = active;
		if (reachedNow.length > 0) {
			alerts.push({ type, ...progress, reachedNow });
		}
	}
	return { alerts, deadlines, rediscover, fired: nextFired };
}

module.exports = planNotesAlerts;
