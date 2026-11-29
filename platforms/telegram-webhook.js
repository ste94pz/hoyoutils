const { createServer } = require("node:http");
const { timingSafeEqual } = require("node:crypto");
const { t } = require("../localization/index.js");

const path = "/telegram/webhook";
const maxBodyBytes = 256 * 1024;
const maxPending = 64;
const maxSeen = 4096;
const seenLifetime = 24 * 60 * 60 * 1000;

module.exports = class TelegramWebhook {
	#server;
	#start;
	#secret;
	#authorize;
	#dispatch;
	#tail = Promise.resolve();
	#pending = 0;
	#seen = new Map();
	#closed = false;
	#paused = false;

	constructor (secretToken, { authorize, dispatch }) {
		if (typeof secretToken !== "string" || secretToken.length < 1 || secretToken.length > 256 || /[^a-zA-Z0-9_-]/.test(secretToken)) {
			throw new Error(t("Invalid Telegram webhook secret token"));
		}
		this.#secret = Buffer.from(secretToken);
		this.#authorize = authorize;
		this.#dispatch = dispatch;
		this.#server = createServer({
			headersTimeout: 10_000,
			requestTimeout: 10_000,
			connectionsCheckingInterval: 1000
		}, (request, response) => this.#receive(request, response));
	}

	connect (host, port) {
		this.#start ??= new Promise((resolve, reject) => {
			this.#server.once("error", reject);
			this.#server.once("close", resolve);
			this.#server.listen(port, host, () => {
				this.#server.removeListener("error", reject);
				if (this.#server.listenerCount("error") === 0) {
					this.#server.on("error", () => app.Logger.error("Telegram", t("Telegram webhook listener failed")));
				}
				resolve(this.#server.address());
			});
		});
		return this.#start;
	}

	pause () {
		this.#paused = true;
		return this.#tail;
	}

	resume () {
		this.#paused = false;
	}

	disconnect () {
		return new Promise(resolve => {
			this.#server.close(() => {
				this.#start = undefined;
				resolve();
			});
			this.#server.closeAllConnections();
		});
	}

	destroy () {
		this.#closed = true;
		this.#seen.clear();
		return this.disconnect();
	}

	#receive (request, response) {
		const reject = (status, headers) => {
			response.writeHead(status, { connection: "close", ...headers }).end();
			request.resume();
		};
		if (request.url !== path) {
			return reject(404);
		}
		if (request.method !== "POST") {
			return reject(405, { allow: "POST" });
		}

		const secret = Buffer.from(request.headers["x-telegram-bot-api-secret-token"] ?? "");
		if (secret.length !== this.#secret.length || !timingSafeEqual(secret, this.#secret)) {
			return reject(403);
		}
		const contentType = request.headers["content-type"]?.split(";")[0].trim().toLowerCase();
		if (contentType !== "application/json") {
			return reject(415);
		}
		if (Number(request.headers["content-length"]) > maxBodyBytes) {
			return reject(413);
		}

		const chunks = [];
		let size = 0;
		request.on("error", () => response.destroy());
		request.on("data", chunk => {
			size += chunk.length;
			if (size > maxBodyBytes) {
				chunks.length = 0;
				if (!response.writableEnded) {
					reject(413);
				}
				return;
			}
			chunks.push(chunk);
		});
		request.on("end", () => {
			if (response.writableEnded) {
				return;
			}
			let update;
			try {
				update = JSON.parse(Buffer.concat(chunks).toString("utf8"));
			}
			catch {
				return reject(400);
			}
			if (!Number.isSafeInteger(update?.update_id) || update.update_id <= 0) {
				return reject(400);
			}
			const authorized = this.#paused ? undefined : this.#authorize(update);
			response.writeHead(authorized === undefined ? 503 : (authorized ? this.#enqueue(update) : 204)).end();
		});
	}

	#enqueue (update) {
		if (this.#closed) {
			return 503;
		}
		const now = Date.now();
		for (const [id, expiresAt] of this.#seen) {
			if (expiresAt > now) {
				break;
			}
			this.#seen.delete(id);
		}
		if (this.#seen.has(update.update_id)) {
			return 204;
		}
		if (this.#pending >= maxPending) {
			return 503;
		}
		if (this.#seen.size >= maxSeen) {
			this.#seen.delete(this.#seen.keys().next().value);
		}
		this.#seen.set(update.update_id, now + seenLifetime);
		this.#pending++;
		this.#tail = this.#tail.then(() => {
			if (!this.#closed) {
				return this.#dispatch(update);
			}
		}).catch(() => {
			app.Logger.error("Telegram", t("Telegram webhook update handling failed"));
		}).finally(() => {
			this.#pending--;
		});
		return 204;
	}
};
