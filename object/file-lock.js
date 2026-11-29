const { spawnSync } = require("node:child_process");
const { closeSync, constants, fstatSync, lstatSync, openSync } = require("node:fs");

const windows = process.platform === "win32";
const macOS = process.platform === "darwin";
const linux = process.platform === "linux";
const supportsFileLock = linux || macOS || windows;
// libuv's UV_FS_O_EXLOCK opts out of Win32 file sharing. Node may not export it.
const windowsExclusive = constants.O_EXLOCK ?? 0x10000000;
// Darwin's O_EXLOCK acquires an advisory lock as part of open(2).
const macOSExclusive = macOS ? (constants.O_EXLOCK ?? 0x20) : 0;
const statOptions = { bigint: true };

function assertRegularLock (stat) {
	if (!stat.isFile() || stat.nlink !== 1n) {
		throw new Error("Invalid writer lock file");
	}
}

function lockWithFlock (fd) {
	// The lock stays with the inherited open file description after flock exits.
	const result = spawnSync("flock", ["-n", "3"], {
		stdio: ["ignore", "ignore", "inherit", fd],
		timeout: 5000
	});
	if (result.error) {
		throw result.error;
	}
	if (result.status !== 0) {
		throw new Error(`flock exited with ${result.status ?? result.signal}`);
	}
}

function verifyExclusiveOpen (path) {
	let probe;
	try {
		probe = openSync(path, "r");
	}
	catch (e) {
		if (e.code === "EBUSY") {
			return;
		}
		throw e;
	}
	// Fail closed if a Node/libuv build silently ignores the exclusive flag.
	closeSync(probe);
	throw new Error("Windows did not grant exclusive access to the writer lock");
}

function acquireFileLock (path) {
	if (windows) {
		// Windows lacks O_NOFOLLOW. Check the final path before and after open.
		const existing = lstatSync(path, { ...statOptions, throwIfNoEntry: false });
		if (existing) {
			assertRegularLock(existing);
		}
	}
	const exclusive = windows ? windowsExclusive : constants.O_NOFOLLOW | constants.O_NONBLOCK | macOSExclusive;
	const fd = openSync(path, constants.O_CREAT | constants.O_RDWR | exclusive, 0o600);
	try {
		const opened = fstatSync(fd, statOptions);
		assertRegularLock(opened);
		if (windows) {
			verifyExclusiveOpen(path);
		}
		else if (linux) {
			lockWithFlock(fd);
		}

		const current = lstatSync(path, statOptions);
		assertRegularLock(current);
		if (opened.dev !== current.dev || opened.ino !== current.ino) {
			throw new Error("Writer lock identity changed");
		}
		return { fd, release: () => closeSync(fd) };
	}
	catch (e) {
		closeSync(fd);
		throw e;
	}
}

module.exports = { acquireFileLock, supportsFileLock };
