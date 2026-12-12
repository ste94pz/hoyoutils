const { execFileSync } = require("node:child_process");
const { URL } = require("node:url");
const { t } = require("../../localization/index.js");

const DEFAULT_API_BASE = "https://api.ennead.cc/mihoyo";

let userAgent;
const getUserAgent = () => {
	if (!userAgent) {
		try {
			const hash = execFileSync("git", ["rev-parse", "--short", "HEAD"], { stdio: ["ignore", "pipe", "ignore"]}).toString().trim();
			userAgent = `HoyoLabAuto@${hash}`;
		}
		catch {
			userAgent = "HoyoLabAuto";
		}
	}
	return userAgent;
};

const fetchApiCodes = async (slug, logName, source) => {
	const configured = [app.Config.get("codeApi")].flat()
		.filter(base => typeof base === "string" && base.trim());
	const bases = configured.length > 0 ? configured : [DEFAULT_API_BASE];
	let requestFailed = false;
	for (const [index, base] of bases.entries()) {
		try {
			const url = new URL(base.trim());
			if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
				throw new Error("Invalid code API base URL");
			}
			url.pathname = `${url.pathname.replace(/\/+$/, "")}/${slug}/codes`;
			const res = await app.Got("API", {
				url: url.href,
				responseType: "json",
				throwHttpErrors: false,
				headers: { "User-Agent": getUserAgent() }
			});
			if (res.statusCode !== 200) {
				app.Logger.debug(logName, { feed: index + 1, statusCode: res.statusCode });
				continue;
			}
			const codes = res.body?.active;
			if (!Array.isArray(codes)) {
				app.Logger.debug(logName, { feed: index + 1, message: t("API returned malformed data") });
				continue;
			}
			return codes.filter(entry => typeof entry?.code === "string" && entry.code.trim())
				.map(entry => ({ code: entry.code, rewards: entry.rewards, source }));
		}
		catch {
			requestFailed = true;
			app.Logger.debug(logName, { feed: index + 1, message: t("Could not load the code feed.") });
		}
	}
	if (requestFailed) {
		throw new Error(t("Could not load the code feed."));
	}
	return [];
};

module.exports = { fetchApiCodes };
