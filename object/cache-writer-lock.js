const { mkdirSync } = require("node:fs");
const { acquireFileLock, supportsFileLock } = require("./file-lock.js");

module.exports = function acquireCacheWriterLock () {
	if (!supportsFileLock) {
		return;
	}

	mkdirSync("./data", { recursive: true });
	acquireFileLock("./data/cache-writer.lock");
};
