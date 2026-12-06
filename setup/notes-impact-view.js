/* eslint-env browser */
/* global configSession, HoyoLabI18n, setLocalizedText */

(function () {
	const { t } = HoyoLabI18n;
	const names = { genshin: "Genshin Impact", starrail: "Honkai: Star Rail", zenless: "Zenless Zone Zero" };
	const kinds = {
		smart: "Smart checks in an idle week",
		refresh: "Periodic Notes refreshes",
		dailies: "Daily reminders",
		weeklies: "Weekly reminders",
		howl: "Daily lottery reminder",
		shop: "Video store checks"
	};

	function draft ({ accounts, platforms, crons }, secrets) {
		const destinations = (Array.isArray(platforms) ? platforms : []).filter(platform => platform?.active
			&& ["telegram", "webhook", "gotify"].includes(platform.type)).map(platform => platform.id);
		const groups = (Array.isArray(accounts) ? accounts : []).filter(group => group?.active
			&& Object.hasOwn(names, group.type) && Array.isArray(group.data));
		const canNotify = allowed => destinations.some(id => !Array.isArray(allowed) || allowed.includes(id));
		const characters = new Set();
		for (const { type, data } of groups) {
			for (const account of data) {
				const character = account?.character;
				if (!character?.uid || !character.region || !(account.cookie?.trim?.() || secrets.cookies?.[account.cookieKey]?.trim?.())) {
					continue;
				}
				const key = JSON.stringify([type, character.region, character.uid]);
				if (characters.has(key)) {
					throw new Error("Configure each Realtime Notes character only once per game and region.");
				}
				characters.add(key);
			}
		}
		const result = [];
		for (const { type, data } of groups) {
			result.push({ type,
				data: data.filter(Boolean).map(account => ({
					withCookie: Boolean(account.cookie?.trim?.() || secrets.cookies?.[account.cookieKey]?.trim?.()),
					withDestination: canNotify(account.allowedPlatforms),
					notesAlerts: account.notesAlerts,
					dailiesCheck: account.dailiesCheck,
					weekliesCheck: account.weekliesCheck,
					dailyLotteryCheck: account.dailyLotteryCheck,
					shopStatus: account.shopStatus
				})) });
		}
		return {
			crons: {
				whitelist: crons?.whitelist,
				blacklist: crons?.blacklist,
				shopStatus: crons?.shopStatus,
				notesRefresh: crons?.notesRefresh
			},
			accounts: result
		};
	}

	function element (tag, text) {
		const node = document.createElement(tag);
		if (text !== undefined) {
			node.textContent = text;
		}
		return node;
	}

	function render (target, { games, days }) {
		const entries = Object.entries(games);
		if (entries.length === 0) {
			setLocalizedText(target, "Add an enabled game account with a cookie to see its Notes impact.");
			return;
		}
		const format = new Intl.NumberFormat(document.documentElement.lang);
		const totals = {};
		let scale = 1;
		for (const key of Object.keys(kinds)) {
			let low = 0;
			let high = 0;
			for (const [, row] of entries) {
				const range = row[key];
				low += Array.isArray(range) ? range[0] : range;
				high += Array.isArray(range) ? range[1] : range;
			}
			totals[key] = [low, high];
			scale = Math.max(scale, high);
		}
		const multipleGames = entries.length > 1;
		const table = element("table");
		const heading = element("thead");
		const header = element("tr");
		for (const caption of [t("Notes source"), ...entries.map(([game]) => names[game]), ...(multipleGames ? [t("All games")] : [])]) {
			const cell = element("th", caption);
			cell.scope = "col";
			header.append(cell);
		}
		heading.append(header);
		const body = element("tbody");
		for (const [key, title] of Object.entries({
			characters: "Configured characters with a cookie", thresholds: "Enabled smart thresholds", ...kinds
		})) {
			const row = element("tr");
			const label = element("th", t(title));
			label.scope = "row";
			row.append(label);
			const values = entries.map(([, item]) => item[key]);
			if (multipleGames) {
				values.push(totals[key] ?? values.reduce((sum, value) => sum + value, 0));
			}
			for (const value of values) {
				const [low, high] = Array.isArray(value) ? value : [value, value];
				const text = low === high ? format.format(high) : `${format.format(low)}–${format.format(high)}`;
				const cell = element("td", text);
				if (Object.hasOwn(kinds, key) && high > 0) {
					const bar = element("meter");
					bar.max = scale;
					bar.value = high;
					bar.setAttribute("aria-hidden", "true");
					cell.append(bar);
				}
				row.append(cell);
			}
			body.append(row);
		}
		table.append(heading, body);
		const explanation = element("p", t("The smart estimate uses {0} days at full stamina and the enabled thresholds for each character. Other Notes reads and changes in game can affect the count.", days));
		target.replaceChildren(table, explanation);
	}

	globalThis.notesImpactView = target => {
		let sequence = 0;
		return async (config, secrets) => {
			const request = ++sequence;
			if (!config) {
				target.removeAttribute("data-i18n");
				target.removeAttribute("data-i18n-values");
				target.replaceChildren();
				return;
			}
			setLocalizedText(target, "Calculating Notes impact…");
			try {
				const report = await configSession.notesImpact(draft(config, secrets));
				if (request === sequence) {
					target.removeAttribute("data-i18n");
					target.removeAttribute("data-i18n-values");
					render(target, report);
				}
			}
			catch (e) {
				if (request === sequence) {
					setLocalizedText(target, e.message);
				}
			}
		};
	};
})();
