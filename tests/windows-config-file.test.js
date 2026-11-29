const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { existsSync, mkdtempSync, readFileSync, renameSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const { configFiles } = require("../object/config-editor.js");
const { backupPath } = require("../object/windows-config-file.js");
const loadConfig = require("../object/config-secrets.js");
const { publishFile } = loadConfig;

const windows = { skip: process.platform !== "win32", timeout: 60_000 };

function workspace (t) {
	const directory = mkdtempSync(join(tmpdir(), "hoyoutils-windows-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	return directory;
}

function permissions (path, customize = false) {
	const script = `
		$ErrorActionPreference = 'Stop'
		$path = $env:HOYOUTILS_TEST_FILE
		$acl = [IO.File]::GetAccessControl($path, [Security.AccessControl.AccessControlSections]::Access)
		if ($env:HOYOUTILS_TEST_CUSTOMIZE -eq 'yes') {
			$sid = [Security.Principal.SecurityIdentifier]::new('S-1-5-21-111111111-222222222-333333333-12345')
			$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'Write', 'Deny'))
			[IO.File]::SetAccessControl($path, $acl)
			$acl = [IO.File]::GetAccessControl($path, [Security.AccessControl.AccessControlSections]::Access)
		}
		$rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
		[pscustomobject] @{
			protected = $acl.AreAccessRulesProtected
			onlyCurrentUser = ($rules.Count -eq 1 -and $rules[0].IdentityReference.Value -eq [Security.Principal.WindowsIdentity]::GetCurrent().User.Value)
			dacl = $acl.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access)
		} | ConvertTo-Json -Compress
	`;
	return JSON.parse(execFileSync("powershell.exe", [
		"-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")
	], { encoding: "utf8",
		env: { ...process.env,
			HOYOUTILS_TEST_FILE: path,
			HOYOUTILS_TEST_CUSTOMIZE: customize ? "yes" : "no" } }));
}

test("Windows saves new paired files with private ACLs and preserves each original DACL on replacement", windows, t => {
	const directory = workspace(t);
	const config = join(directory, "custom # configurazione.json5");
	const secrets = join(directory, "secrets.json5");
	const files = configFiles(config);
	const validate = () => {};
	const created = files.save({
		...files.load(),
		config: "{language:'it-it'}",
		secrets: "{cookies:{test:'synthetic à'}}"
	}, validate);
	for (const path of [config, secrets]) {
		const acl = permissions(path);
		assert.equal(acl.protected, true);
		assert.equal(acl.onlyCurrentUser, true);
	}
	const previous = [permissions(config, true).dacl, permissions(secrets, true).dacl];

	const result = files.save({
		...created,
		config: "// città\n{language:'en-us'}",
		secrets: "{cookies:{test:'replacement è'}}"
	}, validate);
	assert.equal(readFileSync(config, "utf8"), result.config);
	assert.equal(readFileSync(secrets, "utf8"), result.secrets);
	assert.deepEqual([permissions(config).dacl, permissions(secrets).dacl], previous);
	assert.equal(existsSync(backupPath(config)), false);
	assert.equal(existsSync(backupPath(secrets)), false);
});

test("Windows keeps a create-only destination and restores an interrupted replacement with its DACL", windows, t => {
	const directory = workspace(t);
	const config = join(directory, "config.json5");
	publishFile(config, "{previous: true}", true);
	const previous = permissions(config, true).dacl;

	assert.throws(() => publishFile(config, "{new: true}", true), /Windows could not save/u);
	assert.equal(readFileSync(config, "utf8"), "{previous: true}");

	renameSync(config, backupPath(config));
	configFiles(config).recover();
	assert.equal(readFileSync(config, "utf8"), "{previous: true}");
	assert.equal(permissions(config).dacl, previous);
	assert.equal(existsSync(backupPath(config)), false);
});

test("Windows startup migration publishes private secrets and preserves the configuration DACL", windows, t => {
	const directory = workspace(t);
	const config = join(directory, "custom config.json5");
	const secrets = join(directory, "secrets.json5");
	publishFile(config, "{accounts:[{data:[{cookie:'synthetic-cookie'}]}]}", true);
	const previous = permissions(config, true).dacl;

	const migrated = loadConfig(config);
	assert.equal(migrated.cookies["account-1"], "synthetic-cookie");
	assert.doesNotMatch(readFileSync(config, "utf8"), /synthetic-cookie/u);
	assert.equal(permissions(config).dacl, previous);
	const acl = permissions(secrets);
	assert.equal(acl.protected, true);
	assert.equal(acl.onlyCurrentUser, true);
	assert.deepEqual(loadConfig(config), migrated);
	assert.equal(existsSync(backupPath(config)), false);
});
