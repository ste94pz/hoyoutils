const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { dirname, join, win32 } = require("node:path");

let command;

function backupPath (path) {
	const key = createHash("sha256").update(win32.basename(path).toLowerCase()).digest("hex");
	return join(dirname(path), `.hoyoutils-secrets-backup-${key}.tmp`);
}

function run (operation, lockFd) {
	// The script is application code. Paths and file contents travel only through stdin.
	command ??= Buffer.from(readFileSync(join(__dirname, "windows-config-file.ps1"), "utf8"), "utf16le").toString("base64");
	const executable = win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
	const { status, error } = spawnSync(executable, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", command], {
		// Keep the lock held if the calling process dies during publication or recovery.
		stdio: lockFd === undefined ? "pipe" : ["pipe", "pipe", "pipe", lockFd],
		input: JSON.stringify(operation),
		encoding: "utf8",
		windowsHide: true,
		timeout: 30_000,
		maxBuffer: 64 * 1024
	});
	if (error || status !== 0) {
		throw new Error("Windows could not save or recover the protected configuration file. Check directory permissions and Windows PowerShell availability.");
	}
}

function publish (path, text, create, lockFd) {
	run({ path, text, create, backup: backupPath(path) }, lockFd);
}

function recover (path, lockFd) {
	run({ path, backup: backupPath(path), recover: true }, lockFd);
}

module.exports = { backupPath, publish, recover };
