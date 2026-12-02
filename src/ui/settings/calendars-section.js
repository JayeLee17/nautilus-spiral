import * as OB from "obsidian";
import { t } from "../../i18n/index.js";
import { getHooks } from "../../core/hooks.js";
import { isValidDiscordWebhook } from "../../core/validation.js";
import { defaultHost } from "../../host/desktop-adapter.js";

/**
 * Render the "Calendars & reminders" settings tab.
 */
export function renderCalendarsSettings(tab, containerEl) {
  const s = tab.plugin.settings;
  const host = tab.plugin.host || defaultHost;
  const macOS = host.isMacDesktop();

  if (macOS) {
    containerEl.createEl("h3", { text: t("settings.macos_calendar") });
    new OB.Setting(containerEl)
      .setName(t("settings.read_macos_calendar"))
      .setDesc(t("settings.place_events_from_the_calendar"))
      .addToggle((tgl) => tgl.setValue(!!s.calendar).onChange(async (v) => {
        s.calendar = v;
        tab.plugin.cal.cache.clear();
        await tab.plugin.saveData(s);
        tab.plugin.refresh();
        tab.display();
      }));
    if (s.calendar) {
      const names = new OB.Setting(containerEl)
        .setName(t("settings.calendars_on_this_mac"))
        .setDesc(t("settings.click_list_to_see_which"));
      names.addButton((b) => b.setButtonText(t("settings.list")).onClick(async () => {
        try {
          const cals = await tab.plugin.cal.call(["--calendars"]);
          names.setDesc(
            cals.map((c) => t("settings.msg_tpl", { v0: c.title, v1: c.source })).join(t("spiral.msg_1"))
            || t("settings.no_calendars_at_all"),
          );
        } catch (e) {
          names.setDesc(String(e.message || e));
        }
      }));
    }
  }

  containerEl.createEl("h3", { text: t("settings.google_calendar") });
  containerEl.createEl("p", { cls: "setting-item-description", text: t("settings.place_events_from_google_calendar") });
  new OB.Setting(containerEl)
    .setName(t("settings.read_google_calendar"))
    .setDesc(t("settings.reads_the_calendars_checked_in"))
    .addToggle((tgl) => tgl.setValue(!!s.googleCal).onChange(async (v) => {
      s.googleCal = v;
      tab.plugin.cal.cache.clear();
      await tab.plugin.saveData(s);
      tab.plugin.refresh();
      tab.display();
    }));

  if (s.googleCal) {
    const g = tab.plugin.gcal;
    new OB.Setting(containerEl)
      .setName(t("settings.client_id"))
      .setDesc(t("settings.looks_like_1234567890_xxxx_apps"))
      .addText((inp) => inp.setValue(s.googleClientId || "").onChange(async (v) => {
        s.googleClientId = v.trim();
        await tab.plugin.saveData(s);
      }));
    new OB.Setting(containerEl)
      .setName(t("settings.client_secret"))
      .setDesc(tab.plugin.secret("google-secret") ? t("settings.already_saved_enter_it_again") : t("settings.once_entered_it_is_stored"))
      .addText((inp) => {
        inp.inputEl.type = "password";
        inp.setPlaceholder(tab.plugin.secret("google-secret") ? "••••••••" : "GOCSPX-…").onChange((v) => {
          if (v.trim()) tab.plugin.secret("google-secret", v.trim());
        });
      });
    const conn = new OB.Setting(containerEl)
      .setName(g.connected() ? t("settings.connected") : t("settings.not_connected"))
      .setDesc(g.connected() ? t("settings.the_authorization_is_kept_in") : t("settings.click_connect_to_open_the"));
    if (g.connected()) {
      conn.addButton((b) => b.setButtonText(t("settings.list_calendars")).onClick(async () => {
        try {
          conn.setDesc(
            (await g.calendars()).map((c) => `${c.title}${c.shown ? "" : t("settings.not_checked_in_google_calendar")}`).join(t("spiral.msg_1"))
            || t("settings.no_calendars_at_all"),
          );
        } catch (e) {
          conn.setDesc(String(e.message || e));
        }
      }));
      conn.addButton((b) => b.setButtonText(t("settings.disconnect")).onClick(() => {
        g.disconnect();
        tab.plugin.cal.cache.clear();
        tab.plugin.refresh();
        tab.display();
      }));
    } else {
      conn.addButton((b) => b.setCta().setButtonText(t("settings.connect")).onClick(async () => {
        b.setDisabled(true).setButtonText(t("settings.waiting_for_authorization_in_the"));
        try {
          await g.connect();
          new OB.Notice(t("settings.google_calendar_connected"));
          tab.plugin.cal.cache.clear();
          tab.plugin.refresh();
        } catch (e) {
          new OB.Notice(t("settings.not_connected_1") + String(e.message || e), 8000);
        }
        tab.display();
      }));
    }
  }

  if ((macOS && s.calendar) || s.googleCal) {
    containerEl.createEl("h3", { text: t("settings.calendar_filters") });
    tab.chipListSetting(containerEl, t("settings.skip_these_calendars"), t("settings.calendar_names_comma_separated_e"), "calendarSkip", {
      placeholder: t("settings.add_item_placeholder"),
    });
  }

  containerEl.createEl("h3", { text: t("settings.reminders_notifications") });
  if (host.capabilities.localAudioFile) {
    if (macOS) {
      tab.textSetting(containerEl, t("settings.reminder_sound_on_this_mac"), t("settings.a_system_sound_name_pop"), "notifySound");
    } else {
      tab.textSetting(containerEl, t("settings.reminder_sound_windows"), t("settings.reminder_sound_windows_desc"), "notifySound");
    }
  }
  const options = tab.advancedSettings(containerEl, t("settings.advanced_reminder_options"));
  getHooks().renderLocalReminderOptions?.(options, tab);

  const hasKeychain = typeof tab.app?.secretStorage?.getSecret === "function";
  const savedWebhook = hasKeychain ? String(tab.plugin.secret("discord-webhook") || "").trim() : "";
  const webhookDesc = (saved) => (!hasKeychain
    ? t("settings.requires_obsidian_1_11_4")
    : saved ? t("settings.saved_in_system_keychain_not") : t("settings.optional_paste_a_discord_channel"));
  let webhookText = null, clearBtn = null;
  const webhookSetting = new OB.Setting(options)
    .setName(t("settings.discord_webhook_reminders"))
    .setDesc(webhookDesc(Boolean(savedWebhook)));
  const syncWebhookUi = (saved) => {
    webhookSetting.setDesc(webhookDesc(saved));
    webhookText?.setPlaceholder(saved ? "••••••••" : "https://discord.com/api/webhooks/…");
    if (clearBtn?.buttonEl) clearBtn.buttonEl.style.display = hasKeychain && saved ? "" : "none";
  };
  webhookSetting
    .addText((inp) => {
      webhookText = inp;
      inp.inputEl.type = "password";
      inp.setPlaceholder(savedWebhook ? "••••••••" : "https://discord.com/api/webhooks/…");
      inp.setDisabled(!hasKeychain);
      inp.onChange((v) => {
        if (!hasKeychain) return;
        const next = v.trim();
        if (!next) {
          inp.inputEl.removeClass("naut-bad-input");
          tab.plugin.secret("discord-webhook", "");
          syncWebhookUi(false);
          return;
        }
        const ok = isValidDiscordWebhook(next);
        inp.inputEl.toggleClass("naut-bad-input", !ok);
        if (ok) {
          tab.plugin.secret("discord-webhook", next);
          syncWebhookUi(true);
        }
      });
    })
    .addButton((b) => {
      b.setButtonText(t("settings.test")).setDisabled(!hasKeychain).onClick(async () => {
        if (!hasKeychain || !isValidDiscordWebhook(tab.plugin.secret("discord-webhook"))) {
          new OB.Notice(t("settings.enter_a_valid_discord_webhook"));
          return;
        }
        const ok = await tab.plugin.toDiscord(t("settings.nautilus_spiral_test_reminder_discord"));
        new OB.Notice(ok ? t("settings.sent_test_message_to_discord") : t("settings.send_failed_check_your_webhook"));
      });
    })
    .addButton((b) => {
      clearBtn = b;
      b.setButtonText(t("settings.clear")).onClick(() => {
        tab.plugin.secret("discord-webhook", "");
        if (webhookText) {
          webhookText.setValue("");
          webhookText.inputEl.removeClass("naut-bad-input");
        }
        syncWebhookUi(false);
      });
    });
  syncWebhookUi(Boolean(savedWebhook));
  getHooks().renderLocalDiscordOption?.(options, tab);
}
