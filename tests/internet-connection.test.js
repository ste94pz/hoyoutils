const { test } = require("node:test");
const assert = require("node:assert/strict");
const internet = require("../object/internet-connection.js");
const { createHttpHarness } = require("./helpers/http.js");

const url = new URL("https://sg-public-api.hoyolab.com/");
const timeout = { code: "ETIMEDOUT", options: { url } };

test("concurrent transport failures share one probe and one recovery loop", async () => {
	const pauses = [];
	const reachable = [false, false, true];
	const events = [];
	let probes = 0;
	const connection = internet.createInternetConnection({
		probe: async () => {
			probes++;
			return reachable.shift();
		},
		pause: () => new Promise(resolve => pauses.push(resolve)),
		logger: () => ({ warn: () => events.push("offline"), info: () => events.push("online") })
	});
	const first = connection.checkFailure(timeout);
	assert.equal(connection.checkFailure(timeout), first);
	assert.equal(await first, true);
	assert.equal(probes, 1);
	const waiting = connection.waitForRecovery();
	assert.equal(connection.waitForRecovery(), waiting);
	assert.equal(connection.checkFailure(timeout), true);
	assert.throws(() => connection.beforeRequest({ url }), { code: internet.OFFLINE });
	connection.beforeRequest({ url: new URL("http://localhost/") });
	pauses.shift()();
	await first;
	await Promise.resolve();
	assert.equal(probes, 2);
	assert.equal(connection.checkFailure(timeout), true);
	pauses.shift()();
	await waiting;
	assert.equal(probes, 3);
	assert.deepEqual(events, ["offline", "online"]);
	assert.equal(connection.waitForRecovery(), undefined);
	connection.beforeRequest({ url });
});

test("HTTP failures and unrelated hosts do not trigger connectivity checks", async () => {
	let probes = 0;
	const connection = internet.createInternetConnection({
		probe: async () => {
			probes++;
			return true;
		}
	});
	assert.equal(connection.checkFailure({ ...timeout, response: { statusCode: 502 } }), false);
	assert.equal(connection.checkFailure({ ...timeout, options: { url: new URL("https://localhost/") } }), false);
	assert.equal(probes, 0);
	assert.equal(await connection.checkFailure(timeout), false);
	assert.equal(connection.waitForRecovery(), undefined);
	assert.equal(probes, 1);
});

test("Got skips retries and wire requests during a confirmed outage", async t => {
	let online = false;
	let resume;
	const connection = internet.createInternetConnection({
		probe: async () => online,
		pause: () => new Promise(resolve => {
			resume = resolve;
		}),
		logger: () => ({ warn () {}, info () {} })
	});
	t.mock.method(internet, "checkFailure", connection.checkFailure);
	t.mock.method(internet, "beforeRequest", connection.beforeRequest);
	const { Got, requests, logs } = await createHttpHarness(t, { retry: { attempts: 2, delayMs: 1 } });
	await Got("Global", { url });
	const retry = requests[0].transport.retry.calculateDelay;
	assert.equal(await retry({ computedValue: 500, error: timeout }), 0);
	await assert.rejects(Got("Global", { url }), { code: internet.OFFLINE });
	assert.equal(requests.length, 1);
	assert.deepEqual(logs, []);
	online = true;
	const waiting = connection.waitForRecovery();
	resume();
	await waiting;
	assert.equal(await retry({ computedValue: 500, error: timeout }), 1);
	await Got("Global", { url });
	assert.equal(requests.length, 2);
});
