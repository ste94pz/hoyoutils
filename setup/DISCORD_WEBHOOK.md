# Discord Webhooks

This is an **OPTIONAL** feature. If you want to receive a Discord notification
when the check-in is successful or any other features that you have enabled, you
can create a Discord webhook and save its URL in the Credentials section of
the guided configurator.

1. Go to edit channel settings. (Create your own server if you don't have one.)

   ![Channel settings](https://i.imgur.com/FWfK3My.png)

2. Go to the "Integrations" tab and click on "Create Webhook".

   ![Integrations tab and Create Webhook
   button](https://i.imgur.com/DnELZJl.png)

3. Create a name for your webhook and click on "Copy Webhook URL".

   ![Webhook name and Copy Webhook URL button](https://i.imgur.com/AkfTTBB.png)

4. Click on "Save Changes".

   ![Save Changes button](https://i.imgur.com/KFYeonU.png)

5. Save the webhook URL in the Credentials section. For manual setup, put the
   URL under `'@secret:platform.3.url'` in `secrets.json5`, using the same key
   as in the configuration. See the [secrets file layout](../docs/INSTALLATION.md#separate-secrets-file).

   Add the platform to the `platforms` list in `config.json5`:

   ```json5
   {
       id: 3,
       active: true,
       type: 'webhook',
       url: '@secret:platform.3.url',
   }
   ```

6. You should receive a Discord notification when the check-in is successful.

   ![Successful check-in
notification](https://github.com/torikushiii/hoyolab-auto/assets/21153445/5c60a56a-f6ee-4d8e-b6ac-4b1df91866ae)

7. And if you enable stamina check or expedition check, you should receive a
   Discord notification when your stamina is above your set threshold or when
   your expedition is done.

   ![Stamina and expedition
notifications](https://github.com/torikushiii/hoyolab-auto/assets/21153445/a9a39b9a-e2aa-46ce-b8bc-ffce5341ada5)
