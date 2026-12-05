(function () {
	const prefix = "@secret:";
	const cookiePrefix = `${prefix}cookie.`;
	const cookieReference = name => cookiePrefix + name;
	const platformReference = (id, field) => `${prefix}platform.${id}.${field}`;
	const isReference = value => typeof value === "string" && value.startsWith(prefix) && value.slice(prefix.length).trim() !== "";
	const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
	const platformFields = {
		discord: ["token"],
		telegram: ["token", "webhook.secretToken"],
		webhook: ["url"],
		gotify: ["token"]
	};

	function readMap (data = {}, invalid) {
		const secrets = Object.create(null);
		if (!isObject(data)) {
			throw invalid();
		}
		const legacy = Object.hasOwn(data, "cookies") || Object.hasOwn(data, "platforms");
		if (!legacy) {
			return { secrets: Object.assign(secrets, data), legacy };
		}
		if (Object.keys(data).some(key => key !== "cookies" && key !== "platforms")
			|| (Object.hasOwn(data, "cookies") && !isObject(data.cookies))
			|| (Object.hasOwn(data, "platforms") && !isObject(data.platforms))) {
			throw invalid();
		}
		for (const [name, value] of Object.entries(data.cookies ?? {})) {
			secrets[cookieReference(name)] = value;
		}
		for (const [id, fields] of Object.entries(data.platforms ?? {})) {
			if (!isObject(fields)) {
				throw invalid();
			}
			for (const [field, value] of Object.entries(fields)) {
				if (field === "webhook" && isObject(value) && Object.keys(value).length === 1 && Object.hasOwn(value, "secretToken")) {
					secrets[platformReference(id, "webhook.secretToken")] = value.secretToken;
				}
				else if (field === "token" || field === "url") {
					secrets[platformReference(id, field)] = value;
				}
				else {
					throw invalid();
				}
			}
		}
		return { secrets, legacy };
	}

	const references = { prefix, cookiePrefix, cookieReference, platformReference, isReference, platformFields, readMap };
	if (typeof module !== "undefined" && module.exports) {
		module.exports = references;
	}
	else {
		globalThis.secretReferences = references;
	}
})();
