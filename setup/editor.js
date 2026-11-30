/* eslint-env browser */
/* global configSession, localizePage, setLocalizedText, HoyoLabI18n */

const { t } = HoyoLabI18n;

const config = document.getElementById("config");
const secrets = document.getElementById("secrets");
const save = document.getElementById("save");
const reload = document.getElementById("reload");
const status = document.getElementById("status");

let snapshot;

function report (message, error = false) {
	setLocalizedText(status, message);
	status.toggleAttribute("data-error", error);
}

function populate (data) {
	snapshot = data;
	config.value = data.config ?? "";
	secrets.value = data.secrets ?? "";
}

function fileLanguage () {
	if (snapshot.config !== null) {
		try {
			const settings = globalThis.JSON5.parse(snapshot.config);
			if (settings && typeof settings === "object" && !Array.isArray(settings)) {
				return settings.language;
			}
		}
		catch {
			// The text editor must still open files with invalid JSON5.
		}
	}
	return navigator.language;
}

function dirty () {
	return snapshot && (config.value !== (snapshot.config ?? "") || secrets.value !== (snapshot.secrets ?? ""));
}

async function update (draft) {
	save.disabled = true;
	reload.disabled = true;
	config.readOnly = true;
	secrets.readOnly = true;
	report(draft ? "Saving configuration…" : "Loading files…");
	try {
		populate(await configSession.files(draft));
		await localizePage(fileLanguage());
		if (draft) {
			report("Saved. Check the running service log for the reload result.");
		}
		else if (snapshot.invalid) {
			report("The configuration is invalid. Edit the files and save to validate them.", true);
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
	if (dirty() && !window.confirm(t("Reload both files and discard your edits?"))) {
		return;
	}
	void update();
});
window.addEventListener("beforeunload", event => {
	if (dirty()) {
		event.preventDefault();
	}
});
void localizePage(navigator.language).then(() => update());
