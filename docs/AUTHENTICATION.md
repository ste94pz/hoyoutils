# Cookie authentication and on-demand refresh

[Documentation index](README.md) · [HoYoUtils](../README.md)

For a detailed usage guide, refer to this gist: [Cookie
Guide](https://gist.github.com/torikushiii/59eff33fc8ea89dbc0b2e7652db9d3fd).

The configured cookie must contain `ltoken_v2`, `ltuid_v2` and `ltmid_v2`, even
when `stoken` is present. Redemption also uses `cookie_token_v2`,
`account_id_v2` and `account_mid_v2`.

HoYoUtils starts requests with the current tokens. When an authenticated API
request is explicitly rejected (HTTP `401`, API code `-100`, `-10001`, or
`-1071`, or a recognized login prompt), HoYoUtils can use the account's
`stoken` and `ltmid_v2` to renew `ltoken_v2` and `cookie_token_v2` through
Passport and retry the request once. This applies to game login during startup
and configuration reload, and when the Mimo or Hilichurl event index reports
a signed-out session. For redemption, see the [redemption guide](REDEMPTION.md).

Legacy `crons.updateCookie` and `update-cookie` entries in cron lists are
ignored. Without `stoken`, replace rejected credentials in `secrets.json5`.

A successful refresh updates both tokens in memory across games sharing the
HoYoLAB account. A failed refresh leaves the current cookies unchanged. Each
restart loads the originally configured cookies again. Only one game entry
needs `stoken` for a shared HoYoLAB account.
Concurrent refresh attempts for that account share one request within the
active configuration. Refresh during configuration validation updates candidate accounts.
During regular operation, successful refreshes log the UTC timestamp. The
latest success time is also saved in `data/cache.json` under
`hoyolab:cookie-refresh:<account-id>:last-success`, without cookies or tokens.
A cache-write failure is logged and does not undo a successful refresh.

Keep the configured cookie private. Cookies copied from normal HoYoLAB website
requests usually do not include `stoken`. The optional [HoYoLAB cookie
helper](https://github.com/Smexhy/hoyolab-cookie-helper) obtains it through an
app login flow on Windows, macOS, or Linux. It is a third-party helper and is
only needed to obtain credentials for on-demand refresh.

### Sharing one cookie across games

If several games use the same HoYoLAB login, define the cookie once under
`'@secret:cookie.main'` in `secrets.json5` and use the exact same placeholder
in each game's `cookie` field. See the [secrets file layout](INSTALLATION.md#separate-secrets-file).

```json5
accounts: [
    {
        id: 3,
        active: true,
        type: 'genshin',
        data: [
            {
                cookie: '@secret:cookie.main',
                // ...other options
            },
        ],
    },
],
```

Automatic migration replaces inline cookies and legacy `cookieKey` fields with
explicit placeholders. An unresolved cookie reference stops startup.
