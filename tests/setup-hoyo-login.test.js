const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { existsSync, mkdtempSync, rmSync, readFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const JSON5 = require("json5");
const createHoyoLogin = require("../setup/hoyo-login.js");
const { createConfigurator } = require("../setup/server.js");

const signedIn = { user_info: { aid: "123", mid: "test-mid" }, token: { token: "test-stoken" } };
const tokens = [{ token_type: 2, token: "test-ltoken" }, { token_type: 4, token: "test-cookie-token" }];
const credentials = { action: "start", account: "demo@example.invalid", password: "example-password", language: "it-it" };
const ok = data => Response.json({ retcode: 0, data });

function scenario (replies) {
	const requests = [];
	const request = async (url, options) => {
		requests.push({ url: new URL(url), ...options });
		assert.ok(replies.length, "Unexpected Passport request");
		return replies.shift();
	};
	return { request, requests };
}

test("login endpoint is local and authorized, and cookie is saved only via the revision-checked config draft", async t => {
	const directory = mkdtempSync(join(tmpdir(), "hoyoutils-login-"));
	const configPath = join(directory, "config.json5");
	const secretsPath = join(directory, "secrets.json5");
	const { request, requests } = scenario([ok(signedIn), ok({ tokens })]);
	const { server, token } = createConfigurator(configPath, { passportRequest: request });
	t.after(async () => {
		await new Promise(resolve => server.close(resolve));
		rmSync(directory, { recursive: true, force: true });
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const origin = `http://127.0.0.1:${server.address().port}`;
	const login = `${origin}/api/config/hoyo-login`;
	const authorization = `Bearer ${token}`;
	const start = { ...credentials, id: randomUUID() };
	const send = (payload, headers = {}, url = login, method = "POST") => fetch(url, {
		method,
		headers: { Origin: origin, "Content-Type": "application/json", Authorization: authorization, ...headers },
		body: JSON.stringify(payload)
	});
	assert.equal((await send(start, { Authorization: "" })).status, 401);
	assert.equal((await send(start, { Origin: "" })).status, 403);
	assert.equal((await send(start, { Origin: "https://example.invalid" })).status, 403);
	assert.equal((await send(start, { "Content-Type": "text/plain" })).status, 403);
	assert.equal(requests.length, 0);

	const captcha = await fetch(`${origin}/hoyo-captcha.html`);
	const policy = captcha.headers.get("content-security-policy");
	assert.match(policy, /^sandbox allow-scripts;/u);
	assert.doesNotMatch(policy, /allow-same-origin/u);
	assert.match(policy, /frame-ancestors 'self'/u);

	const response = await send(start);
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("cache-control"), "no-store");
	const { step, cookie } = await response.json();
	assert.equal(step, "complete");
	assert.equal(cookie, "stoken=test-stoken; ltoken_v2=test-ltoken; ltuid_v2=123; ltmid_v2=test-mid; cookie_token_v2=test-cookie-token; account_id_v2=123; account_mid_v2=test-mid");
	assert.equal(existsSync(secretsPath), false);
	assert.equal(existsSync(configPath), false);
	const [loginRequest, refresh] = requests;
	assert.equal(loginRequest.url.href, "https://sg-public-api.hoyoverse.com/account/ma-passport/api/appLoginByPassword");
	for (const ciphertext of Object.values(JSON.parse(loginRequest.body))) {
		assert.equal(Buffer.from(ciphertext, "base64").length, 256);
	}
	assert.doesNotMatch(loginRequest.body, /example/u);
	assert.equal(loginRequest.redirect, "error");
	assert.equal(refresh.url.pathname, "/account/ma-passport/token/getBySToken");
	assert.equal(refresh.headers.Cookie, "stoken=test-stoken; mid=test-mid");
	assert.equal(refresh.headers["x-rpc-language"], "it-it");
	assert.deepEqual(JSON.parse(refresh.body), { dst_token_types: [2, 4]});

	const current = await (await fetch(`${origin}/api/config`, { headers: { Authorization: authorization } })).json();
	const reference = "@secret:cookie.main";
	const config = {
		accounts: [{ type: "genshin", id: 1, active: false, data: [{ cookie: reference }]}],
		platforms: [{ type: "gotify", id: 1, active: false }]
	};
	const draft = {
		revision: current.revision,
		config: JSON.stringify(config),
		secrets: JSON.stringify({ [reference]: cookie })
	};
	const result = await send(draft, {}, `${origin}/api/config`, "PUT");
	assert.equal(result.status, 200, await result.text());
	assert.equal((await send(draft, {}, `${origin}/api/config`, "PUT")).status, 409);
	const savedCookie = JSON5.parse(readFileSync(secretsPath, "utf8"))[reference];
	assert.equal(savedCookie.split("; _MHYUUID=")[0], cookie);
	assert.match(savedCookie.split("; _MHYUUID=")[1], /^[0-9a-f-]{36}$/u);
	assert.equal(JSON5.parse(readFileSync(configPath, "utf8")).accounts[0].data[0].cookie, reference);
	assert.doesNotMatch(readFileSync(configPath, "utf8"), /test-stoken/u);
});

const captchaCases = [
	{
		version: 3,
		data: { gt: "test-v3", challenge: "test-challenge", new_captcha: 1 },
		challenge: { version: 3, gt: "test-v3", challenge: "test-challenge", newCaptcha: true },
		solution: { geetest_challenge: "challenge", geetest_validate: "validate", geetest_seccode: "seccode" }
	},
	{
		version: 4,
		data: { gt: "test-v4", risk_type: "slide", use_v4: true },
		challenge: { version: 4, gt: "test-v4", session: "test-app", riskType: "slide" },
		solution: { captcha_id: "test-v4", lot_number: "lot", pass_token: "pass", gen_time: "1", captcha_output: "output" }
	}
];

for (const { version, data, challenge, solution } of captchaCases) {
	test(`CAPTCHA v${version} and email verification reuse the login session without resending the code`, async () => {
		const ticket = { risk_ticket: "test-risk", verify_str: JSON.stringify({ ticket: "test-action", verify_type: "email" }) };
		const { request, requests } = scenario([
			Response.json({ retcode: -3101 }, {
				headers: { "x-rpc-aigis": JSON.stringify({ session_id: "test-app", data: JSON.stringify(data) }) }
			}),
			Response.json({ retcode: -3239 }, { headers: { "x-rpc-verify": JSON.stringify(ticket) } }),
			Response.json({ retcode: -1 }),
			ok(),
			ok(signedIn),
			ok({ tokens })
		]);
		const login = createHoyoLogin(request);
		const id = randomUUID();
		const run = (action, data) => login.run({ id, action, ...data });

		assert.deepEqual(await login.run({ ...credentials, id }), { step: "captcha", challenge });
		assert.match((await login.run({ ...credentials, id: randomUUID() })).error, /in progress/u);
		assert.deepEqual(await run("captcha", { solution }), { step: "email" });
		assert.equal(requests.length, 2, "The action ticket must open the code prompt without an email resend request");
		assert.deepEqual(await run("email", { code: "111111" }), { step: "email", rejected: true });
		assert.equal((await run("email", { code: "222222" })).step, "complete");

		const [first, appCaptcha, rejected, verified, finish] = requests;
		assert.equal(first.headers["x-rpc-device_id"], finish.headers["x-rpc-device_id"]);
		const [session, encoded] = appCaptcha.headers["x-rpc-aigis"].split(";");
		assert.equal(session, "test-app");
		assert.deepEqual(JSON.parse(Buffer.from(encoded, "base64").toString()), solution);
		assert.deepEqual(JSON.parse(finish.headers["x-rpc-verify"]), ticket);
		for (const attempt of [rejected, verified]) {
			assert.equal(attempt.url.pathname, "/account/ma-verifier/api/verifyActionTicketPartly");
			assert.equal(JSON.parse(attempt.body).action_ticket, "test-action");
		}
		assert.equal(JSON.parse(verified.body).email_captcha, "222222");
		assert.match((await run("email", { code: "222222" })).error, /expired/u);
	});
}

test("failed, partial and cancelled attempts expose no upstream details and release the login slot", async () => {
	const { request, requests } = scenario([
		Response.json({ retcode: -1, message: "private-server-response" }),
		ok({ ...signedIn, token: { token: "injected;cookie=wrong" } }),
		ok(signedIn),
		ok({ tokens: [tokens[0]]}),
		Response.json({ retcode: -3101 }, {
			headers: { "x-rpc-aigis": JSON.stringify({ session_id: "test-aigis", data: { gt: "test-v3", challenge: "challenge" } }) }
		})
	]);
	const login = createHoyoLogin(request);
	for (let index = 0; index < 3; index++) {
		const result = await login.run({ ...credentials, id: randomUUID() });
		assert.deepEqual(result, { error: "HoYoLAB login failed. Check your credentials and try again." });
	}
	const id = randomUUID();
	assert.equal((await login.run({ ...credentials, id })).step, "captcha");
	assert.equal((await login.run({ action: "cancel", id })).step, "cancelled");
	assert.equal(requests.at(-1).signal.aborted, true);
	assert.match((await login.run({ action: "captcha", id })).error, /expired/u);
	assert.equal(requests.length, 5);
});
