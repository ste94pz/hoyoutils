/* eslint-env browser */
/* global configSession, notesImpactView, guidedFields, localizePage, setLocalizedText, HoyoLabI18n, secretReferences, openHoyoLogin */

(function () {
	const { t } = HoyoLabI18n;
	const form = document.getElementById("guided");
	const settings = document.getElementById("settings");
	const save = document.getElementById("save");
	const reload = document.getElementById("reload");
	const status = document.getElementById("status");
	const navigation = [...settings.querySelectorAll("[data-panel]")];
	const panels = Object.fromEntries(navigation.filter(({ dataset }) => dataset.panel !== "impact").map(({ dataset }) => [
		dataset.panel, document.getElementById(`${dataset.panel}-fields`)
	]));

	let fields;
	let snapshot;
	let config;
	let secrets;
	let baseline;
	const updateImpact = notesImpactView(document.getElementById("impact-results"));

	function report (message, error = false) {
		setLocalizedText(status, message);
		status.toggleAttribute("data-error", error);
	}

	function showPanel (id) {
		for (const item of navigation) {
			const selected = item.dataset.panel === id;
			document.getElementById(item.dataset.panel).hidden = !selected;
			item.setAttribute("aria-pressed", String(selected));
		}
		if (id === "impact") {
			void updateImpact(config, secrets);
		}
	}

	function render (expanded) {
		const open = new Set([...settings.querySelectorAll("details[data-group][open]")].map(control => control.dataset.group));
		if (expanded) {
			open.add(JSON.stringify(expanded));
		}
		fields.build({ config, secrets, redraw: render }).render(panels);
		for (const control of settings.querySelectorAll("details[data-group]")) {
			control.open = open.has(control.dataset.group);
		}
	}

	function stringify (value) {
		return `${globalThis.JSON5.stringify(value, null, 4)}\n`;
	}

	function parse (source, fallback) {
		const parsed = source === null ? structuredClone(fallback) : globalThis.JSON5.parse(source);
		if (!guidedFields.isGroup(parsed)) {
			throw new TypeError("Expected a configuration object.");
		}
		return parsed;
	}

	async function populate (loaded) {
		snapshot = loaded;
		try {
			if (loaded.invalid) {
				await localizePage(navigator.language);
				throw new Error();
			}
			config = parse(loaded.config, fields.initial);
			await localizePage(loaded.config === null ? navigator.language : config.language);
			secrets = secretReferences.readMap(parse(loaded.secrets, {}), () => new TypeError()).secrets;
		}
		catch {
			baseline = undefined;
			void updateImpact();
			for (const target of Object.values(panels)) {
				target.replaceChildren();
			}
			throw new Error("The configuration is invalid. Open the JSON5 editor to repair it, then reload.");
		}
		baseline = { config: stringify(config), secrets: stringify(secrets) };
		render();
		if (!document.getElementById("impact").hidden) {
			void updateImpact(config, secrets);
		}
	}

	function draft () {
		const settingsText = stringify(config);
		const secretsText = stringify(secrets);
		return {
			revision: snapshot.revision,
			config: settingsText === baseline.config && snapshot.config !== null ? snapshot.config : settingsText,
			secrets: secretsText === baseline.secrets ? snapshot.secrets : secretsText
		};
	}

	function invalidControl () {
		return settings.querySelector("input:invalid");
	}

	function dirty () {
		return baseline && (invalidControl() || stringify(config) !== baseline.config || stringify(secrets) !== baseline.secrets);
	}

	async function update (changes) {
		settings.disabled = true;
		save.disabled = true;
		reload.disabled = true;
		report(changes ? "Saving configuration…" : "Loading settings…");
		try {
			if (!fields) {
				const template = await configSession.template();
				fields = guidedFields.create(globalThis.JSON5.parse(template.config));
			}
			await populate(await configSession.files(changes));
			report(changes
				? "Saved. Check the running service log for the reload result."
				: (snapshot.config === null ? "Choose your settings, then save to create the configuration." : "Loaded configuration files."));
		}
		catch (e) {
			report(e.message, true);
		}
		finally {
			settings.disabled = !baseline;
			save.disabled = !baseline;
			reload.disabled = false;
		}
	}

	for (const item of navigation) {
		item.addEventListener("click", () => {
			if (!invalidControl()) {
				render();
			}
			showPanel(item.dataset.panel);
		});
	}
	document.getElementById("hoyo-login-open").addEventListener("click", () => {
		openHoyoLogin({
			get: reference => secrets[reference],
			save: (reference, cookie) => {
				secrets[reference] = cookie;
				if (!invalidControl()) {
					render();
				}
				report("HoYoLAB cookie added to the draft. Save the configuration to keep it.");
			}
		});
	});
	form.addEventListener("submit", event => {
		event.preventDefault();
		if (!baseline || save.disabled) {
			return;
		}
		const invalid = invalidControl();
		if (invalid) {
			showPanel(invalid.closest("section").id);
			for (let parent = invalid.parentElement; parent !== settings; parent = parent.parentElement) {
				if (parent.tagName === "DETAILS") {
					parent.open = true;
				}
			}
			invalid.reportValidity();
			return;
		}
		void update(draft());
	});
	reload.addEventListener("click", () => {
		if (!dirty() || window.confirm(t("Reload both files and discard your edits?"))) {
			void update();
		}
	});
	window.addEventListener("beforeunload", event => {
		if (dirty()) {
			event.preventDefault();
		}
	});
	void localizePage(navigator.language).then(() => update());
})();
