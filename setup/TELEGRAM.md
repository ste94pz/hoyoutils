# Telegram

This is an **OPTIONAL** feature. If you want to receive a Telegram notification
when the check-in is successful and any other features that you have enabled,
you can create a Telegram bot and paste the value into the `config.json5` file.

1. Go to [@BotFather](https://t.me/BotFather) and type `/newbot`.
2. Create a name for your bot
    - Such as `HoyoLab`
3. Create a username for your bot. (Must end with `bot` or `_bot`)
    - Such as `HoyoLabBot` or `HoyoLab_bot`
4. If all goes well, you should receive a message that will look like this:

    ```text
    Done! Congratulations on your new bot. You will find it at t.me/HoyoLabBot. You can now add a description, about section and profile picture for your bot, see /help for a list of commands. By the way, when you've finished creating your cool bot, ping our Bot Support if you want a better username for it. Just make sure the bot is fully operational before you do this.
    ```

5. On the same message, you will see a `token` that looks like this:

    ```text
    123456789:ABCdefGhIJKlmNoPQRsTUVwxyZ
    ```

6. Paste the `token` into the `token` Telegram  field at the `config.json5`
   file.
7. Next you need to get your `chatId`. You can send a message to
   [@getmyid_bot](https://t.me/getmyid_bot) and it will reply with your
   `chatId`.
8. You will receive a message that will look like this:

    ```text
    Your user ID: 123456789
    ```

9. Paste your user ID into the `chatId` Telegram field at the `config.json5`
   file.
10. You should receive a Telegram notification when the check-in is successful
    and any other features that you have enabled.

## Authorized chat

Commands and interactive code redemption accept updates only from the numeric
chat ID configured as `chatId`, in both polling and webhook mode. Use a private
chat for personal use. A group ID authorizes commands from that group.

## Polling

Each bot token should be used by only one running bot instance. Updates are polled
five seconds after the previous poll completes, with no overlapping requests.
Failures are logged and retried with increasing delays, up to one minute;
Telegram's `retry_after` can extend that delay. Conflicts (HTTP 409) wait at least
30 seconds. Successful polls restore the normal interval. Interactive code
redemption continues polling while waiting for your reply.

HTTP diagnostics redact Telegram bot tokens, Discord webhook tokens, URL login
credentials, query values, and fragments. Existing log files are not rewritten;
if an older log exposed your bot token, revoke it through @BotFather and update
your configuration.

## Webhook

Use webhook mode if Telegram can reach an HTTPS reverse proxy for HoYoUtils.
Add these settings to the Telegram entry in `config.json5`.

```json5
mode: 'webhook',
webhook: {
    url: 'https://bot.example.com/telegram/webhook',
    host: '127.0.0.1',
    port: 8787,
    secretToken: '@secret:platform.2.webhook.secretToken',
},
```

Generate a dedicated secret with `openssl rand -hex 32` and store it under
`'@secret:platform.2.webhook.secretToken'` in `secrets.json5`. Use the same key
in the configuration and the secrets file.
See the [secrets file layout](../docs/INSTALLATION.md#separate-secrets-file). The listener accepts JSON on `POST /telegram/webhook` and
checks the `X-Telegram-Bot-Api-Secret-Token` header.

### Reverse proxy

Use an IPv4-reachable HTTPS virtual host with a trusted certificate, normally
on port 443. Keep the HoYoUtils listener private. With a host proxy and Docker,
set the listener host to `0.0.0.0` inside the container and add
`127.0.0.1:8787:8787` to the instance's published ports in a local Compose
override. If both services run in containers, use a shared private Docker
network without publishing the listener port. Point the proxy at the
HoYoUtils service on that network.

Use one of the following configurations inside the HTTPS virtual host. Check
Telegram's current source networks before configuring the proxy.
[Telegram webhook guide](https://core.telegram.org/bots/webhooks)

If a load balancer sits in front of the proxy, apply the source filter where
the original client IP is visible or recover it only from explicitly trusted
intermediaries. Keep request headers and bodies out of proxy logs.

**Nginx**

```nginx
location = /telegram/webhook {
    satisfy all;
    allow 149.154.160.0/20;
    allow 91.108.4.0/22;
    deny all;
    client_max_body_size 256k;
    proxy_pass http://127.0.0.1:8787;
}
```

**Apache HTTP Server**

```apache
ProxyPassMatch "^(/telegram/webhook)$" "http://127.0.0.1:8787$1"
<LocationMatch "^/telegram/webhook$">
    Require ip 149.154.160.0/20 91.108.4.0/22
    LimitRequestBody 262144
</LocationMatch>
```

### Switch between webhook and polling

Once the proxy is ready, save `mode: 'webhook'` with the public HTTPS address in
`webhook.url`. HoYoUtils starts the listener, pauses polling for the same bot
and registers the URL and secret with Telegram. To return to polling, save
`mode: 'polling'`. HoYoUtils removes the webhook registration before polling
resumes. Both changes keep updates that are still pending at Telegram. If
Telegram rejects the change, the live reload keeps the previous configuration.

Keep the webhook settings when switching modes. With `webhook.url` configured,
HoYoUtils also applies the selected mode at startup. Existing webhook
configurations without a URL continue to use their manual registration until
you add the public URL or switch to polling with a live configuration reload.

Send a command from the configured chat to verify delivery through the proxy.

HoYoUtils acknowledges an update after accepting it into a bounded in-memory
queue. It suppresses recent duplicate IDs and responds with `503` when the
queue is full so Telegram can retry. A process exit can lose updates already
acknowledged and still waiting to be processed.

## Screenshots

Here are some screenshots of the bot in action:

- Stamina Reminder

![image](https://github.com/user-attachments/assets/df403ce3-cf5c-4362-9374-305aa586cf87)

- Notes

![image](https://github.com/user-attachments/assets/465dc4e5-973c-4ca7-a97f-f903ce1e955f)

- Stamina

![image](https://github.com/user-attachments/assets/ce8730cd-25fe-45c4-bb4d-898267df4921)

- Check-in

![image](https://github.com/user-attachments/assets/982a9bbd-0669-4e3e-a5d6-3c5867bfc050)

## Commands

Here's a list of commands that you can use with the bot:

- `/expedition` - Show the current expedition status
- `/notes` - Shows your current in-game notes
- `/stamina` - Shows your current stamina
- `/redeem` - Redeem a code redemption
