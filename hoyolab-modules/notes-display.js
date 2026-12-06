const { t } = require("../localization/index.js");

function progress (current, max, round = value => value) {
	return !Number.isFinite(Number(current ?? NaN)) || !Number.isFinite(Number(max ?? NaN)) ? t("Not available") : `${round(current)}/${max}`;
}

function countdown (seconds) {
	return !Number.isFinite(Number(seconds ?? NaN)) ? t("Not available") : app.Utils.formatTime(seconds);
}

module.exports = { progress, countdown };
