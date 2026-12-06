# Randomized scheduling and request jitter

[Documentation index](README.md) · [HoYoUtils](../README.md)

Each job has one schedule under `crons`: choose `cron`, `interval`, or
`daily-window`. Fixed cron schedules remain the default; existing string values
such as `checkIn: '0 0 0 * * *'` are still supported. Omitted jobs keep their
built-in schedules. Realtime Notes polling is opt-in.

For check-in, missed check-in, code redemption, Mimo, and Realtime Notes polling,
`interval` and `daily-window` draw an independent time for each configured,
supported game. Accounts for the same game use that game's schedule. Each game
tracks its own next run and daily attempt. Independent draws can coincide.

The internal polling jobs `dailiesReminder`, `howlScratchCard`, and
`weekliesReminder` retain their built-in fixed schedules. Schedule objects for
these jobs are rejected; legacy string overrides remain ignored.
Whitelist/blacklist filters apply before schedule validation.

These three reminder jobs automatically select a random time per account within
the remaining part of their existing five-minute window, using the account's
server time or the configured dailies timezone. Choices and attempt markers
persist in the cache; each account receives at most one attempt per reminder and
local date, including failed requests. Polling schedules stay fixed, but
one-shot timers invoke the API at the selected time. A restart reuses the choice
while the window is open; expired windows are skipped.

Mimo/Hilichurl operation pauses (including Hilichurl browse/watch read times)
and shared code redemption cooldown waits automatically add a fresh random delay
of 0–2 seconds to their required minimum waits. Public codes, reward codes,
permanent gift codes and manual redemptions use the same per-account redemption
queue. This also applies when these operations are invoked manually.
Server-requested redemption cooldowns remain a lower bound. Mimo/Hilichurl
rate-limit retry delays, Telegram polling, Diary, and the separate Google Apps
Script implementation are not controlled by these scheduling options.

After a transport error from HoYoLAB, HoYoverse, Telegram, or the public code
feed, HoYoUtils checks connectivity using TLS handshakes to HoYoLAB and Telegram.
These probes send no application data. If both fail, the process shares one
connectivity check every 30 seconds until either host is reachable. Telegram
polling and due jobs then resume. Multiple ticks of a fixed job during
an outage collapse into one run. Randomized daily jobs can resume only while
their window is open. This also applies to the weekly Mimo restock runs.
Jobs already started follow their existing error handling and retry rules at
the job level. A failed send or other write is never queued for replay by the
connectivity check. HTTP responses such as 429 keep their own backoff.

```json5
crons: {
    codeRedeem: { mode: 'interval', min: '30m', max: '1h' },
    checkIn: { mode: 'daily-window', start: '00:30', end: '02:00' },
},
```

Interval bounds accept one or more number/unit pairs: `ms`, `s`, `m`, `h`, `d`,
or `w` (for example `30m`, `1.5h`, `1h30m`, or `1d 2h`). Components are added
together. Days and weeks mean fixed durations of 24 hours and 7 days. Interval
mode enforces a minimum delay of **5 minutes** after completion: both bounds
must be at least `5m`, with `max >= min`. Shorter durations are rejected at
startup, including equivalent values in seconds or milliseconds.

The example selects a new 30–60 minute delay after each game's execution **completes**,
preventing overlap; an expired interval at startup gets a fresh delay. Daily
windows use local process time (`HH:mm`; equal start/end is rejected) and invoke
a job at most once per local date. A saved choice due earlier today runs once on
restart; starting after the window without a saved choice waits until tomorrow.
Timers may run late if the process is busy or suspended.

An end earlier than the start crosses midnight: `checkIn: { mode:
'daily-window', start: '23:00', end: '01:00' }`. Each window permits one attempt
and retains its identity across midnight and restarts. Startup after midnight
uses the remaining part of the active window. A choice due before midnight can
still run until that window ends. To preserve the one-attempt-per-local-date
limit, an attempt after midnight restricts the following window to its next-day
portion.

On upgrade from shared schedules, multi-game jobs draw new times per game and
carry forward recorded daily attempts and window limits.

Schedules and daily attempt markers persist in `data/cache.json`. Keep this file
across restarts and run only one application process per cache; deleting it
resets these protections. Failed daily attempts wait for the next day. Disable
`mimoJitter`/`hilichurlJitter` (set to `0`) before randomizing that job;
combining them is rejected. Whitelist/blacklist rules still apply.

Traveling Mimo draws one extra restock run between **19:00 and midnight UTC+8**
on Monday for Star Rail and Wednesday for ZZZ. This weekly schedule persists
independently of the primary Mimo job, and a missed window is skipped. The
legacy `mimoJitter` setting applies to the primary job only. Each scheduled run
checks the event index. When the game is absent or the event is outside its
reported start and end times, the run skips tasks and shop operations. Automation
resumes on the next scheduled run that finds an active season. Set
`mimoRestock: false` to disable the extra runs.

The setup generator offers all three modes and exports the unified object
format, while preserving imported cron options it does not expose. This feature
provides scheduling variability, not account-safety guarantees.

## Realtime Notes alerts

Set `notesAlerts` on each character's account entry. Omit a statistic or use
an empty list to disable its alerts. The guided configurator accepts the same
thresholds as a comma-separated list.

```json5
notesAlerts: {
    stamina: [180, '90%', '30m', 'full'],
    expedition: [1, '50%', '30m', 'all'],
    realmCurrency: [1500, '90%', '2h', 'full'],
},
```

| Statistic | Games | Thresholds |
| --- | --- | --- |
| `stamina` | Genshin Impact, Honkai: Star Rail, Zenless Zone Zero | Points, percentage of maximum, time until full, `full` |
| `expedition` | Genshin Impact, Honkai: Star Rail | Completed count, percentage of listed expeditions, time until the last expedition finishes, `all` |
| `realmCurrency` | Genshin Impact | Coins, percentage of maximum, time until full, `full` |

A number is an inclusive threshold. Percentages round up to a whole unit.
An empty expedition list cannot trigger a notification. A duration such as
`30m` or `1h30m` is the remaining time until the maximum or the last
expedition finishes. The minimum time threshold is `5m`, and time alerts
require that the maximum or completion is still ahead. Alerts fire once per
observed cycle for each destination. If a response first
confirms several thresholds for the same statistic, one message reports the
observed progress. The condition rearms after HoYoUtils observes it unmet.
A destination that failed can still receive the alert on the next fresh
observation that confirms the condition. Missing fields are unknown and
cannot rearm an alert. Configure each character once per game and region,
including characters selected automatically during sign-in.

HoYoUtils schedules verification from each fresh Realtime Notes response and
checks all enabled thresholds together. Checks due within two minutes can share
one request. Automatic follow-up checks are at least one minute apart per
character. At full stamina, the default rediscovery intervals are just
under 72 minutes for Genshin Impact, 54 minutes for Honkai: Star Rail and
114 minutes for Zenless Zone Zero. These intervals use minimum spends of 10,
10 and 20 points respectively and allow for the first regeneration tick to
occur immediately after the spend. A nearby points or percentage threshold
can require an earlier check if a minimum spend would only just cross it.
Stamina alerts based on time remaining also schedule a check at the expected
end of recovery once their notification window opens.

The scheduler varies check times by up to 30 seconds. It moves rediscovery
checks earlier and verifies predicted thresholds at or shortly after their
expected time. Expedition and realm currency rediscovery use a two-hour
fallback. Any fresh Notes response updates the schedule for that character.
Changes that occur entirely between two observations can go undetected.
Failed requests back off and cached projections never trigger alerts.
Conditions with unknown countdowns still support alerts when a response
confirms their values. Realm currency time-to-full also estimates when to
check coin and percentage thresholds. The returned coin count confirms those
alerts.

At service startup, HoYoUtils schedules a fresh Realtime Notes check per
character with enabled alerts and a notification destination. The first fresh
response sends one alert per matching statistic and destination, including
thresholds already notified before the restart. For example, with stamina
thresholds of 160, 180, and `full`, a reading of 190/200 sends one alert showing
190/200. A reading below 160 sends no stamina alert. Later checks use the
usual per-cycle rules. Reloading the configuration does not repeat the startup
alerts.

Manual `/notes`, `/stamina`, and `/expedition` fetch a fresh response and
share an in-flight request. Existing daily, weekly, lottery, and video store
checks can contribute fresh readings. The Zenless Zone Zero video store check
still uses its own schedule.

Set `crons.notesRefresh` to refresh Realtime Notes periodically for configured
Genshin Impact, Honkai: Star Rail and Zenless Zone Zero characters. Omit the
setting or use `null` to disable polling. Use `notes-refresh` in the cron
whitelist or blacklist.

Choose one of these schedules:

| Mode | Example value for `crons.notesRefresh` |
| --- | --- |
| Fixed cron | `{ mode: 'cron', expression: '0 */30 * * * *' }` |
| Random interval | `{ mode: 'interval', min: '30m', max: '1h' }` |
| Daily random window | `{ mode: 'daily-window', start: '00:30', end: '02:00' }` |

Polling fetches a fresh response for each character, including characters
without smart alerts. It updates the same cache as the manual commands and
shares requests already in flight for that character. Each fresh response also
updates the Smart Alerts schedule and can confirm configured thresholds.

On startup, reload, or when the web configurator opens or saves the file,
HoYoUtils automatically migrates legacy `stamina.check` and `stamina.threshold`,
`expedition.check`, and `realm.check` to smart conditions. An explicit
`notesAlerts` object takes precedence. The migration removes the legacy
account blocks and the `crons.stamina`, `crons.expedition`, and
`crons.realmCurrency` schedules. HoYoUtils validates the migrated settings
before writing. The one-time JSON5 rewrite preserves settings
and discards comments and formatting.
The job names `stamina`, `expedition`, and `realm-currency` still work in
cron whitelists and blacklists for those alerts. Configure additional thresholds
for additional milestones in place of `persistent`.

The guided configurator's **API impact** panel updates from unsaved settings.
It shows the number of enabled smart thresholds and the estimated Realtime Notes
checks per week by game and source. Smart checks use an idle week without other
Notes updates as the reference. The other rows count scheduled opportunities,
including periodic Notes refreshes and the configured video store schedule.
These rows can share responses.
Cache hits and sharing can reduce HTTP calls, while retries or changes in game
state can increase them. The estimate covers Realtime Notes.
