const loadConfig = require("./object/config-secrets.js");

module.exports = loadConfig(process.env.CONFIG_PATH || "./config.json5");
