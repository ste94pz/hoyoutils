/* eslint-env browser */
/* global configSession */

const config = document.getElementById("config");
const secrets = document.getElementById("secrets");
const save = document.getElementById("save");
const reload = document.getElementById("reload");
const status = document.getElementById("status");

let snapshot;

function report (message, error = false) {
	status.textContent = message;
	status.toggleAttribute("data-error", error);
}

function populate (data) {
	snapshot = data;
	config.value = data.config ?? "";
	secrets.value = data.secrets ?? "";
}

function dirty () {
	return snapshot && (config.value !== (snapshot.config ?? "") || secrets.value !== (snapshot.secrets ?? ""));
}

async function update (draft) {
	save.disabled = true;
	reload.disabled = true;
	config.readOnly = true;
	secrets.readOnly = true;
	try {
		populate(await configSession.files(draft));
		if (draft) {
			report("Saved. Check the running service log for the reload result.");
		}
		else {
			report(snapshot.config === null ? "Create a configuration with guided setup or paste JSON5." : "Loaded configuration files.");
		}
	}
	catch (e) {
		report(e.message, true);
	}
	finally {
		save.disabled = !snapshot;
		reload.disabled = false;
		config.disabled = !snapshot;
		secrets.disabled = !snapshot;
		config.readOnly = false;
		secrets.readOnly = false;
	}
}

document.getElementById("editor").addEventListener("submit", event => {
	event.preventDefault();
	if (snapshot) {
		void update({ revision: snapshot.revision, config: config.value, secrets: secrets.value.trim() ? secrets.value : null });
	}
});
reload.addEventListener("click", () => {
	if (dirty() && !window.confirm("Reload both files and discard your edits?")) {
		return;
	}
	void update();
});
window.addEventListener("beforeunload", event => {
	if (dirty()) {
		event.preventDefault();
	}
});
void update();
