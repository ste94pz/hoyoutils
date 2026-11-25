const { t } = require("../localization/index.js");

const { createLogger, format, transports, addColors } = require("winston");
const { combine, colorize, timestamp, printf } = format;
const chalk = require("chalk");
const { fstatSync } = require("node:fs");
const util = require("node:util");
const redactHttp = require("../object/redact-http.js");

const isJournalStream = (fd) => {
	const journalStream = process.env.JOURNAL_STREAM;
	if (!journalStream) {
		return false;
	}

	// A child process can inherit JOURNAL_STREAM after its output is redirected.
	try {
		const { dev, ino } = fstatSync(fd, { bigint: true });
		return journalStream === `${dev}:${ino}`;
	}
	catch {
		return false;
	}
};

class Logger {
	constructor (config) {
		this.loggerLevels = {
			colors: {
				info: "green",
				error: "underline bold red",
				debug: "bold magenta",
				warn: "yellow"
			}
		};

		const stderrLevels = ["error"];
		const stdoutIsJournal = isJournalStream(1);
		const stderrIsJournal = isJournalStream(2);
		this.logFormat = printf(({ level, message, timestamp, [Symbol.for("level")]: logLevel }) => {
			const sendTarget = `<${level}:${chalk.gray(message.type)}> ${message.text}`;
			const journalStream = stderrLevels.includes(logLevel) ? stderrIsJournal : stdoutIsJournal;
			return redactHttp(journalStream ? sendTarget : `${chalk.magenta(timestamp)} ${sendTarget}`);
		});

		this.winstonLogger = createLogger({
			format: combine(
				format((info) => {
					info.level = info.level.toUpperCase();
					return info;
				})(),
				timestamp({
					format: "YYYY-MM-DD HH:mm:ss"
				}),
				colorize(),
				this.logFormat
			),
			transports: [
				new transports.Console({
					stderrLevels,
					colorize: true
				}),
				new transports.File({
					filename: "logs/error.log",
					level: "error",
					format: combine(
						timestamp({
							format: "YYYY-MM-DD HH:mm:ss"
						}),
						printf(({ level, message, timestamp }) => {
							const sendTarget = `<${level}:${message.type}> ${message.text}`;
							return redactHttp(`${timestamp} ${sendTarget}`);
						})
					)
				}),
				new transports.File({
					filename: "logs/combined.log",
					format: combine(
						timestamp({
							format: "YYYY-MM-DD HH:mm:ss"
						}),
						printf(({ level, message, timestamp }) => {
							const sendTarget = `<${level}:${message.type}> ${message.text}`;
							return redactHttp(`${timestamp} ${sendTarget}`);
						})
					)
				})
			]
		});

		addColors(this.loggerLevels.colors);

		const logLevel = config ?? "info";
		if (logLevel) {
			this.winstonLogger.transports[0].level = logLevel;
			this.winstonLogger.info({ type: "System", text: t `Log level set to ${this.winstonLogger.transports[0].level}` });
		}
		else {
			this.winstonLogger.transports[0].level = "info";
			this.winstonLogger.info({ type: "System", text: t `Log level set to ${this.winstonLogger.transports[0].level}` });
		}
	}

	formatMessage (type, text) {
		return { type, text };
	}

	log (type, text) {
		const target = (typeof text === "object") ? util.inspect(text) : text;
		this.winstonLogger.info(this.formatMessage(type, target));
	}

	info (type, text) {
		this.winstonLogger.info(this.formatMessage(type, text));
	}

	error (type, text) {
		this.winstonLogger.error(this.formatMessage(type, text));
	}

	warn (type, text) {
		const target = (typeof text === "object") ? util.inspect(text) : text;
		this.winstonLogger.warn(this.formatMessage(type, target));
	}

	debug (type, text) {
		const target = (typeof text === "object") ? util.inspect(text) : text;
		this.winstonLogger.debug(this.formatMessage(type, target));
	}

	json (type, obj) {
		this.winstonLogger.debug(this.formatMessage(type, util.inspect(obj)));
	}
}

module.exports = Logger;
