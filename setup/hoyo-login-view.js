/* eslint-env browser */
/* global configSession, HoyoLabI18n, setLocalizedText, secretReferences */

(function () {
	const { t } = HoyoLabI18n;
	const dialog = document.getElementById("hoyo-login");
	const form = document.getElementById("hoyo-login-form");
	const fields = document.getElementById("hoyo-login-fields");
	const email = document.getElementById("hoyo-login-email");
	const status = document.getElementById("hoyo-login-status");
	const name = document.getElementById("hoyo-login-name");
	const account = document.getElementById("hoyo-login-account");
	const password = document.getElementById("hoyo-login-password");
	const code = document.getElementById("hoyo-login-code");
	const submit = document.getElementById("hoyo-login-submit");
	const frame = document.getElementById("hoyo-captcha");
	let draft;
	let attempt;
	let challenge;

	const uid = cookie => typeof cookie === "string" && /(?:^|;\s*)ltuid_v2=(\d+)(?:;|$)/u.exec(cookie)?.[1];
	const report = (message, error = false) => {
		setLocalizedText(status, message);
		status.toggleAttribute("data-error", error);
	};

	function show (step) {
		fields.hidden = step !== "start";
		fields.disabled = fields.hidden;
		email.hidden = step !== "email";
		email.disabled = email.hidden;
		submit.hidden = step === "captcha";
		submit.disabled = false;
		setLocalizedText(submit, step === "email" ? "Verify code" : "Sign in");
		frame.hidden = step !== "captcha";
		if (frame.hidden) {
			frame.removeAttribute("src");
			challenge = undefined;
		}
	}

	function cancel () {
		const id = attempt?.id;
		attempt = undefined;
		if (id) {
			void configSession.hoyoLogin({ action: "cancel", id }).catch(() => {});
		}
	}

	async function advance (action, data) {
		const current = attempt;
		submit.disabled = true;
		report("Contacting HoYoLAB…");
		try {
			const result = await configSession.hoyoLogin({ action, id: current.id, ...data });
			if (attempt !== current) {
				return;
			}
			if (result.step === "complete") {
				if (current.old && uid(current.old) !== uid(result.cookie)) {
					throw new Error("This HoYoLAB account differs from the saved cookie. Choose a new cookie name.");
				}
				draft.save(current.reference, result.cookie);
				attempt = undefined;
				dialog.close();
				return;
			}
			show(result.step);
			if (result.step === "email") {
				report(result.rejected ? "HoYoLAB did not accept the code. Try again." : "Enter the verification code sent by HoYoLAB.", result.rejected);
				code.focus();
				return;
			}
			challenge = result.challenge;
			report("Complete the HoYoLAB CAPTCHA to continue.");
			frame.src = "/hoyo-captcha.html";
		}
		catch (e) {
			if (attempt === current) {
				cancel();
				show("start");
				report(e.message, true);
				password.focus();
			}
		}
	}

	form.addEventListener("submit", event => {
		event.preventDefault();
		if (submit.disabled || submit.hidden) {
			return;
		}
		if (attempt) {
			const value = code.value;
			code.value = "";
			void advance("email", { code: value });
			return;
		}
		const cookieName = name.value.trim();
		const reference = secretReferences.cookieReference(cookieName);
		if (!cookieName) {
			report("Enter a cookie name.", true);
			return;
		}
		const old = draft.get(reference);
		if (old && !window.confirm(t("Replace this saved cookie for every game account that uses it?"))) {
			return;
		}
		attempt = { id: crypto.randomUUID(), reference, old };
		const value = password.value;
		password.value = "";
		void advance("start", { account: account.value, password: value, language: document.documentElement.lang });
	});

	window.addEventListener("message", event => {
		if (!attempt || !challenge || event.origin !== "null" || event.source !== frame.contentWindow) {
			return;
		}
		if (event.data?.type === "hoyo-captcha-ready") {
			frame.contentWindow.postMessage({ type: "hoyo-captcha", challenge, language: document.documentElement.lang }, "*");
		}
		if (event.data?.type === "hoyo-captcha-result") {
			challenge = undefined;
			void advance("captcha", { solution: event.data.solution });
		}
		if (event.data?.type === "hoyo-captcha-error") {
			cancel();
			show("start");
			report("Could not load the HoYoLAB CAPTCHA. Try signing in again.", true);
		}
	});

	document.getElementById("hoyo-login-cancel").addEventListener("click", () => dialog.close());
	dialog.addEventListener("close", () => {
		cancel();
		show("start");
		form.reset();
		draft = undefined;
	});
	window.addEventListener("pagehide", cancel);

	globalThis.openHoyoLogin = options => {
		draft = options;
		report("");
		dialog.showModal();
	};
})();
