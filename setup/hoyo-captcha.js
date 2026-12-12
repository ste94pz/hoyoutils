/* eslint-env browser */

(function () {
	const origin = window.location.origin;
	const send = (type, solution) => window.parent.postMessage({ type, solution }, origin);
	const fail = () => send("hoyo-captcha-error");

	function initialize ({ challenge, language }) {
		const { version, gt, session, riskType, newCaptcha } = challenge;
		const lang = language === "it" || language === "it-it" ? "it" : "en";
		const v4 = version === 4;
		const script = document.createElement("script");
		script.src = v4 ? "https://static.geetest.com/v4/gt4.js" : "https://static.geetest.com/static/js/gt.0.5.0.js";
		script.addEventListener("error", fail);
		script.addEventListener("load", start);
		document.head.append(script);

		function start () {
			const init = v4 ? window.initGeetest4 : window.initGeetest;
			const options = v4
				? {
					captchaId: gt,
					riskType,
					userInfo: JSON.stringify({ session_id: session }),
					apiServers: ["gcaptcha4.captchami.com"],
					product: "bind",
					language: lang
				}
				: {
					gt,
					challenge: challenge.challenge,
					new_captcha: newCaptcha,
					api_server: "api-na.geetest.com",
					https: true,
					product: "bind",
					lang
				};
			try {
				init(options, captcha => {
					captcha.onReady(() => v4 ? captcha.showCaptcha() : captcha.verify());
					captcha.onSuccess(() => send("hoyo-captcha-result", captcha.getValidate()));
					captcha.onError(fail);
				});
			}
			catch {
				fail();
			}
		}
	}

	function onMessage (event) {
		if (event.source === window.parent && event.origin === origin && event.data?.type === "hoyo-captcha") {
			window.removeEventListener("message", onMessage);
			initialize(event.data);
		}
	}

	window.addEventListener("message", onMessage);
	send("hoyo-captcha-ready");
})();
