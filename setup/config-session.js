/* eslint-env browser */

(function () {
	const accessKey = "hoyoutils-configurator-access";
	const token = location.hash.slice(1) || sessionStorage.getItem(accessKey);
	if (location.hash) {
		sessionStorage.setItem(accessKey, token);
		history.replaceState(null, "", location.pathname);
	}

	async function request (url, draft, method = draft ? "PUT" : "GET") {
		const headers = { Authorization: `Bearer ${token ?? ""}` };
		if (draft) {
			headers["Content-Type"] = "application/json";
		}
		const response = await fetch(url, {
			method,
			headers,
			keepalive: draft?.action === "cancel",
			body: draft && JSON.stringify(draft)
		});
		const data = await response.json();
		if (!response.ok) {
			throw new Error(data.error);
		}
		return data;
	}

	globalThis.configSession = {
		files: draft => request("/api/config", draft),
		template: () => request("/api/config/template"),
		hoyoLogin: draft => request("/api/config/hoyo-login", draft, "POST"),
		notesImpact: draft => request("/api/config/notes-impact", draft, "POST")
	};
})();
