const loadConfig = require("./object/config-secrets.js");

const { validateRuntime } = require("./object/runtime-config.js");
const { configFiles } = require("./object/config-editor.js");

const path = process.env.CONFIG_PATH || "./config.json5";
configFiles(path).recover();
module.exports = loadConfig(path, { validate: validateRuntime });
