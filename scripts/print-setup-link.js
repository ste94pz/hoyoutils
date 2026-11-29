const path = require("node:path");
const { pathToFileURL } = require("node:url");

const setupUrl = pathToFileURL(path.resolve(__dirname, "../setup/config/index.html")).href;
// OSC 8 makes the URL clickable in supporting terminals.
const setupLink = process.stdout.isTTY
	? `\u001B]8;;${setupUrl}\u001B\\${setupUrl}\u001B]8;;\u001B\\`
	: setupUrl;

process.stdout.write(`Open the configuration generator in your browser:\n${setupLink}\n`);
