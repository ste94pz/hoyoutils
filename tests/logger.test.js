const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { stripVTControlCharacters } = require("node:util");

const loggerPath = require.resolve("../singleton/logger.js");
const dateTime = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} /;
const probe = `
	const [loggerPath, stream] = process.argv.slice(1);
	delete process.env.JOURNAL_STREAM;
	if (stream === "stale") {
		process.env.JOURNAL_STREAM = "0:0";
	}
	else if (stream) {
		const { dev, ino } = require("node:fs").fstatSync(Number(stream), { bigint: true });
		process.env.JOURNAL_STREAM = dev + ":" + ino;
	}
	const Logger = require(loggerPath);
	const logger = new Logger();
	logger.info("Probe", "info message");
	logger.error("Probe", "error message");
	logger.winstonLogger.end();
`;

for (const stream of ["", "stale", "1", "2"]) {
	test(`logger uses timestamps according to JOURNAL_STREAM (${stream || "unset"})`, t => {
		const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "hoyoutils-logger-"));
		t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
		const result = spawnSync(process.execPath, ["-e", probe, loggerPath, stream], {
			cwd,
			encoding: "utf8"
		});
		assert.ifError(result.error);
		assert.equal(result.status, 0, result.stderr);

		const info = stripVTControlCharacters(result.stdout).trimEnd().split("\n")
			.at(-1);
		const error = stripVTControlCharacters(result.stderr).trimEnd();
		assert.equal(info.replace(dateTime, ""), "<INFO:Probe> info message");
		assert.equal(error.replace(dateTime, ""), "<ERROR:Probe> error message");
		assert.equal(dateTime.test(info), stream !== "1");
		assert.equal(dateTime.test(error), stream !== "2");

		for (const file of ["combined.log", "error.log"]) {
			const lines = fs.readFileSync(path.join(cwd, "logs", file), "utf8").trimEnd().split("\n");
			assert.match(lines.at(-1), dateTime);
			assert.match(lines.at(-1), /error message$/);
		}
	});
}
