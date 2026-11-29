const pending = new Set();
let accepting = true;

function run (code) {
	if (!accepting) {
		return;
	}
	const operation = Promise.resolve().then(code);
	pending.add(operation);
	return operation.finally(() => pending.delete(operation));
}

module.exports = {
	run,
	get accepting () { return accepting; },
	pause () { accepting = false; },
	resume () { accepting = true; },
	drain () { return Promise.allSettled(pending); }
};
