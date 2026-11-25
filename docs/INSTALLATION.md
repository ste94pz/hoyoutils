# Installation and configuration

[Documentation index](README.md) · [HoYoUtils](../README.md)

## Requirements

- [Git](https://git-scm.com/downloads)
- [Node.js](https://nodejs.org/en/) 24 LTS recommended; CI covers 22, 24 and 26.
  Node 20 retains configuration/runtime compatibility but is end-of-life.
- Direct Linux installs require `flock` on `PATH` with support for
  `flock -n <fd>`. The util-linux implementation supports this form.

## Installation

1. Clone `https://github.com/ste94pz/hoyoutils.git` and enter its directory.
   Development uses `main`.
2. Run `npm ci` to install the dependencies.
3. You can configure your config using one of the following methods:

    1. **Using the Setup Script:**
      - For Windows, run the following npm script from the project root:

        ```bash
        npm run setup:windows
        ```

      - For Linux, use this command:

        ```bash
        npm run setup:linux
        ```

      - These commands will automatically open your default web browser to help
        you configure your settings through a web-based interface.

    1. **Manual Configuration:**
      - Copy the `default.config.json5` file to create a `config.json5` file:

        ```bash
        cp default.config.json5 config.json5
        ```

      - Open `config.json5` and update it with your application's configuration
        settings.

4. Follow the instructions in the `default.config.json5` or `config.json5` file.
5. Run the application:

   ```bash
   npm start
   ```

### Separate secrets file

HoYoUtils stores HoYoLAB cookies (including `stoken`), Discord, Telegram and
Gotify tokens, Discord webhook URLs and Telegram webhook secrets in
`secrets.json5`. It always uses the directory containing `config.json5`,
including when the configuration is selected with `CONFIG_PATH`. Set that
variable to an absolute path for a config outside the checkout.

On Unix-like systems, startup automatically migrates a legacy configuration
with inline or shared cookies or platform credentials when `secrets.json5`
is absent. The application writes the secrets with mode `600` before replacing
the main file. Migration requires a writable directory that supports hard
links and a regular configuration file without links. It preserves parsed
settings, rewrites JSON5 without comments and removes credential placeholders.
A config with only placeholders starts without creating or rewriting files,
provided that no active platform or cookie reference requires credentials.

Edit both files with HoYoUtils stopped. In the main file, each migrated account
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
the main file. On Unix-like systems other than Linux, an abrupt shutdown during
migration can leave an empty
`.hoyoutils-secrets.lockdir`. Remove that directory only while every HoYoUtils
process using the configuration is stopped, then retry.

Keep the configuration directory private and back up both files together.
See the [Docker configuration layout](DOCKER.md#configuration-directory).

#### Manual setup on Windows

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
notifications, logs, errors, and the setup generator. An exact regional catalog
(such as `it-ch.js`) takes precedence over the generic language catalog
(`it.js`). English and Italian are included; unsupported software locales and
missing translations fall back to English without changing the configured API
locale. For example, `language: 'ja-jp'` still requests Japanese from HoYoLAB
while the software uses English. Restart the application after changing its
language. Game names, command names, configuration keys, and API-provided text
are not translated by the software.

The setup generator switches language when this field changes or a configuration
is imported, and preserves the locale when exporting. Startup errors before a
configuration can be read remain in English. See [translation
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
│   ├── cache-writer.lock # Persistent lock file on Linux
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

On Linux, HoYoUtils acquires an exclusive lock on `./data/cache-writer.lock`
before loading the cache or starting jobs and account operations. A second
worker using the same lock file, or a worker that cannot acquire the lock,
exits with an error. The operating system releases the lock when the process
exits, and the file stays in place for the next startup.

Use a data directory on a filesystem that supports `flock` for every writer
that can access it. The worker must be able to write to the directory and
open the lock file for reading and writing. HoYoUtils creates the lock file
with owner-only read/write permissions. Keep the directory protected and
leave the lock file in place, including during upgrades and rollback.
Replacing or removing the file during use can allow two writers to start.
On Windows, macOS and other non-Linux runtimes, use a single worker with an
exclusive data directory. Older versions also require exclusive access.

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

When upgrading to a version with the Linux lock, disable automatic restarts
of older workers and stop every worker using the data directory before
backing it up. Check `flock` and permissions for the new worker, then start one
instance. For rollback, stop all locking workers before starting an older one.

See [cookie authentication](AUTHENTICATION.md), [character selection](CHARACTERS.md),
[notifications](NOTIFICATIONS.md) and [Docker migration](DOCKER.md#migration).
