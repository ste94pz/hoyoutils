const tls = require("node:tls");
const { setTimeout: sleep } = require("node:timers/promises");
const { t } = require("../localization/index.js");

const OFFLINE = "ERR_INTERNET_OFFLINE";
const PROBE_INTERVAL = 30000;
const PROBE_TIMEOUT = 3000;
const PROBE_HOSTS = ["sg-public-api.hoyolab.com", "api.telegram.org"];
const networkErrors = new Set([
	"EAI_AGAIN",
	"ENOTFOUND",
	"ENETUNREACH",
	"ENETDOWN",
	"EHOSTUNREACH",
	"ETIMEDOUT",
	"ECONNRESET",
	"ECONNREFUSED",
	"EPIPE"
]);

const usesInternetCheck = host => host === "api.telegram.org"
	|| host === "api.ennead.cc"
	|| Boolean(host?.endsWith(".hoyolab.com") || host?.endsWith(".hoyoverse.com"));

const probeHost = host => new Promise(resolve => {
	const socket = tls.connect({ host, port: 443, servername: host, rejectUnauthorized: true });
	const finish = reachable => {
		clearTimeout(timer);
		socket.destroy();
		resolve(reachable);
	};
	const timer = setTimeout(() => finish(false), PROBE_TIMEOUT);
	socket.once("error", () => finish(false));
	socket.once("secureConnect", () => finish(true));
});

const probeInternet = async () => {
	const results = await Promise.all(PROBE_HOSTS.map(probeHost));
	return results.some(Boolean);
};

const createInternetConnection = ({
	probe = probeInternet,
	pause = () => sleep(PROBE_INTERVAL),
	logger = () => app.Logger
} = {}) => {
	let checking;
	let recovery;

	const recover = async () => {
		do {
			await pause();
		} while (!await probe());
		recovery = undefined;
		logger().info("Network", t("Internet connection restored. Resuming scheduled requests"));
	};

	return {
		checkFailure (error) {
			if (!error || error.response || !networkErrors.has(error.code) || !usesInternetCheck(error.options?.url?.hostname)) {
				return false;
			}
			if (recovery) {
				return true;
			}
			checking ??= probe().then(reachable => {
				if (!reachable) {
					logger().warn("Network", t("Internet connectivity check failed. Postponing scheduled requests"));
					recovery = recover();
				}
				return !reachable;
			}).finally(() => {
				checking = undefined;
			});
			return checking;
		},

		waitForRecovery () {
			return recovery ?? checking?.then(() => recovery);
		},

		beforeRequest ({ url }) {
			if (recovery && usesInternetCheck(url?.hostname)) {
				const error = new Error(t("Internet connection unavailable"));
				error.code = OFFLINE;
				throw error;
			}
		}
	};
};

module.exports = { ...createInternetConnection(), createInternetConnection, OFFLINE };
