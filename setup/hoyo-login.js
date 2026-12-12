const { constants, publicEncrypt, randomBytes } = require("node:crypto");
const { APP_VERSION } = require("../gots/hoyolab-contexts/constants.js");
const { passportRefreshPath, passportTokenBody, readPassportTokens, signPassportBody } = require("../hoyolab-modules/passport-request.js");

const passportOrigin = "https://sg-public-api.hoyoverse.com";
// HoYoverse's public credential encryption key used by the overseas app login.
const publicKey = `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA4PMS2JVMwBsOIrYWRluY
wEiFZL7Aphtm9z5Eu/anzJ09nB00uhW+ScrDWFECPwpQto/GlOJYCUwVM/raQpAj
/xvcjK5tNVzzK94mhk+j9RiQ+aWHaTXmOgurhxSp3YbwlRDvOgcq5yPiTz0+kSeK
ZJcGeJ95bvJ+hJ/UMP0Zx2qB5PElZmiKvfiNqVUk8A8oxLJdBB5eCpqWV6CUqDKQ
KSQP4sM0mZvQ1Sr4UcACVcYgYnCbTZMWhJTWkrNXqI8TMomekgny3y+d6NX/cFa6
6jozFIF4HCX5aW8bp8C8vq2tFvFbleQ/Q3CU56EWWKMrOcpmFtRmC18s9biZBVR/
8QIDAQAB
-----END PUBLIC KEY-----`;
const appHeaders = { "x-rpc-app_id": "c9oqaq3s3gu8", "x-rpc-client_type": "2" };
const lifetime = 5 * 60_000;
const failed = "HoYoLAB login failed. Check your credentials and try again.";
const expired = "The HoYoLAB login has expired. Start a new login.";
const cookieValue = value => typeof value === "string" && /^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]+$/u.test(value);

function encrypt (value) {
	return publicEncrypt({ key: publicKey, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(value)).toString("base64");
}

function readHeader (value) {
	return typeof value === "string" ? JSON.parse(value) : value;
}

function createHoyoLogin (request = fetch) {
	// Keep the device identity consistent through retries within this setup process.
	const deviceId = randomBytes(8).toString("hex");
	let active;

	function clear (flow) {
		clearTimeout(flow.timer);
		flow.controller.abort();
		if (active === flow) {
			active = undefined;
		}
	}

	async function post (flow, path, body, headers = {}) {
		const response = await request(passportOrigin + path, {
			method: "POST",
			headers: { ...appHeaders, "Content-Type": "application/json", Accept: "application/json", ...headers },
			body,
			redirect: "error",
			signal: AbortSignal.any([flow.controller.signal, AbortSignal.timeout(15_000)])
		});
		if (!response.ok) {
			throw new Error();
		}
		return { data: await response.json(), headers: response.headers };
	}

	function captcha (flow, headers) {
		const { session_id: session, data } = readHeader(headers.get("x-rpc-aigis"));
		const { gt, challenge, new_captcha: newCaptcha, risk_type: riskType, use_v4: v4 } = readHeader(data);
		const version = v4 === true || v4 === 1 ? 4 : 3;
		if (!cookieValue(session) || !cookieValue(gt) || !cookieValue(version === 4 ? riskType : challenge)) {
			throw new Error();
		}
		flow.next = { type: "captcha", session, version };
		return {
			step: "captcha",
			challenge: version === 4 ? { version, gt, session, riskType } : { version, gt, challenge, newCaptcha: Boolean(newCaptcha) }
		};
	}

	async function verifyEmail (flow, code) {
		const body = JSON.stringify({
			action_type: "verify_for_component",
			action_ticket: flow.ticket.verify_str.ticket,
			email_captcha: code,
			verify_method: 2
		});
		const { data } = await post(flow, "/account/ma-verifier/api/verifyActionTicketPartly", body);
		if (data.retcode !== 0) {
			flow.next = { type: "email" };
			return { step: "email", rejected: true };
		}
		return await login(flow);
	}

	async function login (flow, aigis) {
		const ticket = flow.ticket;
		const { data, headers } = await post(flow, "/account/ma-passport/api/appLoginByPassword", flow.body, {
			ds: signPassportBody(flow.body),
			"x-rpc-device_id": deviceId,
			"x-rpc-device_name": "HoYoUtils",
			"x-rpc-app_version": "4.8.0",
			"x-rpc-sdk_version": "2.2.0",
			"x-rpc-aigis_v4": "true",
			...(aigis && { "x-rpc-aigis": aigis }),
			...(ticket && { "x-rpc-verify": JSON.stringify({ ...ticket, verify_str: JSON.stringify(ticket.verify_str) }) })
		});
		if (data.retcode === -3101) {
			return captcha(flow, headers);
		}
		if (data.retcode === -3239 && !ticket) {
			const { risk_ticket, verify_str } = readHeader(headers.get("x-rpc-verify"));
			const strategy = readHeader(verify_str);
			if (!cookieValue(risk_ticket) || !cookieValue(strategy?.ticket) || typeof strategy.verify_type !== "string") {
				throw new Error();
			}
			flow.ticket = { risk_ticket, verify_str: strategy };
			// Passport sends the first code when it issues the verification ticket.
			flow.next = { type: "email" };
			return { step: "email" };
		}
		if (data.retcode !== 0) {
			throw new Error();
		}
		delete flow.body;
		delete flow.ticket;
		const stoken = data.data?.token?.token;
		const { aid, mid } = data.data?.user_info ?? {};
		if (!cookieValue(stoken) || !cookieValue(mid) || !/^\d+$/u.test(String(aid))
			|| (typeof aid === "number" && !Number.isSafeInteger(aid))) {
			throw new Error();
		}
		const { data: renewed } = await post(flow, passportRefreshPath, passportTokenBody, {
			Cookie: `stoken=${stoken}; mid=${mid}`,
			ds: signPassportBody(passportTokenBody),
			"User-Agent": "okhttp/4.12.0",
			"x-rpc-game_biz": "bbs_oversea",
			"x-rpc-package_name": "com.mihoyo.hoyolab",
			"x-rpc-sdk_version": "2.3.0",
			"x-rpc-app_version": APP_VERSION,
			"x-rpc-language": flow.language
		});
		const { ltoken_v2, cookie_token_v2 } = readPassportTokens(renewed) ?? {};
		if (!cookieValue(ltoken_v2) || !cookieValue(cookie_token_v2)) {
			throw new Error();
		}
		const values = { stoken, ltoken_v2, ltuid_v2: aid, ltmid_v2: mid, cookie_token_v2, account_id_v2: aid, account_mid_v2: mid };
		return { step: "complete", cookie: Object.entries(values).map(([key, value]) => `${key}=${value}`).join("; ") };
	}

	return {
		close: () => active && clear(active),
		async run (input) {
			const { action, id, account, password, code, solution, language } = input ?? {};
			if (typeof id !== "string" || !/^[a-f0-9-]{36}$/u.test(id)) {
				return { error: expired };
			}
			if (action === "cancel") {
				if (active?.id === id) {
					clear(active);
				}
				return { step: "cancelled" };
			}
			let flow = active;
			if (action === "start") {
				if (flow) {
					return { error: "Another HoYoLAB login is in progress." };
				}
				if (typeof account !== "string" || !account.trim() || Buffer.byteLength(account.trim()) > 245
					|| typeof password !== "string" || !password || Buffer.byteLength(password) > 245) {
					return { error: "Enter a valid HoYoLAB account and password." };
				}
				flow = { id, controller: new AbortController(), language: typeof language === "string" && /^[a-z]{2}-[a-z]{2}$/iu.test(language) ? language : "en-us" };
				active = flow;
				flow.timer = setTimeout(() => clear(flow), lifetime);
				flow.timer.unref();
			}
			if (!flow || flow.id !== id || flow.busy) {
				return { error: expired };
			}
			flow.busy = true;
			const next = flow.next;
			flow.next = undefined;
			try {
				let result;
				if (action === "start") {
					flow.body = JSON.stringify({ account: encrypt(account.trim()), password: encrypt(password) });
					result = await login(flow);
				}
				else if (action === "email" && next?.type === "email" && typeof code === "string" && /^\d{6}$/u.test(code)) {
					result = await verifyEmail(flow, code);
				}
				else if (action === "captcha" && next?.type === "captcha") {
					const keys = next.version === 4
						? ["captcha_id", "lot_number", "pass_token", "gen_time", "captcha_output"]
						: ["geetest_challenge", "geetest_validate", "geetest_seccode"];
					if (!keys.every(key => typeof solution?.[key] === "string" && solution[key].length > 0 && solution[key].length <= 4096)) {
						throw new Error();
					}
					const payload = Object.fromEntries(keys.map(key => [key, solution[key]]));
					result = await login(flow, `${next.session};${Buffer.from(JSON.stringify(payload)).toString("base64")}`);
				}
				if (flow.controller.signal.aborted) {
					return { error: expired };
				}
				if (result?.step === "complete") {
					clear(flow);
				}
				return result ?? { error: expired };
			}
			catch {
				clear(flow);
				return { error: failed };
			}
			finally {
				flow.busy = false;
				if (!flow.next && active === flow) {
					clear(flow);
				}
			}
		}
	};
}

module.exports = createHoyoLogin;
