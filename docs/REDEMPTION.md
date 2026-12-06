# Code redemption

[Documentation index](README.md) · [HoYoUtils](../README.md)

Genshin code redemption uses the browser gift endpoint for both commands and
automatic redemption, without DS or native-app headers. The configured language
is sent as a short language code; `sLangKey` remains `en-us`, matching the
observed gift-page requests.

Public codes, event rewards, and manual redemptions share a per-account cooldown
queue. Temporary request failures leave codes pending for the
`code-redeem` job to retry while `redeemCode` is enabled, including when no new
public codes are available.

When a code is submitted and the gift service requests login, HoYoUtils uses
the configured `stoken` to renew credentials and retries that redemption once.
This applies to commands, public codes, and event rewards. A configured
`redeemCode: true` account with missing redemption credentials can also renew
when a code is available. Tears of Themis can renew during login if it needs
the gift cookie to discover the linked character. If renewal is unavailable,
update the configured cookie. Old authentication pauses are reconsidered
when a code is pending.
If recovery fails, automatic attempts for public codes and event rewards wait
30 minutes before using the same cookie again. Updated credentials or an
explicit `/redeem` command can trigger an earlier attempt.

If a real redemption still needs login after recovery, HoYoUtils sends a cookie
alert to the account's allowed Telegram, Discord webhook, and Gotify
destinations. Each destination receives one alert per account and rejected
redemption cookie, even if more codes or redemption paths encounter it.

The periodic `gift-code-redeem` job has been removed. Legacy schedule and
Gotify priority entries are ignored. If you use a cron allowlist, include
`code-redeem` to enable automatic redemption and pending-code retries.
Permanent codes can be submitted with `/redeem`.

HoYoUtils stores successful redemptions and codes reported as already used in
`data/cache.json`, separately for each game, server and character UID. Existing records without a
server still prevent duplicate submissions. Automatic
redemptions skip codes in this history, including event rewards and pending
retries. If you submit a recorded code with `/redeem`, Discord and Telegram
ask before sending another request. Older catalog entries cover several outcomes and remain available
for catalog deduplication.

The first automatic redemption run after upgrade records the currently
configured, resolved characters as the baseline. Characters first observed
after that baseline can receive previously seen public codes that are still
in the current catalog. Automatic redemption settings, credentials and
cooldowns apply. Removed characters retain their recorded history when
reactivated. Accounts absent at the baseline are treated as existing if the
cache already has an individual record, an authentication pause or pending
codes for them. A previously removed character with none of those records
cannot be distinguished from a new one. Existing installations keep their
catalog baseline, pending retries and individual history. The first run of
a fresh installation still seeds the public catalog without redeeming it.
The public-catalog catch-up is adapted from [upstream multiserver redemption](https://github.com/torikushiii/hoyolab-auto/commit/86a52f4c163f4413db3dac53107a3713e3ada8df).

When a redemption fails and the code could still be usable, the bot includes
a code-prefilled link to the official redemption page where available. Sign
in on that page and select the intended character or server before submitting.
Expired, invalid, already-used and usage-limit results omit the link.

Tears of Themis automatic and command redemption share its browser GET endpoint
after looking up the linked character with the account's cookie. Its setup
option is `redeemCode` inside the `termis` account's `data` entry: `true`
enables automatic and command redemption, `false` disables code handling, and
existing configurations without the option keep manual-code notifications and
allow command redemption. The existing public-code baseline/cache is preserved,
so enabling it for a baseline character does not replay previously seen codes. Temporary redemption
failures remain pending for subsequent runs while automatic redemption is
enabled. Honkai Impact 3rd still requires redemption outside the bot; `/redeem`
supports Genshin, HSR, ZZZ and ToT.

If the ToT character cannot be loaded, daily check-in remains available, but the
account is omitted from redemption selectors. Restore the linked
character/redemption cookie, then wait for the configuration reload and reopen
`/redeem` to load its identity.

Honkai: Star Rail and Zenless Zone Zero redemption also use their captured
browser gift endpoints. Their POST requests require the configured cookie's
`_MHYUUID` value as both the browser identity cookie and `device_uuid`; if it is
missing, redemption is skipped and the account needs a newly acquired cookie.
Other account features remain available.

See [authentication](AUTHENTICATION.md) and [character selection](CHARACTERS.md).
Automatic retries respect the existing cache, per-account queue and server
cooldown. Keep data/cache.json when upgrading. Do not assume every catalog code
is valid for your account or that a successful API response proves in-game mail
delivery. Apps Script has its [own history and retry rules](../services/google-script/README.md).
