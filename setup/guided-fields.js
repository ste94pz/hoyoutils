/* eslint-env browser */
/* global HoyoLabI18n, secretReferences */

(function () {
	const { t } = HoyoLabI18n;
	const names = {
		honkai: "Honkai Impact 3rd",
		petit: "Petit Planet",
		termis: "Tears of Themis",
		genshin: "Genshin Impact",
		starrail: "Honkai: Star Rail",
		zenless: "Zenless Zone Zero",
		discord: "Discord",
		telegram: "Telegram",
		webhook: "Discord webhook",
		gotify: "Gotify"
	};
	const labels = {
		loglevel: "Log level",
		retry: "API requests",
		attempts: "Retry attempts",
		delayMs: "Retry delay (ms)",
		timeoutMs: "Request timeout (ms)",
		data: "Accounts",
		active: "Enabled",
		id: "ID",
		botId: "Discord application ID",
		chatId: "Telegram chat ID",
		userId: "Discord user ID",
		uid: "Character UID",
		url: "URL",
		cookieKey: "Saved HoYoLAB cookie",
		cookies: "HoYoLAB cookies",
		secretToken: "Webhook secret token",
		min: "Minimum interval",
		max: "Maximum interval",
		start: "Window start",
		end: "Window end",
		region: "Server region",
		allowedPlatforms: "Allowed notification platforms",
		mimo: "Traveling Mimo",
		shopPolicy: "Shop category priority",
		dailiesCheck: "Daily reminders",
		weekliesCheck: "Weekly reminders",
		dailyLotteryCheck: "Daily lottery reminder",
		whitelist: "Run only these jobs",
		blacklist: "Exclude these jobs",
		expression: "Cron expression",
		dailiesReminderTimeZone: "Daily reminder time zone",
		priorities: "Per-notification priorities",
		language: "Language",
		testNotification: "Test notification",
		enabled: "Enabled",
		notifications: "Notifications",
		checkIn: "Check-in",
		accounts: "Game accounts",
		platforms: "Notification platforms",
		crons: "Schedules",
		type: "Type",
		mode: "Mode",
		webhook: "Webhook",
		host: "Host",
		port: "Port",
		disableNotification: "Silent notifications",
		priority: "Priority",
		codeRedeem: "Code redemption",
		dailiesReminderHour: "Daily reminder hour",
		dailiesReminderMinute: "Daily reminder minute",
		expedition: "Expedition",
		mimoRestock: "Mimo restock",
		mimoJitter: "Mimo random delay",
		hilichurl: "Hilichurl Workshop",
		hilichurlJitter: "Hilichurl random delay",
		missedCheckIn: "Missed check-in",
		notesRefresh: "Realtime Notes polling",
		realmCurrency: "Realm currency",
		shopStatus: "Video store status",
		stamina: "Stamina",
		character: "Character",
		redeemCode: "Redeem codes",
		realm: "Serenitea Pot",
		check: "Check",
		notesAlerts: "Realtime Notes Alerts",
		threshold: "Threshold",
		redeem: "Redeem",
		bindCharacter: "Allow character binding",
		category: "Category",
		mentionOnSuccess: "Mention on success",
		lottery: "Lottery",
		reservePoints: "Points to reserve",
		redeemDraw: "Redeem lottery codes",
		cookie: "HoYoLAB cookie",
		token: "Token",
		dailies: "Daily activities",
		weeklies: "Weekly activities",
		howlScratchCard: "Howl's Scratch Card"
	};
	const hints = {
		language: "Locale for HoYoUtils and HoYoLAB, such as en-us or it-it. Save to update the editor language.",
		allowedPlatforms: "Null sends to all platforms. An empty list sends to none. Otherwise add platform IDs.",
		dailiesReminderTimeZone: "Enter an IANA time zone, such as Europe/Rome. Null uses the game server time.",
		notesAlerts: "Use a number, a percentage such as 90%, a duration of at least 5m, or full/all.",
		notesRefresh: "Set a schedule to refresh Notes periodically, or leave null to disable polling.",
		character: "Enter both the UID and server region of the character to use.",
		id: "Platform IDs link credentials and account routing to this platform.",
		shopPolicy: "Items are evaluated in order. Use the arrow buttons to change priority.",
		secretToken: "Telegram uses this secret to authenticate webhook deliveries."
	};
	const choices = {
		loglevel: ["error", "warn", "info", "http", "verbose", "debug", "silly"],
		"accounts.*.data.*.mimo.shopPolicy.*.category": ["premiumCurrency", "gameMaterials", "hoyolabCosmetics"],
		"notifications.checkIn": ["all", "failures", "none"],
		"platforms.*.mode": ["polling", "webhook"],
		"crons.*.mode": ["cron", "interval", "daily-window"],
		"accounts.*.data.*.mimo.shopPolicy.*.mode": ["always", "conditional", "never"]
	};
	const optionLabels = {
		error: "Error",
		warn: "Warning",
		info: "Info",
		http: "HTTP",
		verbose: "Verbose",
		debug: "Debug",
		silly: "Silly",
		premiumCurrency: "Premium currency",
		gameMaterials: "Game materials",
		hoyolabCosmetics: "HoYoLAB cosmetics",
		all: "All results",
		failures: "Failures only",
		none: "None",
		polling: "Polling",
		webhook: "Webhook",
		cron: "Cron",
		interval: "Randomized interval",
		"daily-window": "Daily window",
		always: "Always",
		conditional: "Conditional",
		never: "Never"
	};
	const scheduleDefaults = {
		cron: { expression: "0 0 0 * * *" },
		interval: { min: "30m", max: "1h" },
		"daily-window": { start: "00:30", end: "02:00" }
	};
	const defaultNotesRefresh = { mode: "cron", expression: "0 */30 * * * *" };
	const priorities = [
		"checkIn",
		"codeRedeem",
		"cookie",
		"dailies",
		"expedition",
		"hilichurl",
		"howlScratchCard",
		"mimo",
		"realmCurrency",
		"shopStatus",
		"stamina",
		"weeklies"
	];
	const { cookiePrefix, cookieReference, platformReference, platformFields, isReference } = secretReferences;
	const types = { Text: "", Number: 0, "Yes / no": false, Group: {}, List: [], Null: null };
	const isGroup = value => value !== null && typeof value === "object" && !Array.isArray(value);
	const pathKey = path => path.map(key => typeof key === "number" ? "*" : key).join(".");
	const ownValue = (object, key) => Object.hasOwn(object ?? {}, key) ? object[key] : undefined;
	const displayName = (labels, key) => Object.hasOwn(labels, key) ? t(labels[key]) : key;
	const title = key => ownValue(labels, key)
		? t(labels[key])
		: key.replace(/([a-z])([A-Z])/gu, "$1 $2").replace(/^./u, s => s.toUpperCase());
	const put = (object, key, value) => Object.defineProperty(object, key, { value, writable: true, enumerable: true, configurable: true });

	function cleanTemplate (sample) {
		const config = structuredClone(sample);
		for (const game of config.accounts) {
			for (const account of game.data) {
				delete account.cookie;
			}
		}
		return config;
	}

	function element (tag, className, text) {
		const node = document.createElement(tag);
		if (className) {
			node.className = className;
		}
		if (text !== undefined) {
			node.textContent = text;
		}
		return node;
	}

	function button (text, action, label) {
		const node = element("button", "", t(text));
		node.type = "button";
		if (label) {
			node.setAttribute("aria-label", label);
		}
		node.addEventListener("click", action);
		return node;
	}

	function select (label, entries, placeholder) {
		const node = element("select");
		node.setAttribute("aria-label", label);
		if (placeholder) {
			node.add(new Option(placeholder, ""));
		}
		for (const [value, text] of entries) {
			node.add(new Option(text, value));
		}
		return node;
	}

	function create (sample) {
		const template = cleanTemplate(sample);
		const initial = structuredClone(template);
		for (const group of initial.accounts) {
			group.data = [];
		}

		function build ({ config, secrets, redraw }) {
			const platforms = Array.isArray(config.platforms) ? config.platforms : [];
			const credentialTemplates = Object.fromEntries(platforms.flatMap(platform => {
				const id = platform?.id;
				const fields = ownValue(platformFields, platform?.type) ?? [];
				return fields.flatMap(field => {
					const value = field === "webhook.secretToken" ? platform.webhook?.secretToken : platform[field];
					if (!isReference(value) && typeof id !== "number") {
						return [];
					}
					return [[isReference(value) ? value : platformReference(id, field), ""]];
				});
			}));
			const cookieRefs = Object.keys(secrets).filter(key => key.startsWith(cookiePrefix));

			function fieldsFor (value, expected, path) {
				const key = pathKey(path);
				const schema = key === "crons.notesRefresh" ? defaultNotesRefresh : expected;
				const fields = isGroup(schema) ? { ...schema } : {};
				if (/^accounts\.\*\.data\.\*$/u.test(key)) {
					if (!Object.hasOwn(value, "cookieKey")) {
						fields.cookie = cookieRefs[0] ?? "";
					}
					fields.allowedPlatforms = null;
					if (config.accounts[path[1]]?.type === "zenless") {
						fields.weekliesCheck = false;
					}
				}
				if (/^accounts\.\*\.data\.\*\.notesAlerts$/u.test(key)) {
					fields.stamina = [];
					const type = config.accounts[path[1]]?.type;
					if (type === "genshin" || type === "starrail") {
						fields.expedition = [];
					}
					if (type === "genshin") {
						fields.realmCurrency = [];
					}
				}
				if (key === "platforms.*" && value.type === "telegram") {
					fields.webhook = { url: "", host: "127.0.0.1", port: 8787 };
					if (typeof value.id === "number") {
						fields.webhook.secretToken = platformReference(value.id, "webhook.secretToken");
					}
				}
				if (key === "platforms.*" && value.type === "gotify") {
					fields.priorities = Object.fromEntries(priorities.map(name => [name, 5]));
				}
				if (Object.hasOwn(fields, "mode") && /^crons\.[^.]+$/u.test(key)) {
					Object.assign(fields, ownValue(scheduleDefaults, value.mode));
				}
				return fields;
			}

			function caption (key, path) {
				if (key === "url" && pathKey(path) === "platforms.*.webhook") {
					return t("Telegram webhook public URL");
				}
				if (path[0] === "secrets" || path[0] === "cookies") {
					return key;
				}
				if (key === "cookie" && path[0] === "accounts") {
					return title("cookieKey");
				}
				return title(key);
			}

			function scalar (value, key, path, label, change) {
				const schemaPath = pathKey(path);
				const registry = path.length === 3 && key === "type" && Array.isArray(template[path[0]]);
				const optionValues = registry
					? template[path[0]].map(entry => entry.type)
					: ownValue(choices, schemaPath);
				const cookies = key === "cookieKey" ? cookieRefs.map(ref => ref.slice(cookiePrefix.length)) : cookieRefs;
				const cookie = path[0] === "accounts" && cookies.length > 0
					&& (key === "cookieKey" || (key === "cookie" && (!value || isReference(value))));
				if (typeof value === "string" && (optionValues || cookie)) {
					const options = optionValues ?? cookies;
					const values = [...new Set([...options, value])];
					const captions = registry ? names : optionLabels;
					const control = select(label, values.map(item => [
						item, optionValues?.includes(item) ? displayName(captions, item) : item || t("Choose a saved cookie")
					]));
					control.value = value;
					control.addEventListener("change", () => change(control.value));
					return control;
				}
				const masked = path[0] === "secrets" || key === "cookie" || key === "token" || key === "secretToken"
					|| (key === "url" && path[0] === "platforms" && platforms[path[1]]?.type === "webhook")
					|| path[0] === "cookies";
				const multiline = !masked && typeof value === "string" && /[\r\n]/u.test(value);
				const control = element(multiline ? "textarea" : "input");
				control.setAttribute("aria-label", label);
				if (!multiline) {
					control.type = typeof value === "boolean" ? "checkbox" : (masked ? "password" : "text");
				}
				control.inputMode = typeof value === "number" ? "decimal" : "text";
				control.autocomplete = "off";
				control.spellcheck = false;
				if (control.type === "checkbox") {
					control.checked = value;
					control.addEventListener("change", () => change(control.checked));
					return control;
				}
				control.value = String(value);
				control.addEventListener("input", () => {
					if (typeof value !== "number") {
						change(control.value);
						return;
					}
					try {
						const parsed = globalThis.JSON5.parse(control.value);
						if (typeof parsed !== "number") {
							throw new TypeError();
						}
						control.setCustomValidity("");
						change(parsed);
					}
					catch {
						control.setCustomValidity(t("Enter a number."));
					}
				});
				if (!masked) {
					return control;
				}
				const wrapper = element("span", "actions value");
				const reveal = button("Show", () => {
					control.type = control.type === "password" ? "text" : "password";
					reveal.textContent = control.type === "password" ? t("Show") : t("Hide");
					reveal.setAttribute("aria-pressed", String(control.type === "text"));
				}, t `Show or hide ${label}`);
				reveal.setAttribute("aria-pressed", "false");
				wrapper.append(control, reveal);
				return wrapper;
			}

			function renderField ({ value, expected, key, label, path, change, actions, onMode }) {
				const grouped = isGroup(value) || Array.isArray(value);
				const control = element(grouped ? "details" : "div", "setting");
				if (grouped) {
					control.dataset.group = JSON.stringify(path);
					control.append(element("summary", "", label));
				}
				else {
					control.append(element("span", "field-label", label));
				}
				const content = element("div", grouped ? "setting-body" : "field-value");
				control.append(content);
				if (ownValue(hints, key) && (key !== "id" || path[0] === "platforms")) {
					content.append(element("small", "hint", t(hints[key])));
				}
				if (Array.isArray(value)) {
					list(content, value, expected, path);
				}
				else if (isGroup(value)) {
					object(content, value, expected, path);
				}
				else if (value === null) {
					const alternatives = {
						character: { uid: "", region: "" },
						allowedPlatforms: [],
						notesRefresh: defaultNotesRefresh
					};
					content.append(element("span", "hint", t("Null (default)")), button("Set value", () => {
						change(structuredClone(ownValue(alternatives, key) ?? ""));
						redraw(path);
					}, t `Set ${label}`));
				}
				else {
					content.append(scalar(value, key, path, label, onMode ?? change));
				}
				if (actions.length > 0) {
					const row = element("div", "actions field-actions");
					row.append(...actions);
					content.append(row);
				}
				return control;
			}

			function appendChoice (target, label, entries, add) {
				if (entries.length === 0) {
					return;
				}
				const row = element("div", "actions add-row");
				const caption = t(label);
				const options = select(caption, entries, caption);
				const insert = button("Add", () => {
					redraw(add(options.value));
				}, caption);
				insert.disabled = true;
				options.addEventListener("change", () => {
					insert.disabled = !options.value;
				});
				row.append(options, insert);
				target.append(row);
			}

			function custom (target, value, path) {
				const cookieMap = path[0] === "secrets";
				const detail = element("details", "custom");
				detail.append(element("summary", "", cookieMap ? t("Add a HoYoLAB cookie") : t("Add a custom setting")));
				const row = element("div", "actions add-row");
				const key = element("input");
				key.placeholder = cookieMap ? t("Cookie name") : t("Setting name");
				key.setAttribute("aria-label", key.placeholder);
				const options = select(t("Value type"), Object.keys(types).map(type => [type, t(type)]));
				const insert = button("Add", () => {
					const name = key.value.trim();
					const reference = cookieMap ? cookieReference(name) : name;
					if (!name || Object.hasOwn(value, reference)) {
						return;
					}
					put(value, reference, structuredClone(types[options.value]));
					redraw();
				}, cookieMap ? t("Add cookie") : t("Add custom setting"));
				insert.disabled = true;
				key.addEventListener("input", () => {
					const name = key.value.trim();
					insert.disabled = !name || Object.hasOwn(value, cookieMap ? cookieReference(name) : name);
				});
				row.append(key);
				if (!cookieMap) {
					row.append(options);
				}
				row.append(insert);
				detail.append(row);
				target.append(detail);
			}

			function object (target, value, expected, path, { include = () => true, customFields = true } = {}) {
				const fields = fieldsFor(value, expected, path);
				const keys = [...new Set([...Object.keys(fields), ...Object.keys(value)])].filter(key => include(key)
					&& !((isReference(value[key] ?? fields[key]) || value[key] === "@secret") && (
						path[0] === "cookies" || (path[0] === "platforms" && ["token", "url", "secretToken"].includes(key))
					)));
				const schedule = /^crons\.[^.]+$/u.test(pathKey(path)) && Object.hasOwn(fields, "mode");
				for (const key of keys.filter(name => Object.hasOwn(value, name))) {
					const label = caption(key, path);
					const change = next => put(value, key, next);
					const actions = [button("Remove", () => {
						if (path[0] === "secrets") {
							for (const [name, reference] of Object.entries(config.cookies ?? {})) {
								if (reference === key || (reference === "@secret" && cookieReference(name) === key)) {
									delete config.cookies[name];
								}
							}
						}
						delete value[key];
						redraw();
					}, t `Remove ${label}`)];
					if (ownValue(fields, key) === null && value[key] !== null) {
						actions.unshift(button("Set to null", () => {
							change(null);
							redraw();
						}, t `Set ${label} to null`));
					}
					const scheduleTemplate = key === "notesRefresh" ? defaultNotesRefresh : fields[key];
					if (typeof value[key] === "string" && path[0] === "crons" && isGroup(scheduleTemplate)) {
						actions.unshift(button("Change schedule mode", () => {
							change({ mode: "cron", expression: value[key] || scheduleTemplate.expression });
							redraw([...path, key]);
						}, t `Change ${label} schedule mode`));
					}
					const onMode = schedule && key === "mode"
						? next => {
							change(next);
							for (const [setting, fallback] of Object.entries(ownValue(scheduleDefaults, next) ?? {})) {
								if (!Object.hasOwn(value, setting)) {
									put(value, setting, fallback);
								}
							}
							redraw();
						}
						: undefined;
					target.append(renderField({
						value: value[key], expected: ownValue(fields, key), key, label, path: [...path, key], change, actions, onMode
					}));
				}
				const missing = keys.filter(key => Object.hasOwn(fields, key) && !Object.hasOwn(value, key));
				appendChoice(target, path[0] === "secrets" ? "Add platform credentials" : "Add a setting", missing.map(key => [key, caption(key, path)]), key => {
					put(value, key, structuredClone(fields[key]));
					return [...path, key];
				});
				if (customFields) {
					custom(target, value, path);
				}
			}

			function list (target, items, sample, path) {
				const key = path.at(-1);
				const templates = Array.isArray(sample) ? sample : [];
				const registry = path.length === 1 && ["accounts", "platforms"].includes(key);
				for (const [index, value] of items.entries()) {
					const change = next => {
						items[index] = next;
					};
					const move = offset => {
						[items[index], items[index + offset]] = [items[index + offset], items[index]];
						redraw();
					};
					const registryName = isGroup(value) && registry
						? (typeof value.type === "string" ? displayName(names, value.type) : t("Definition"))
						: undefined;
					let label = key === "data" ? t `Account ${index + 1}` : t `Item ${index + 1}`;
					if (registryName) {
						label = key === "platforms" ? t `${registryName} #${value.id ?? index + 1}` : registryName;
					}
					const actions = [
						button("↑", () => move(-1), t `Move ${label} up`),
						button("↓", () => move(1), t `Move ${label} down`),
						button("Remove", () => {
							items.splice(index, 1);
							redraw();
						}, t `Remove ${label}`)
					];
					actions[0].disabled = index === 0;
					actions[1].disabled = index === items.length - 1;
					const expected = registry ? templates.find(entry => entry.type === value?.type) : templates[0];
					target.append(renderField({ value, expected, key: "", label, path: [...path, index], change, actions }));
				}
				if (registry) {
					appendChoice(target, key === "accounts" ? "Add a game" : "Add a platform", templates.map(entry => [entry.type, displayName(names, entry.type)]), type => {
						const entry = structuredClone(templates.find(item => item.type === type));
						const ids = new Set(items.map(item => item?.id));
						while (ids.has(entry.id)) {
							entry.id++;
						}
						if (key === "platforms") {
							for (const field of ownValue(platformFields, type) ?? []) {
								const nested = field === "webhook.secretToken";
								const source = nested ? entry.webhook : entry;
								if (source) {
									source[nested ? "secretToken" : field] = platformReference(entry.id, field);
								}
							}
						}
						if (key === "accounts") {
							entry.data = [];
						}
						items.push(entry);
						return [...path, items.length - 1];
					});
				}
				else if (templates.length || ["allowedPlatforms", "whitelist", "blacklist"].includes(key)) {
					const next = templates[0] ?? (key === "allowedPlatforms" ? 1 : "");
					target.append(button(key === "data" ? "Add account" : "Add item", () => {
						items.push(structuredClone(next));
						redraw([...path, items.length - 1]);
					}));
				}
				else {
					appendChoice(target, "Add an item", Object.keys(types).map(type => [type, t(type)]), type => {
						items.push(structuredClone(types[type]));
					});
				}
			}

			return {
				render (panels) {
					for (const target of Object.values(panels)) {
						target.replaceChildren();
					}
					const excludedFields = ["accounts", "platforms", "crons", "userAgent"];
					object(panels.general, config, template, [], { include: key => !excludedFields.includes(key) });
					for (const [key, panel] of [["accounts", "accounts"], ["platforms", "platforms"], ["crons", "schedules"]]) {
						if (!Object.hasOwn(config, key)) {
							const addSection = { accounts: "Add game accounts", platforms: "Add notification platforms", crons: "Add schedules" };
							panels[panel].append(button(addSection[key], () => {
								put(config, key, key === "crons" ? {} : []);
								redraw();
							}));
						}
						else if (Array.isArray(config[key]) && key !== "crons") {
							list(panels[panel], config[key], template[key], [key]);
						}
						else if (isGroup(config[key]) && key === "crons") {
							object(panels[panel], config[key], template[key], [key]);
						}
						else {
							object(panels[panel], config, template, [], { include: name => name === key, customFields: false });
						}
					}
					object(panels.credentials, secrets, credentialTemplates, ["secrets"]);
				}
			};
		}

		return { initial, build };
	}

	globalThis.guidedFields = { create, isGroup };
})();
