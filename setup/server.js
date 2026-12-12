const { createHash, randomBytes, timingSafeEqual } = require("node:crypto");
const { createServer } = require("node:http");
const { readFileSync, readdirSync } = require("node:fs");
const { resolve } = require("node:path");
const { configFiles, fileLimit } = require("../object/config-editor.js");
const calculateNotesImpact = require("./notes-impact.js");
const createHoyoLogin = require("./hoyo-login.js");
const { validateRuntime } = require("../object/runtime-config.js");

const host = "127.0.0.1";
const loginPath = "/api/config/hoyo-login";
const captchaPage = "/hoyo-captcha.html";
const captchaHosts = "https://*.geetest.com https://*.geetest.net https://*.captchami.com";

async function readBody (request, limit = 12 * fileLimit + 4096) {
	const chunks = [];
	let size = 0;
	for await (const chunk of request) {
		size += chunk.length;
		if (size > limit) {
			throw new Error("The request exceeds the editor size limit.");
		}
		chunks.push(chunk);
	}
	return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function createConfigurator (path, { passportRequest } = {}) {
	const files = configFiles(path);
	const login = createHoyoLogin(passportRequest);
	const token = randomBytes(32).toString("base64url");
	const pages = new Map([
		["/", ["setup/guided.html", "text/html"]],
		["/editor", ["setup/editor.html", "text/html"]],
		["/editor.css", ["setup/editor.css", "text/css"]],
		["/editor.js", ["setup/editor.js", "application/javascript"]],
		["/config-session.js", ["setup/config-session.js", "application/javascript"]],
		["/notes-impact-view.js", ["setup/notes-impact-view.js", "application/javascript"]],
		["/guided.js", ["setup/guided.js", "application/javascript"]],
		["/guided-fields.js", ["setup/guided-fields.js", "application/javascript"]],
		["/hoyo-login-view.js", ["setup/hoyo-login-view.js", "application/javascript"]],
		[captchaPage, ["setup/hoyo-captcha.html", "text/html"]],
		["/hoyo-captcha.js", ["setup/hoyo-captcha.js", "application/javascript"]],
		["/secret-references.js", ["object/secret-references.js", "application/javascript"]],
		["/guided.css", ["setup/guided.css", "text/css"]],
		["/setup/config/index.html", ["setup/config/index.html", "text/html"]],
		["/setup/config/catalogs.js", ["setup/config/catalogs.js", "application/javascript"]],
		["/setup/config/localization.js", ["setup/config/localization.js", "application/javascript"]],
		["/vendor/json5.js", ["node_modules/json5/dist/index.min.js", "application/javascript"]]
	]);
	for (const name of readdirSync(resolve(__dirname, "../localization"))) {
		if (/^[a-z0-9-]+\.js$/i.test(name)) {
			pages.set(`/localization/${name}`, [`localization/${name}`, "application/javascript"]);
		}
	}
	const guide = readFileSync(resolve(__dirname, "config/index.html"), "utf8");
	const inline = guide.match(/<script>([\s\S]*?)<\/script>/u)[1];
	const digest = createHash("sha256").update(inline.replaceAll("\r\n", "\n")).digest("base64");
	const credentials = Buffer.from(`Bearer ${token}`);

	const server = createServer({ headersTimeout: 10_000, requestTimeout: 20_000 }, (request, response) => {
		void respond(request, response).catch(() => {
			if (!response.headersSent) {
				response.writeHead(500).end();
			}
			else {
				response.destroy();
			}
		});
	});
	server.on("close", login.close);

	async function respond (request, response) {
		const address = `${host}:${server.address().port}`;
		const origin = `http://${address}`;
		response.setHeader("Cache-Control", "no-store");
		response.setHeader("Referrer-Policy", "no-referrer");
		response.setHeader("X-Content-Type-Options", "nosniff");
		response.setHeader("Content-Security-Policy", request.url === captchaPage
			? `sandbox allow-scripts; default-src 'none'; script-src ${origin}/hoyo-captcha.js ${captchaHosts}; connect-src ${captchaHosts}; style-src 'unsafe-inline' ${captchaHosts}; img-src data: blob: ${captchaHosts}; font-src ${captchaHosts}; media-src ${captchaHosts}; form-action 'none'; base-uri 'none'; frame-ancestors 'self'`
			: `default-src 'none'; script-src 'self' 'sha256-${digest}'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-src ${origin}${captchaPage}; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`);
		const end = (status, value) => {
			response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", Connection: "close" })
				.end(JSON.stringify(value));
			request.resume();
		};
		if (request.headers.host !== address || (request.headers.origin && request.headers.origin !== origin)) {
			return end(403, { error: "Open the local URL printed by the configurator." });
		}
		if (request.url !== "/api/config" && request.url !== "/api/config/template" && request.url !== "/api/config/notes-impact" && request.url !== loginPath) {
			const asset = pages.get(request.url);
			if (request.method !== "GET" || !asset) {
				return end(404, { error: "Page unavailable." });
			}
			const [file, type] = asset;
			const body = readFileSync(resolve(__dirname, "..", file));
			response.writeHead(200, { "Content-Type": `${type}; charset=utf-8` }).end(body);
			return;
		}

		const authorization = Buffer.from(request.headers.authorization ?? "");
		if (authorization.length !== credentials.length || !timingSafeEqual(authorization, credentials)) {
			return end(401, { error: "Open the access link printed by npm run setup." });
		}

		try {
			if (request.url === loginPath) {
				if (request.method !== "POST") {
					return end(405, { error: "Use POST." });
				}
				if (request.headers.origin !== origin || request.headers["content-type"] !== "application/json") {
					return end(403, { error: "Open the local URL printed by the configurator." });
				}
				const result = await login.run(await readBody(request, 32_768));
				return end(result.error ? 400 : 200, result);
			}
			if (request.url === "/api/config/template") {
				if (request.method !== "GET") {
					return end(405, { error: "Use GET." });
				}
				return end(200, { config: readFileSync(resolve(__dirname, "../default.config.json5"), "utf8") });
			}
			if (request.url === "/api/config/notes-impact") {
				if (request.method !== "POST") {
					return end(405, { error: "Use POST." });
				}
				if (request.headers.origin !== origin || request.headers["content-type"] !== "application/json") {
					return end(403, { error: "Open the local URL printed by the configurator." });
				}
				try {
					return end(200, calculateNotesImpact(await readBody(request)));
				}
				catch (e) {
					const error = e.code === "ERR_NOTES_THRESHOLD_TIME"
						? e.message
						: "Check the Notes thresholds and schedule settings to see their impact.";
					return end(400, { error });
				}
			}
			if (request.method === "GET") {
				return end(200, files.load(validateRuntime));
			}
			if (request.method !== "PUT") {
				return end(405, { error: "Use GET or PUT." });
			}
			if (request.headers.origin !== origin || request.headers["content-type"] !== "application/json") {
				return end(403, { error: "Save from the local configurator page." });
			}
			const draft = await readBody(request);
			return end(200, files.save(draft, validateRuntime));
		}
		catch (e) {
			if (e.status === 409) {
				return end(409, { error: e.message });
			}
			if (["ERR_NOTES_THRESHOLD_TIME", "ERR_DUPLICATE_NOTES_CHARACTER"].includes(e.code)) {
				return end(400, { error: e.message });
			}
			if (e.code || e instanceof SyntaxError || e instanceof TypeError) {
				return end(400, { error: "Could not read or save the files. Check directory permissions and the configuration format." });
			}
			return end(400, { error: e.message });
		}
	}

	return { server, token };
}

if (require.main === module) {
	const port = Number(process.env.SETUP_PORT || 0);
	const path = resolve(process.env.CONFIG_PATH || "./config.json5");
	const { server, token } = createConfigurator(path);
	server.once("error", () => {
		console.error("Could not start the local configurator. Check SETUP_PORT.");
		process.exitCode = 1;
	});
	server.listen(port, host, () => {
		const url = `http://${host}:${server.address().port}/#${token}`;
		const link = process.stdout.isTTY ? `\u001b]8;;${url}\u001b\\${url}\u001b]8;;\u001b\\` : url;
		console.log(`Configuration file: ${JSON.stringify(path)}\nOpen the HoYoUtils configurator in your browser:\n${link}\nPress Ctrl+C to close it.`);
	});
}

module.exports = { createConfigurator };
