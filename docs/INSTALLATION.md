# Installation and configuration

[Documentation index](README.md) · [HoYoUtils](../README.md)

## Requirements

- [Git](https://git-scm.com/downloads)
- [Node.js](https://nodejs.org/en/) 24 LTS recommended. Node 20 retains
  configuration/runtime compatibility but is end-of-life.
- Direct Linux installs require `flock` on `PATH` with support for
  `flock -n <fd>`. The util-linux implementation supports this form.
- On macOS, install Node.js for your Mac's architecture (Apple Silicon or
  Intel). Keep the configuration and data in writable local directories,
  for example on APFS. The native install uses macOS file locking and needs
  no extra locking utility. Run the installation commands below in Terminal.
- On Windows, use a writable NTFS directory for configuration and data.
  The web configurator and automatic credential migration use Windows
  PowerShell.

## Installation

1. Clone `https://github.com/ste94pz/hoyoutils.git` and enter its directory.
   Development uses `main`.
2. Run `npm ci` to install the dependencies.
3. You can configure your config using one of the following methods:

    1. **Using the web configurator.** Run this command from the project root.

       ```bash
       npm run setup
       ```

       Open the printed local URL. Add cookies and platform tokens in
       **Credentials**, configure your games and notification platforms, and
       save. Keep the URL private while the configurator is running. Press
       Ctrl+C in that terminal to close the configurator.

    2. **Manual configuration.** Copy `default.config.json5` to `config.json5`.

       ```bash
       cp default.config.json5 config.json5
       ```

       Open `config.json5` and update your settings.

4. Run the application:

   ```bash
   npm start
   ```

### Edit a running instance

Run `npm run setup` in a separate terminal as the user that owns the
configuration. Set `CONFIG_PATH` to the same file the worker uses when it
differs from `./config.json5`. For example:

```bash
CONFIG_PATH=/srv/hoyoutils/config.json5 npm run setup
```

The guided editor loads both files and lets you save settings and credentials
together. Use **Add a setting** to add optional fields. Use **Open JSON5
editor** to edit both files directly or preserve their comments and formatting.
The guided editor rewrites any file whose settings you change. Leave a
definition in both **Game accounts** and **Notifications** and clear **Enabled**
to disable it. Both editors validate the configuration and detect changes made
since you loaded the files. The configurator listens on `127.0.0.1` and uses a
private access link for each launch. Set `SETUP_PORT` to select a local port.
For a remote host, forward that same loopback port over SSH and open the printed
URL through the tunnel.

The worker watches the directory for changes to the selected configuration
file and the adjacent `secrets.json5`. This also handles editors that replace
files by rename. It uses filesystem notifications with a short debounce;
the directory or bind mount must deliver those notifications. Account and
platform changes may require new logins or connections. A rejected reload keeps
the last active settings. Check the worker log for `Configuration reloaded.`
or a rejection message. For a change spanning both files, save them together
in the web editor. If a save is interrupted, reopening the configurator or
starting the worker recovers its journal before reading the files. In-flight
scheduled jobs and admitted commands finish before affected resources switch.
Telegram webhook deliveries can retry during the switch. An open Telegram
redemption prompt may need to be started again after a configuration change.
Test notifications are sent at startup according to `testNotification.enabled`.

Environment variables, the selected configuration path, and the directory
mount are chosen when the worker starts.

### Separate secrets file

HoYoUtils stores HoYoLAB cookies (including `stoken`), Discord, Telegram and
Gotify tokens, Discord webhook URLs and Telegram webhook secrets in
`secrets.json5`. It always uses the directory containing `config.json5`,
including when the configuration is selected with `CONFIG_PATH`. Set that
variable to an absolute path for a config outside the checkout.

Startup automatically migrates a legacy configuration
with inline or shared cookies or platform credentials when `secrets.json5`
is absent. The application writes a private secrets file before replacing
the main file. Migration requires a writable directory and a regular
configuration file without links. On Unix-like systems, the filesystem must
support hard links and secrets use mode `600`. On Windows, the secrets file
is created with an NTFS DACL restricted to the user running HoYoUtils.
Migration preserves parsed settings, rewrites JSON5 without comments and
removes credential placeholders.
A config with only placeholders starts without creating or rewriting files,
provided that no active platform or cookie reference requires credentials.

In the main file, each migrated account
cookie becomes a `cookieKey` reference. Notification platform settings stay in
the main file, and credentials in `secrets.json5` use the corresponding numeric
platform IDs. For example, the secrets file might contain:

```json5
{
    cookies: {
        'account-1': 'your full HoYoLAB cookie',
    },
    platforms: {
        '1': { token: 'your Discord bot token' },
        '2': { token: 'your Telegram bot token', webhook: { secretToken: 'your webhook secret' } },
        '3': { url: 'https://discord.com/api/webhooks/123/your-webhook-token' },
        '4': { token: 'your Gotify application token' },
    },
}
```

Startup stops if secrets cannot be protected, loaded or migrated, or when a
credential reference cannot be resolved. If `secrets.json5` already exists,
any credential fields left in the configuration block startup, even if their
values match. If migration stopped after writing the secrets file, complete
the separation manually. Check the saved values, replace inline cookies with
their `cookieKey` references and remove the remaining credential fields from
the main file. On Linux, macOS and Windows, the operating system releases the
configuration lock after the processes holding it exit. On other platforms,
an interrupted save or migration can leave an empty `.hoyoutils-secrets.lockdir`.
Remove that directory only while every HoYoUtils process using the
configuration is stopped.

Keep the configuration directory private and back up both files together.
On macOS, name the main file `config.json5` or choose another filename with
`CONFIG_PATH`. Case variants of `secrets.json5` are reserved for credentials.
See the [Docker configuration layout](DOCKER.md#configuration-directory).

#### File permissions on Windows

The web configurator and the startup migration need NTFS permissions to
create, replace and remove files in the configuration directory. They create
new files and transaction data with a DACL restricted to the current Windows
account and use `ReplaceFileW` to preserve the DACL on existing files.
Run the configurator and worker under the same Windows
account, and keep the configuration directory private.

For manual setup or manual migration of inline credentials:

1. With HoYoUtils stopped, create `secrets.json5` beside `config.json5` on
   NTFS. In the file's **Properties → Security → Advanced**, disable inherited
   permissions and give the Windows account that runs HoYoUtils access.
   Remove entries that give other users access. Apply the same protection to
   the legacy configuration while it still contains credentials.
2. Move shared cookies into `cookies` in the secrets file. Move each inline
   cookie there under a chosen key, and set `cookieKey` in the corresponding
   account entry. Move the platform credentials using their existing numeric
   IDs as in the example above.
3. Remove the shared `cookies` map, inline `cookie` fields, and platform
   credential fields from `config.json5`, including empty fields and template
   placeholders. Keep each platform's other settings in the main file.

HoYoUtils checks the file and its credential references at startup. Managing
and checking the NTFS access list remains a manual step.

### Logging

Console logs include a date and time when you start HoYoUtils manually. When
systemd identifies an output stream as connected to the journal, HoYoUtils
uses the journal's timestamp for that stream. Entries in `logs/combined.log`
and `logs/error.log` always include a timestamp.

### Language

The Node.js application defaults to `en-us`. Set the top-level `language` option
in
`config.json5` to another lowercase HoYoLAB locale, for example:

```json5
language: 'it-it',
```

This sets the existing HoYoLAB language headers and locale fields used by
diaries, Genshin code redemption, Mimo, and Hilichurl. Genshin daily check-in
requests (`info`, `home`, and `sign`) also use this locale in their `lang` query
parameter. The same option selects the software language for commands,
notifications, logs, errors, and the setup editors. An exact regional catalog
(such as `it-ch.js`) takes precedence over the generic language catalog
(`it.js`). English and Italian are included; unsupported software locales and
missing translations fall back to English without changing the configured API
locale. For example, `language: 'ja-jp'` still requests Japanese from HoYoLAB
while the software uses English. Game names, command names, configuration keys,
and API-provided text are not translated by the software.

The local configurator updates both the guided and JSON5 editors when it loads
or saves a configuration. Before a configuration exists, it uses the browser
language. To switch to Italian, set **Language** to `it-it` and save. The
portable setup generator switches language when the field changes or a
configuration is imported, and preserves the locale when exporting. Startup
errors before a configuration can be read remain in English. See [translation
maintenance](../localization/README.md) for adding or updating a language through
one catalog file.

### Cache File Location

After running the application for the first time, a cache file will be
automatically created at:

```text
./data/cache.json
```

This file stores temporary data to improve performance and reduce API calls. The
`data/` directory structure will look like this:

```text
project-root/
├── data/
│   ├── cache.json    # Auto-generated cache file
│   ├── cache-writer.lock # Persistent lock file on Linux, macOS and Windows
│   └── README.md     # Cache documentation
├── logs/             # Application logs (if logging is enabled)
├── config.json5      # Your configuration file
├── secrets.json5     # Created when migrating credentials
└── ...
```

**Important Notes:**

- The cache file is automatically managed by the application
- Do not manually edit the cache file
- The cache file will be recreated if deleted
- Deleting the cache resets pending-code history, schedule choices and attempt
  protections; back it up and stop the application first
- The `data/` directory must be writable by the application

### Cache writer lock

On Linux, macOS and Windows, HoYoUtils acquires an exclusive lock on
`./data/cache-writer.lock` before loading the cache or starting jobs and account
operations. A second worker using the same lock file, or a worker that cannot
acquire the lock, exits with an error. The operating system releases the lock
when the process exits, and the file stays in place for the next startup.

Use a data directory on a filesystem that supports the worker's locking
mechanism. Linux uses `flock`, and macOS uses a native advisory lock. Both
create the lock file with owner-only read/write permissions. Windows uses an
exclusive open on NTFS, and the lock file inherits the directory's permissions.
Keep the directory protected and leave the lock file in place, including during
upgrades and rollback.
Use separate data directories for workers on different operating systems
unless the environments share the same locking mechanism as described in the
[Docker guide](DOCKER.md#bind-mount-permissions). Run a single worker per data
directory on platforms without a cache writer lock.

## Migration

> [!NOTE]
> If you're using this project since the `config.js` file or `config.jsonc` and
you're updating to the latest version, please run the following command to
migrate your configuration to the new format.

```bash
npm run migrate
```

or

```bash
node convert.js
```

## Upgrading to HoYoUtils

Existing config keys, account types (including `termis`), cookieKey references,
API identifiers and cache keys are preserved. Keep config.json5, secrets.json5 (if present), data/ and logs/;
stop the old process before starting HoYoUtils with the same accounts/cache.
Back up those files privately before upgrading. Use `npm ci` after updating the
source. No cache reset or config rename is required for this rebranding.

When upgrading or rolling back, disable automatic restarts of older workers
and stop every worker and configurator using the data or configuration
directories before backing them up or switching versions. On Linux, check
`flock` and permissions for the new worker. Older macOS and Windows
configurators can leave a `.hoyoutils-secrets.lockdir` directory. Remove it
only after stopping them, especially before rolling back.

See [cookie authentication](AUTHENTICATION.md), [character selection](CHARACTERS.md),
[notifications](NOTIFICATIONS.md) and [Docker migration](DOCKER.md#migration).
