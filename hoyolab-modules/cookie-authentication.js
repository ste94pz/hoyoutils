const COOKIE_REJECTION_CODES = new Set([-100, -10001, -1071]);
const LOGIN_REQUIRED = /^(?:(?:please|you must|you need to) log\s*in\b|log\s*in(?: (?:first|required|expired)\b|[.!]?$)|(?:you are )?not logged in\b|accedi prima al tuo account\b)/i;

const isCookieRejection = ({ retcode, message, reason } = {}) => {
	const text = reason ?? message;
	return retcode !== 0 && (COOKIE_REJECTION_CODES.has(retcode) || (typeof text === "string" && LOGIN_REQUIRED.test(text.trim())));
};

const isCookieRejectedResponse = ({ statusCode, body }) => statusCode === 401
	|| (statusCode === 200 && isCookieRejection(body ?? {}));

module.exports = { isCookieRejection, isCookieRejectedResponse };
