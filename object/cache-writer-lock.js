const { mkdirSync } = require("node:fs");
const acquireFileLock = require("./file-lock.js");

module.exports = function acquireCacheWriterLock () {
	if (process.platform !== "linux") {
		return;
	}

	mkdirSync("./data", { recursive: true });
	acquireFileLock("./data/cache-writer.lock");
};
