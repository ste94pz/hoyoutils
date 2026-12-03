const { t } = require("../../localization/index.js");
const redactHttp = require("../../object/redact-http.js");
const internet = require("../../object/internet-connection.js");
const { isCookieRejectedResponse } = require("../../hoyolab-modules/cookie-authentication.js");

const recoverAuthentication = async (response, retryWithMergedOptions) => {
	const { url, headers, context, body } = response.request.options;
	if (context.skipCookieRecovery || body?.pipe || response.redirectUrls.length > 0
		|| url.protocol !== "https:" || !/\.(?:hoyolab|hoyoverse)\.com$/.test(url.hostname) || typeof headers.cookie !== "string") {
		return response;
	}

	const authenticationRejected = isCookieRejectedResponse(response)
		|| (context.expectsEventLogin && response.statusCode === 200 && response.body?.retcode === 0 && response.body.data?.is_login === false);
	if (!authenticationRejected) {
		return response;
	}

	const cookie = await app.HoyoLab?.recoverRequestCookie?.(headers.cookie);
	// Got removes this hook from the retry, so a second rejection is returned to the caller.
	return cookie ? retryWithMergedOptions({ headers: { cookie } }) : response;
};

const definition = {
	name: "Global",
	optionsType: "function",
	options: (() => {
		const retryConfig = app.Config.get("retry") ?? {};
		const retryAttempts = Number.isFinite(retryConfig.attempts) ? Math.max(0, retryConfig.attempts) : 0;
		const retryDelayMs = Number.isFinite(retryConfig.delayMs) ? Math.max(0, retryConfig.delayMs) : 1000;
		const requestTimeoutMs = Number.isFinite(retryConfig.timeoutMs) ? Math.max(0, retryConfig.timeoutMs) : 30000;

		return {
			responseType: "json",
			http2: true,
			retry: {
				limit: retryAttempts,
				calculateDelay: async ({ computedValue, error }) => {
					if (error?.name === "RetryError") {
						return computedValue;
					}
					const offline = await internet.checkFailure(error);
					return offline || computedValue === 0 ? 0 : retryDelayMs;
				}
			},
			timeout: {
				request: requestTimeoutMs
			},
			mutableDefaults: true,
			throwHttpErrors: false,
			hooks: {
				beforeRequest: [internet.beforeRequest],
				afterResponse: [recoverAuthentication],
				beforeError: [
					async (err) => {
						if (!err || err.code === internet.OFFLINE) {
							return err;
						}

						const method = err.options?.method?.toUpperCase?.() ?? "UNKNOWN";
						const endpoint = err.options?.url ? redactHttp(err.options.url.toString()) : null;
						const code = err.code ?? null;
						const responseType = err.options?.responseType ?? null;
						const timeout = err.options?.timeout ?? null;

						app.Logger.debug("GotRequest", {
							message: redactHttp(err.message),
							context: {
								code,
								responseType,
								timeout,
								url: endpoint
							}
						});

						app.Logger.error("GotRequest", t `Request failed (${method} ${endpoint ?? "UNKNOWN"}) code=${code ?? "N/A"} after ${retryAttempts} retries`);

						return err;
					}
				]
			}
		};
	}),
	parent: null
};

module.exports = definition;
