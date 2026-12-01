import * as OB from "obsidian";
import { t } from "../../i18n/index.js";
import { AI_AGENTS, COLORS, DEFAULTS, EXPERIENCE_PRESETS, matchExperiencePreset } from "../../core/constants.js";
import { aiOn, aiPrimary } from "../../core/ai-core.js";
import { getHooks } from "../../core/hooks.js";
import { formatChipList, mergeChipValues, parseChipTokens, splitList } from "../../core/path-utils.js";
import {
  allSchedulePresets,
  fmtHourClock,
  fmtScheduleHour,
  formatScheduleDesc,
  matchSchedulePreset,
  parseHourClock,
  parseScheduleHour,
  scheduleConflictHint,
} from "../../core/time.js";
import { isValidDiscordWebhook } from "../../core/validation.js";
import {
  GITHUB_ISSUES_URL,
  GITHUB_REPO_URL,
  GITHUB_WIKI_URL,
  ROADMAP_URL,
  isNewerVersion,
} from "../../core/update-check.js";
import { detectObsidianDailyTemplatePath } from "../../core/welcome-guide.js";
import { codexHome } from "../../host/ai-usage.js";
import { defaultHost } from "../../host/desktop-adapter.js";
import { discoverSteamRoot } from "../../host/game-tracker.js";
import { hostManagesPluginUpdates } from "../../host/capabilities.js";
import { VaultTemplatePickerModal } from "../modals/journal-setup-modal.js";
import { SchedulePresetModal } from "../modals/schedule-preset-modal.js";
import { renderReviewSettings } from "./review-section.js";

/**
 * Six-page Obsidian plugin settings tab with sticky TOC and host-gated sections.
 */
export class SpiralSettings extends OB.PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
    this.page = 0;
  }

  hide() {
    this.removeTocScroll?.();
    this.removeTocScroll = null;
    if (this.skipWas !== undefined && this.skipWas !== this.plugin.settings.calendarSkip) {
      this.plugin.cal.cache.clear();
      this.plugin.refresh();
    }
    this.skipWas = undefined;
  }

  display() {
    const { containerEl } = this;
    this.removeTocScroll?.();
    if (this.skipWas === undefined) this.skipWas = this.plugin.settings.calendarSkip;
    const scrollTop = containerEl.scrollTop;
    containerEl.empty();
    containerEl.addClass("naut-settings");
    if (containerEl.ownerDocument && containerEl.ownerDocument !== document) {
      this.plugin.applyColors?.(containerEl.ownerDocument);
    }

    const pages = [
      [t("settings.schedule_daily_notes"), this.renderSchedule],
      [t("settings.calendars_reminders"), this.renderCalendars],
      [t("settings.display_appearance"), this.renderDisplay],
      [t("settings.review_timing"), this.renderReview],
      [t("settings.agents_activity"), this.renderActivity],
      [t("settings.about"), this.renderAbout],
    ];
    const header = containerEl.createDiv({ cls: "naut-settings-header" });
    const tabs = header.createEl("nav", { cls: "naut-settings-tabs", attr: { "aria-label": t("settings.settings_pages") } });
    pages.forEach(([label], index) => {
      const button = tabs.createEl("button", { text: label, attr: { type: "button" } });
      if (index === this.page) button.setAttribute("aria-current", "page");
      button.onclick = () => {
        if (this.page === index) return;
        this.page = index;
        containerEl.scrollTop = 0;
        this.display();
        containerEl.querySelector('.naut-settings-tabs [aria-current="page"]')?.focus({ preventScroll: true });
      };
    });

    const label = t("settings.on_this_page");
    const toc = header.createEl("nav", { cls: "naut-settings-toc", attr: { "aria-label": label } });
    toc.createSpan({ text: label });
    const body = containerEl.createDiv({ cls: "naut-settings-body" });
    pages[this.page][1].call(this, body);
    this.renderToc(toc, header, [...body.querySelectorAll(":scope > h3")], scrollTop);
  }

  renderToc(toc, header, headings, scrollTop) {
    const { containerEl } = this;
    if (!headings.length) {
      toc.style.display = "none";
      containerEl.scrollTop = scrollTop;
      this.removeTocScroll = null;
      return;
    }
    toc.style.display = "";
    let active = -1;
    let lastJumpTop = null;
    const setActive = (index) => {
      if (index === active) return;
      buttons[active]?.removeAttribute("aria-current");
      buttons[index]?.setAttribute("aria-current", "location");
      active = index;
    };
    const buttons = headings.map((heading, index) => {
      const button = toc.createEl("button", { text: heading.textContent, attr: { type: "button" } });
      button.onclick = () => {
        const offset = containerEl.getBoundingClientRect().top + containerEl.clientTop + header.offsetHeight + 10;
        containerEl.scrollTop = index === 0 ? 0 : containerEl.scrollTop + heading.getBoundingClientRect().top - offset;
        lastJumpTop = containerEl.scrollTop;
        setActive(index);
      };
      return button;
    });
    const onScroll = () => {
      const top = containerEl.scrollTop;
      if (lastJumpTop !== null && Math.abs(top - lastJumpTop) < 1) return;
      lastJumpTop = null;
      if (top > 1 && top + containerEl.clientHeight >= containerEl.scrollHeight - 1) {
        setActive(headings.length - 1);
        return;
      }
      const threshold = header.getBoundingClientRect().bottom + 16;
      let index = 0;
      while (index + 1 < headings.length && headings[index + 1].getBoundingClientRect().top <= threshold) index++;
      setActive(index);
    };
    containerEl.scrollTop = scrollTop;
    onScroll();
    containerEl.addEventListener("scroll", onScroll, { passive: true });
    this.removeTocScroll = () => containerEl.removeEventListener("scroll", onScroll);
  }

  advancedSettings(containerEl, label) {
    const details = containerEl.createEl("details", { cls: "naut-settings-advanced" });
    details.createEl("summary", { text: label });
    return details;
  }

  textSetting(containerEl, name, desc, key) {
    const s = this.plugin.settings;
    return new OB.Setting(containerEl).setName(name).setDesc(desc).addText((inp) => inp
      .setValue(s[key])
      .onChange(async (v) => {
        s[key] = v.trim();
        await this.plugin.saveData(s);
        this.plugin.refresh();
      }));
  }

  chipListSetting(containerEl, name, desc, key, {
    tone = "",
    placeholder = "",
    defaultValue,
    validate = null,
    normalize = null,
    after = null,
  } = {}) {
    const s = this.plugin.settings;
    const setting = new OB.Setting(containerEl).setName(name).setDesc(desc);
    const settingEl = setting.settingEl || setting.el;
    const controlEl = setting.controlEl || settingEl;
    settingEl.addClass?.("naut-setting-chips");

    const box = controlEl.createDiv({ cls: "naut-chips-box" });
    const listEl = box.createSpan({ cls: "naut-chips-list" });
    const inputEl = box.createEl("input", {
      cls: "naut-chips-input",
      attr: { type: "text", placeholder: placeholder || t("settings.add_item_placeholder") },
    });

    const hasDefault = defaultValue !== undefined;
    const defaultNorm = hasDefault ? formatChipList(splitList(defaultValue)) : "";
    let resetBtn = null;
    if (hasDefault) {
      resetBtn = controlEl.createEl("button", {
        cls: "naut-chips-reset clickable-icon",
        attr: { type: "button", "aria-label": t("settings.restore_default"), title: t("settings.restore_default") },
      });
      if (typeof OB.setIcon === "function") OB.setIcon(resetBtn, "rotate-ccw");
      else resetBtn.textContent = "↺";
    }

    let items = splitList(s[key]);
    let composing = false;

    const setBad = (bad) => {
      if (typeof box.toggleClass === "function") box.toggleClass("naut-bad-input", bad);
      else box.classList?.toggle?.("naut-bad-input", bad);
    };

    const syncResetBtn = () => {
      if (!resetBtn) return;
      resetBtn.style.display = formatChipList(items) === defaultNorm ? "none" : "";
    };

    const persist = async (nextItems) => {
      items = nextItems;
      s[key] = formatChipList(items);
      renderChips();
      await this.plugin.saveData(s);
      if (after) await after(s[key]);
      this.plugin.refresh();
    };

    const renderChips = () => {
      listEl.empty();
      items.forEach((token, idx) => {
        const chip = listEl.createSpan({ cls: `naut-chip${tone ? ` is-${tone}` : ""}` });
        if (tone === "prio") chip.createSpan({ cls: "naut-chip-dot", attr: { "aria-hidden": "true" } });
        chip.createSpan({ cls: "naut-chip-text", text: token });
        const rm = chip.createEl("button", {
          cls: "naut-chip-x",
          text: "×",
          attr: { type: "button", "aria-label": t("settings.remove_item_tpl", { v0: token }) },
        });
        rm.onclick = (e) => {
          e.preventDefault();
          e.stopPropagation();
          persist(items.filter((_, j) => j !== idx));
        };
      });
      syncResetBtn();
    };

    const commitTokens = (raw) => {
      const tokens = parseChipTokens(raw);
      if (!tokens.length) {
        setBad(false);
        return true;
      }
      if (validate && tokens.some((tok) => !validate(tok))) {
        setBad(true);
        return false;
      }
      const normalized = normalize ? tokens.map((tok) => normalize(tok)) : tokens;
      setBad(false);
      const merged = mergeChipValues(items, normalized);
      inputEl.value = "";
      if (merged.changed) persist(merged.items);
      return true;
    };

    inputEl.addEventListener("compositionstart", () => { composing = true; });
    inputEl.addEventListener("compositionend", () => { composing = false; });
    inputEl.addEventListener("keydown", (e) => {
      if (composing) return;
      if (e.key === "Enter") {
        e.preventDefault();
        commitTokens(inputEl.value);
      } else if (e.key === "Backspace" && !inputEl.value && items.length) {
        e.preventDefault();
        persist(items.slice(0, -1));
      }
    });
    inputEl.addEventListener("input", () => {
      if (composing) return;
      const val = inputEl.value;
      setBad(false);
      const sepMatch = /^(.*)([,，\r\n])([^,，\r\n]*)$/.exec(val);
      if (!sepMatch) return;
      const head = sepMatch[1];
      const tail = sepMatch[3];
      const tokens = parseChipTokens(head);
      if (validate && tokens.some((tok) => !validate(tok))) {
        setBad(true);
        return;
      }
      const normalized = normalize ? tokens.map((tok) => normalize(tok)) : tokens;
      const merged = mergeChipValues(items, normalized);
      inputEl.value = tail;
      if (merged.changed) persist(merged.items);
    });
    inputEl.addEventListener("blur", () => {
      if (!inputEl.value.trim()) {
        inputEl.value = "";
        setBad(false);
        return;
      }
      if (!commitTokens(inputEl.value)) {
        inputEl.value = "";
        setBad(false);
      }
    });

    box.addEventListener?.("click", (e) => {
      if (e.target?.tagName !== "BUTTON") inputEl.focus?.();
    });
    if (resetBtn) {
      resetBtn.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        inputEl.value = "";
        setBad(false);
        persist(splitList(defaultValue));
      };
    }

    renderChips();
    return setting;
  }

  numberSetting(containerEl, name, desc, key, min, max, { after = null } = {}) {
    const s = this.plugin.settings;
    return new OB.Setting(containerEl).setName(name).setDesc(desc).addText((inp) => {
      inp.setValue(String(s[key])).onChange(async (v) => {
        const n = Number(v);
        const ok = Number.isFinite(n) && n >= min && n <= max;
        inp.inputEl.toggleClass("naut-bad-input", !ok);
        if (!ok) return;
        s[key] = n;
        await this.plugin.saveData(s);
        if (after) await after(n);
        this.plugin.refresh();
      });
      inp.inputEl.addEventListener("blur", () => {
        inp.inputEl.removeClass("naut-bad-input");
        inp.setValue(String(s[key]));
      });
    });
  }

  toggleSetting(containerEl, name, desc, key, { defaultOn = false, redraw = false, after } = {}) {
    const s = this.plugin.settings;
    return new OB.Setting(containerEl).setName(name).setDesc(desc).addToggle((tgl) => tgl
      .setValue(defaultOn ? s[key] !== false : !!s[key])
      .onChange(async (v) => {
        s[key] = v;
        await this.plugin.saveData(s);
        if (after) await after(v);
        this.plugin.refresh();
        if (redraw) this.display();
      }));
  }

  renderSchedule(containerEl) {
    const s = this.plugin.settings;
    containerEl.createEl("h3", { text: t("settings.schedule") });
    let warnEl = null;
    const updateWarn = () => {
      if (!warnEl) return;
      const msg = scheduleConflictHint(s);
      warnEl.setText(msg);
      warnEl.style.display = msg ? "" : "none";
    };
    const presetRow = new OB.Setting(containerEl)
      .setName(t("settings.schedule_preset"))
      .setDesc(t("settings.presets_only_set_your_default"));
    const presetBtns = [];
    const syncPresetBtns = () => {
      const cur = matchSchedulePreset(s);
      for (const { p, btn } of presetBtns) {
        if (cur?.id === p.id) btn.setCta();
        else btn.removeCta();
      }
    };
    for (const p of allSchedulePresets(s)) {
      presetRow.addButton((b) => {
        b.setButtonText(p.name).setTooltip(p.desc || formatScheduleDesc(p));
        presetBtns.push({ p, btn: b });
        b.onClick(async () => {
          await this.plugin.applySchedule(p);
          this.display();
        });
      });
    }
    presetRow.addButton((b) => {
      b.setButtonText(t("settings.custom")).setTooltip(t("settings.custom_schedule_manage_presets"))
        .onClick(() => new SchedulePresetModal(this.app, this.plugin, () => this.display()).open());
    });
    syncPresetBtns();

    const fmtBoundHour = (h) => (Math.abs(h - Math.round(h)) < 1e-6 ? String(Math.round(h)) : fmtScheduleHour(h));
    const schedHour = (name, desc, key, min, max, check) => new OB.Setting(containerEl).setName(name).setDesc(desc).addText((inp) => {
      inp.setValue(fmtBoundHour(s[key])).onChange(async (v) => {
        const n = parseScheduleHour(v, { min, max });
        const ok = n != null && (!check || check(n));
        inp.inputEl.toggleClass("naut-bad-input", !ok);
        if (!ok) return;
        s[key] = n;
        this.plugin.pastDayCache?.clear();
        await this.plugin.saveData(s);
        syncPresetBtns();
        updateWarn();
        this.plugin.refresh();
      });
      inp.inputEl.addEventListener("blur", () => {
        inp.inputEl.removeClass("naut-bad-input");
        inp.setValue(fmtBoundHour(s[key]));
      });
    });
    schedHour(t("settings.day_starts_at"), t("settings.default_spiral_start_0_23"), "dayStart", 0, 23.99, (n) => n < (Number(s.dayEnd) || 24));
    schedHour(t("settings.day_ends_at"), t("settings.default_spiral_end_supports_24"), "dayEnd", 1, 36, (n) => n > (Number(s.dayStart) || 0));

    new OB.Setting(containerEl)
      .setName(t("settings.daily_note_cutoff"))
      .setDesc(t("settings.before_this_time_it_still"))
      .addText((inp) => {
        inp.setPlaceholder("00:00").setValue(fmtHourClock(s.dayCutoff ?? 0)).onChange(async (v) => {
          const h = parseHourClock(v);
          inp.inputEl.toggleClass("naut-bad-input", h == null);
          if (h == null || s.dayCutoff === h) return;
          s.dayCutoff = h;
          this.plugin.pastDayCache?.clear();
          await this.plugin.saveData(s);
          syncPresetBtns();
          updateWarn();
          this.plugin.app.workspace.trigger("nautilus-spiral:day-cutoff-changed");
          this.plugin.refresh();
        });
        inp.inputEl.addEventListener("blur", () => {
          inp.inputEl.removeClass("naut-bad-input");
          inp.setValue(fmtHourClock(s.dayCutoff ?? 0));
        });
      });
    warnEl = containerEl.createDiv({ cls: "naut-proj-note naut-setting-warn" });
    updateWarn();

    containerEl.createEl("h3", { text: t("settings.daily_notes") });
    const det = this.plugin.journalDetect();
    const auto = s.journalAuto !== false;
    new OB.Setting(containerEl)
      .setName(t("settings.find_today_s_daily_note"))
      .setDesc(t("settings.follows_obsidian_s_daily_notes_tpl", {
        v0: det.folder ? det.folder + "/" : t("settings.vault_root"),
        v1: det.format,
        v2: det.from,
      }))
      .addToggle((tgl) => tgl.setValue(auto).onChange(async (v) => {
        s.journalAuto = v;
        if (v) {
          const d2 = this.plugin.journalDetect();
          s.folder = d2.folder;
          s.format = d2.format;
        }
        await this.plugin.saveData(s);
        this.plugin.refresh();
        this.display();
      }));

    const jt = (name, desc, key) => new OB.Setting(containerEl).setName(name).setDesc(desc).addText((inp) => inp
      .setValue(s[key])
      .onChange(async (v) => {
        s[key] = v.trim();
        s.journalAuto = false;
        await this.plugin.saveData(s);
        this.plugin.refresh();
        this.display();
      }));
    jt(t("settings.daily_note_folder"), t("settings.filled_in_stop_auto_detecting"), "folder");
    jt(t("settings.daily_note_file_name_format"), t("settings.moment_js_format_e_g"), "format");

    const jp = this.plugin.getJournalPolicy();
    const hasDeck = !!this.plugin.agentDeck?.();
    const obsTpl = detectObsidianDailyTemplatePath(this.app);
    new OB.Setting(containerEl)
      .setName(t("settings.daily_note_creation"))
      .setDesc(hasDeck ? t("settings.shared_with_agent_deck_manual") : t("settings.what_to_do_when_today"))
      .addDropdown((d) => d
        .addOption("auto", t("settings.auto_create"))
        .addOption("manual", t("settings.create_manually"))
        .setValue(jp.mode === "manual" ? "manual" : "auto")
        .onChange(async (v) => { await this.plugin.updateJournalPolicy({ mode: v, configured: true }); this.display(); }))
      .addButton((b) => b
        .setButtonText(t("settings.open_setup_wizard"))
        .onClick(async () => {
          const res = await this.plugin.promptJournalPolicyIfNeeded({ manualTrigger: true });
          if (res?.saved && res?.policy?.mode === "auto") {
            const d = this.plugin.today();
            const path = this.plugin.journalPath(d);
            if (!this.app.vault.getAbstractFileByPath(path)) {
              await this.plugin.openToday(true);
            }
          }
          this.display();
        }));

    if (jp.mode !== "manual") {
      new OB.Setting(containerEl)
        .setName(t("settings.daily_note_template"))
        .setDesc(t("settings.template_used_when_auto_creating"))
        .addDropdown((d) => d
          .addOption("obsidian", obsTpl ? t("settings.follow_obsidian_template_tpl", { v0: obsTpl }) : t("settings.follow_obsidian_template_none"))
          .addOption("file", t("settings.vault_template_file"))
          .addOption("custom", t("settings.custom_template_text"))
          .addOption("none", t("settings.blank_default_frontmatter"))
          .setValue(jp.templateSource || "obsidian")
          .onChange(async (v) => { await this.plugin.updateJournalPolicy({ templateSource: v, configured: true }); this.display(); }));
      if (jp.templateSource === "file") {
        new OB.Setting(containerEl)
          .setName(t("settings.template_file_path"))
          .setDesc(t("settings.choose_a_markdown_file_in"))
          .addText((inp) => inp
            .setPlaceholder("Templates/Daily.md")
            .setValue(jp.templatePath || "")
            .onChange(async (v) => { await this.plugin.updateJournalPolicy({ templatePath: v.trim(), configured: true }); }))
          .addButton((b) => b
            .setButtonText(t("modals.choose_file"))
            .onClick(() => new VaultTemplatePickerModal(this.app, async (f) => {
              await this.plugin.updateJournalPolicy({ templatePath: f.path, configured: true });
              this.display();
            }).open()));
      } else if (jp.templateSource === "custom") {
        const taSetting = new OB.Setting(containerEl)
          .setName(t("settings.template_content"))
          .setDesc(t("settings.enter_template_body_supports_title"));
        taSetting.addTextArea((ta) => {
          ta.setPlaceholder(t("settings.date_date_yyyy_mm_dd"));
          ta.setValue(jp.templateText || "");
          ta.inputEl.rows = 4;
          ta.inputEl.addClass("naut-jpolicy-ta");
          ta.onChange(async (v) => { await this.plugin.updateJournalPolicy({ templateText: v, configured: true }); });
        });
      }
    }

    if (hasDeck) {
      new OB.Setting(containerEl)
        .setName(t("settings.ai_auto_log_placement"))
        .setDesc(t("settings.where_agent_deck_inserts_its"))
        .addDropdown((d) => d
          .addOption("bottom", t("settings.bottom_of_note_default"))
          .addOption("top", t("settings.top_of_note_below_frontmatter"))
          .addOption("after-heading", t("settings.under_a_heading"))
          .addOption("placeholder", t("settings.at_template_ai_placeholder"))
          .setValue(jp.aiPlacement || "bottom")
          .onChange(async (v) => { await this.plugin.updateJournalPolicy({ aiPlacement: v, configured: true }); this.display(); }));
      if (jp.aiPlacement === "after-heading") {
        new OB.Setting(containerEl)
          .setName(t("settings.target_heading"))
          .setDesc(t("settings.heading_from_your_template_e"))
          .addText((inp) => inp
            .setPlaceholder(t("settings.ai_log"))
            .setValue(jp.aiAnchorHeading || "")
            .onChange(async (v) => { await this.plugin.updateJournalPolicy({ aiAnchorHeading: v.trim(), configured: true }); }));
      }
    }

    containerEl.createEl("h3", { text: t("settings.task_scheduling") });
    this.numberSetting(containerEl, t("settings.default_task_length_minutes"), t("settings.used_for_tasks_without_a"), "defaultDur", 1, 240);
    this.toggleSetting(containerEl, t("settings.run_doing_tasks_in_parallel"), t("settings.several_doing_tasks_all_start"), "parallelDoing", { defaultOn: true });
    this.toggleSetting(containerEl, t("settings.split_tasks_across_events"), t("settings.split_tasks_across_events_desc"), "splitTasks", {
      defaultOn: true,
      redraw: true,
      after: () => { this.plugin.pastDayCache?.clear(); this.plugin.refreshCapacity(); },
    });
    if (s.splitTasks !== false) {
      this.numberSetting(containerEl, t("settings.shortest_chunk_minutes"), t("settings.when_events_split_a_task"), "minChunk", 0, 240);
    }
    this.toggleSetting(containerEl, t("settings.top_level_budget_only"), t("settings.top_level_budget_only_desc"), "topLevelBudgetOnly", {
      after: () => { this.plugin.pastDayCache?.clear(); this.plugin.spiralJournalCache?.clear?.(); this.plugin.refreshCapacity(); },
    });
    this.toggleSetting(containerEl, t("settings.respect_journal_event_order"), t("settings.when_on_open_to_dos"), "respectEventOrder", {
      after: () => this.plugin.pastDayCache?.clear(),
    });

    containerEl.createEl("h3", { text: t("settings.hard_rules_today_s_note") });
    this.numberSetting(containerEl, t("settings.max_doing_at_once"), t("settings.when_one_more_starts_the"), "doingLimit", 0, 20);
    this.numberSetting(containerEl, t("settings.pause_doing_after_idle_hours"), t("settings.if_neither_the_line_nor"), "staleHours", 0, 48);
  }

  renderCalendars(containerEl) {
    const s = this.plugin.settings;
    const host = this.plugin.host || defaultHost;
    const macOS = host.isMacDesktop();

    if (macOS) {
      containerEl.createEl("h3", { text: t("settings.macos_calendar") });
      new OB.Setting(containerEl)
        .setName(t("settings.read_macos_calendar"))
        .setDesc(t("settings.place_events_from_the_calendar"))
        .addToggle((tgl) => tgl.setValue(!!s.calendar).onChange(async (v) => {
          s.calendar = v;
          this.plugin.cal.cache.clear();
          await this.plugin.saveData(s);
          this.plugin.refresh();
          this.display();
        }));
      if (s.calendar) {
        const names = new OB.Setting(containerEl)
          .setName(t("settings.calendars_on_this_mac"))
          .setDesc(t("settings.click_list_to_see_which"));
        names.addButton((b) => b.setButtonText(t("settings.list")).onClick(async () => {
          try {
            const cals = await this.plugin.cal.call(["--calendars"]);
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
        this.plugin.cal.cache.clear();
        await this.plugin.saveData(s);
        this.plugin.refresh();
        this.display();
      }));

    if (s.googleCal) {
      const g = this.plugin.gcal;
      new OB.Setting(containerEl)
        .setName(t("settings.client_id"))
        .setDesc(t("settings.looks_like_1234567890_xxxx_apps"))
        .addText((inp) => inp.setValue(s.googleClientId || "").onChange(async (v) => {
          s.googleClientId = v.trim();
          await this.plugin.saveData(s);
        }));
      new OB.Setting(containerEl)
        .setName(t("settings.client_secret"))
        .setDesc(this.plugin.secret("google-secret") ? t("settings.already_saved_enter_it_again") : t("settings.once_entered_it_is_stored"))
        .addText((inp) => {
          inp.inputEl.type = "password";
          inp.setPlaceholder(this.plugin.secret("google-secret") ? "••••••••" : "GOCSPX-…").onChange((v) => {
            if (v.trim()) this.plugin.secret("google-secret", v.trim());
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
          this.plugin.cal.cache.clear();
          this.plugin.refresh();
          this.display();
        }));
      } else {
        conn.addButton((b) => b.setCta().setButtonText(t("settings.connect")).onClick(async () => {
          b.setDisabled(true).setButtonText(t("settings.waiting_for_authorization_in_the"));
          try {
            await g.connect();
            new OB.Notice(t("settings.google_calendar_connected"));
            this.plugin.cal.cache.clear();
            this.plugin.refresh();
          } catch (e) {
            new OB.Notice(t("settings.not_connected_1") + String(e.message || e), 8000);
          }
          this.display();
        }));
      }
    }

    if ((macOS && s.calendar) || s.googleCal) {
      containerEl.createEl("h3", { text: t("settings.calendar_filters") });
      this.chipListSetting(containerEl, t("settings.skip_these_calendars"), t("settings.calendar_names_comma_separated_e"), "calendarSkip", {
        placeholder: t("settings.add_item_placeholder"),
      });
    }

    containerEl.createEl("h3", { text: t("settings.reminders_notifications") });
    if (host.capabilities.localAudioFile) {
      if (macOS) {
        this.textSetting(containerEl, t("settings.reminder_sound_on_this_mac"), t("settings.a_system_sound_name_pop"), "notifySound");
      } else {
        this.textSetting(containerEl, t("settings.reminder_sound_windows"), t("settings.reminder_sound_windows_desc"), "notifySound");
      }
    }
    const options = this.advancedSettings(containerEl, t("settings.advanced_reminder_options"));
    getHooks().renderLocalReminderOptions?.(options, this);

    const hasKeychain = typeof this.app?.secretStorage?.getSecret === "function";
    const savedWebhook = hasKeychain ? String(this.plugin.secret("discord-webhook") || "").trim() : "";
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
            this.plugin.secret("discord-webhook", "");
            syncWebhookUi(false);
            return;
          }
          const ok = isValidDiscordWebhook(next);
          inp.inputEl.toggleClass("naut-bad-input", !ok);
          if (ok) {
            this.plugin.secret("discord-webhook", next);
            syncWebhookUi(true);
          }
        });
      })
      .addButton((b) => {
        b.setButtonText(t("settings.test")).setDisabled(!hasKeychain).onClick(async () => {
          if (!hasKeychain || !isValidDiscordWebhook(this.plugin.secret("discord-webhook"))) {
            new OB.Notice(t("settings.enter_a_valid_discord_webhook"));
            return;
          }
          const ok = await this.plugin.toDiscord(t("settings.nautilus_spiral_test_reminder_discord"));
          new OB.Notice(ok ? t("settings.sent_test_message_to_discord") : t("settings.send_failed_check_your_webhook"));
        });
      })
      .addButton((b) => {
        clearBtn = b;
        b.setButtonText(t("settings.clear")).onClick(() => {
          this.plugin.secret("discord-webhook", "");
          if (webhookText) {
            webhookText.setValue("");
            webhookText.inputEl.removeClass("naut-bad-input");
          }
          syncWebhookUi(false);
        });
      });
    syncWebhookUi(Boolean(savedWebhook));
    getHooks().renderLocalDiscordOption?.(options, this);
  }

  renderDisplay(containerEl) {
    const s = this.plugin.settings;
    const host = this.plugin.host || defaultHost;
    const desktop = host.isDesktop();
    const macOS = host.capabilities.platform === "darwin";

    containerEl.createEl("h3", { text: t("settings.spiral_display") });
    const expBtns = [];
    const syncExpBtns = () => {
      const cur = matchExperiencePreset(s);
      for (const { p, btn } of expBtns) cur?.id === p.id ? btn.setCta() : btn.removeCta();
    };
    {
      const expRow = new OB.Setting(containerEl)
        .setName(t("settings.experience_preset"))
        .setDesc(t("settings.experience_preset_desc"));
      for (const preset of EXPERIENCE_PRESETS) {
        expRow.addButton((b) => {
          b.setButtonText(preset.name).setTooltip(preset.desc);
          expBtns.push({ p: preset, btn: b });
          b.onClick(async () => {
            Object.assign(s, preset.values);
            this.plugin.pastDayCache?.clear();
            await this.plugin.saveData(s);
            this.plugin.refresh();
            this.plugin.refreshCapacity();
            this.display();
          });
        });
      }
      syncExpBtns();
    }
    this.toggleSetting(containerEl, t("settings.show_pomodoro_bar"), t("settings.show_pomodoro_bar_desc"), "showPomodoro", { defaultOn: true, after: syncExpBtns });
    this.toggleSetting(containerEl, t("settings.show_unrecorded_time"), t("settings.past_time_with_no_event"), "showUnrecorded", { defaultOn: true, after: syncExpBtns });
    {
      const options = this.advancedSettings(containerEl, t("settings.progress_shortcuts"));
      new OB.Setting(options)
        .setName(t("settings.progress_quick_step"))
        .setDesc(t("settings.percentage_step_for_shift_click"))
        .addDropdown((d) => d
          .addOption("25", t("settings.25_4_steps"))
          .addOption("10", t("settings.10_10_steps"))
          .setValue(String(s.progressStep || 25))
          .onChange(async (v) => {
            s.progressStep = Number(v) || 25;
            await this.plugin.saveData(s);
            this.plugin.refresh();
          }));
    }

    containerEl.createEl("h3", { text: t("settings.colors") });
    containerEl.createEl("p", { cls: "setting-item-description", text: t("settings.colors_of_each_kind_of") });
    const colorDesc = {
      main: t("settings.tasks_whose_block_carries_a"),
      event: t("settings.events_with_a_time_written"),
      task: t("settings.all_other_to_dos"),
      prio: t("settings.tasks_with_an_important_marker"),
      ...(getHooks().extraColorDescriptions || {}),
      game: t("settings.gaming_time_on_the_innermost"),
    };
    for (const [k, [name, d]] of Object.entries(COLORS)) {
      if (k === "game" && !(host.capabilities.gameTracking && s.trackGames)) continue;
      const set = async (v) => {
        s.colors = Object.assign({}, s.colors);
        if (v && v.toLowerCase() !== d) s.colors[k] = v;
        else delete s.colors[k];
        await this.plugin.saveData(s);
        this.plugin.applyColors();
        if (containerEl.ownerDocument && containerEl.ownerDocument !== document) {
          this.plugin.applyColors(containerEl.ownerDocument);
        }
      };
      new OB.Setting(containerEl)
        .setName(name)
        .setDesc(colorDesc[k])
        .addColorPicker((c) => c.setValue((s.colors || {})[k] || d).onChange(set))
        .addExtraButton((b) => b.setIcon("rotate-ccw").setTooltip(t("settings.restore_default")).onClick(async () => {
          await set("");
          this.display();
        }));
      if (k === "prio") {
        this.chipListSetting(
          containerEl,
          t("settings.important_markers"),
          t("settings.tasks_containing_any_of_these"),
          "priorityMarkers",
          {
            tone: "prio",
            defaultValue: DEFAULTS.priorityMarkers,
            placeholder: t("settings.add_marker_placeholder"),
          },
        );
      }
    }

    containerEl.createEl("h3", { text: t("settings.mainline") });
    this.toggleSetting(containerEl, t("config.mainline"), t("settings.tasks_whose_block_carries_a_1"), "showMain", {
      defaultOn: true,
      redraw: true,
      after: () => this.plugin.refreshCapacity(),
    });
    if (s.showMain !== false) {
      this.toggleSetting(containerEl, t("settings.require_main_goal"), t("settings.require_main_goal_desc"), "requireMainGoal", { defaultOn: true, after: syncExpBtns });
      this.chipListSetting(containerEl, t("settings.mainline_reminder_times"), t("settings.at_these_times_if_the"), "mainNudge", {
        defaultValue: DEFAULTS.mainNudge,
        placeholder: t("settings.add_time_placeholder"),
        validate: (v) => parseHourClock(v) != null,
        normalize: (v) => fmtHourClock(parseHourClock(v)),
      });
    }

    containerEl.createEl("h3", { text: t("settings.status_sound_startup") });
    this.toggleSetting(containerEl, t("settings.status_bar"), t("settings.a_permanent_item_at_the"), "statusBar", {
      defaultOn: true,
      redraw: true,
      after: () => this.plugin.refreshCapacity(),
    });
    if (s.statusBar !== false) {
      const options = this.advancedSettings(containerEl, t("settings.status_bar_timer_alerts"));
      this.numberSetting(options, t("settings.highlight_continuous_work_after_minutes"), t("settings.after_working_on_one_thing"), "pomoMinutes", 0, 600);
      this.numberSetting(options, t("settings.forgotten_timer_reminder_minutes"), t("settings.after_a_timer_has_run"), "forgottenMinutes", 0, 1440);
    }
    this.toggleSetting(containerEl, t("settings.ui_sounds"), t("settings.a_very_soft_synthesized_sound"), "uiSound", {
      defaultOn: true,
      after: (v) => { if (v) this.plugin.sound("done"); },
    });
    this.toggleSetting(containerEl, t("settings.open_today_s_note_on"), t("settings.today_follows_the_daily_note"), "openTodayOnStartup", { defaultOn: true });
    this.toggleSetting(containerEl, t("settings.show_nautilus_spiral_in_the"), t("settings.expands_the_left_sidebar_and"), "revealOnStartup", { defaultOn: true });

    if (desktop) {
      containerEl.createEl("h3", { text: macOS ? t("settings.macos_widgets_client_bridge") : t("settings.external_client_data_bridge") });
      new OB.Setting(containerEl)
        .setName(t("settings.export_data_for_widgets_external"))
        .setDesc(macOS ? t("settings.exports_widgets_json_and_watches") : t("settings.exports_widgets_json_and_watches_1"))
        .addToggle((tgl) => tgl.setValue(!!s.widgets).onChange(async (v) => {
          s.widgets = v;
          this.plugin._widgetText = "";
          this.plugin._widgetUsageCache = null;
          await this.plugin.saveData(s);
          if (v) { this.plugin.ensureWidgetInbox?.(); this.plugin.widgetTick(); }
          else this.plugin.stopWidgetInbox?.();
          this.display();
        }));
      if (s.widgets) {
        new OB.Setting(containerEl)
          .setName(t("settings.plan_note"))
          .setDesc(t("settings.which_note_the_gantt_chart"))
          .addText((inp) => inp
            .setPlaceholder(t("config.plan_md"))
            .setValue(s.widgetPlan)
            .onChange(async (v) => {
              s.widgetPlan = v.trim();
              await this.plugin.saveData(s);
              this.plugin.refresh();
            }))
          .addButton((b) => b
            .setButtonText(t("modals.choose_file"))
            .onClick(() => new VaultTemplatePickerModal(this.app, async (f) => {
              s.widgetPlan = f.path;
              await this.plugin.saveData(s);
              this.plugin.refresh();
              this.display();
            }).open()));
      }
    }
  }

  renderReview(containerEl) {
    renderReviewSettings(this, containerEl);
  }

  renderActivity(containerEl) {
    const s = this.plugin.settings;
    const host = this.plugin.host || defaultHost;
    const desktop = host.isDesktop();
    const macOS = host.capabilities.platform === "darwin";

    containerEl.createEl("h3", { text: t("modals.agent_sessions") });
    this.toggleSetting(containerEl, t("settings.show_agent_collaboration"), t("settings.draws_active_agent_segments_on"), "showAi", { defaultOn: true, redraw: true });

    if (s.showAi !== false) {
      const deckStore = this.plugin.deckAiStore();
      let targetEl = containerEl;
      if (deckStore) {
        const count = Array.isArray(deckStore.enabledAgents) ? deckStore.enabledAgents.length : 0;
        const deckRow = new OB.Setting(containerEl)
          .setName(t("settings.active_data_source_agent_deck"))
          .setDesc(t("settings.automatically_reusing_agent_deck_s_tpl", { v0: count }));
        if (typeof this.app?.setting?.openTabById === "function") {
          deckRow.addButton((b) => b.setButtonText(t("settings.open_agent_deck_settings")).onClick(() => this.app.setting.openTabById("agent-deck")));
        }
        targetEl = this.advancedSettings(containerEl, t("settings.standalone_fallback_used_only_when"));
      } else {
        containerEl.createEl("p", { cls: "setting-item-description", text: t("settings.the_primary_agent_is_tracked") });
      }

      const reset = () => { this.plugin._ai = null; this.plugin._aiAt = 0; this.plugin.refresh(); };
      new OB.Setting(targetEl)
        .setName(t("settings.primary_agent"))
        .setDesc(t("settings.the_one_you_mainly_work"))
        .addDropdown((d) => {
          for (const [k, n] of Object.entries(AI_AGENTS)) d.addOption(k, n);
          d.setValue(aiPrimary(s)).onChange(async (v) => {
            s.aiPrimary = v;
            await this.plugin.saveData(s);
            reset();
            this.display();
          });
        });

      const home = host.homedir();
      const where = {
        claude: [".claude/projects", t("settings.claude_code_and_code_sessions")],
        codex: [".codex/sessions", t("settings.codex_desktop_and_the_codex")],
        workbuddy: [".workbuddy/projects", t("settings.workbuddy_desktop")],
        dsh: [".dsh/sessions", t("settings.deepseek_harness_session_logs_dsh")],
        antigravity: [".gemini/antigravity/brain", t("settings.google_antigravity_session_logs")],
      };
      if (!desktop) {
        targetEl.createEl("p", { cls: "setting-item-description", text: t("settings.local_agent_session_log_scanning") });
      }
      for (const k of Object.keys(AI_AGENTS)) {
        const [dir, what] = where[k];
        const found = desktop && host.capabilities.localAiScan && home
          ? host.pathExists(host.pathJoin(k === "codex" ? codexHome(host) : home, k === "codex" ? "sessions" : dir))
          : null;
        const main = k === aiPrimary(s);
        const missingNote = found === false ? t("settings.this_folder_doesn_t_exist") : "";
        const desc = k === "dsh"
          ? t("settings.port_found_automatically_the_plugin_tpl", { v0: what })
          : t("settings.logs_in_tpl", { v0: what, v1: dir, v2: missingNote });
        new OB.Setting(targetEl)
          .setName(`${AI_AGENTS[k]}${main ? t("settings.primary_tracked_in_full") : t("settings.today_only")}`)
          .setDesc(desc)
          .addToggle((tgl) => tgl.setValue(aiOn(s).includes(k)).setDisabled(main).onChange(async (v) => {
            s.aiAgents = { ...Object.fromEntries(Object.keys(AI_AGENTS).map((a) => [a, aiOn(s).includes(a)])), [k]: v };
            await this.plugin.saveData(s);
            reset();
            if (k === "dsh") this.display();
          }));
      }
      if (aiOn(s).includes("dsh")) {
        const options = this.advancedSettings(targetEl, t("settings.deepseek_harness_connection"));
        new OB.Setting(options)
          .setName(t("settings.deepseek_harness_api_port"))
          .setDesc(t("settings.0_find_the_port_dsh"))
          .addText((inp) => inp.setValue(String(s.dshApiPort || 0)).onChange(async (v) => {
            s.dshApiPort = Math.max(0, parseInt(v, 10) || 0);
            await this.plugin.saveData(s);
            reset();
          }));
      }
    }

    if (host.capabilities.gameTracking) {
      containerEl.createEl("h3", { text: t("config.gaming") });
      this.toggleSetting(containerEl, t("settings.track_gaming_time"), t("settings.optional_macos_only_checks_running"), "trackGames", {
        redraw: true,
        after: async (v) => {
          if (v) await this.plugin.pollGames?.({ force: true });
          else this.plugin.stopGameWatcher?.();
        },
      });
      if (s.trackGames) {
        const steamStatusEl = containerEl.createDiv({ cls: "setting-item-description" });
        const updateSteamStatus = () => {
          const foundRoot = discoverSteamRoot(host, s.steamDir || "");
          steamStatusEl.setText(foundRoot
            ? t("settings.steam_status_found_tpl", { v0: foundRoot })
            : t("settings.steam_status_not_found"));
        };
        updateSteamStatus();

        this.toggleSetting(containerEl, t("settings.game_auto_log"), t("settings.game_auto_log_desc"), "gameAutoLog", {
          defaultOn: true,
          redraw: true,
          after: async (v) => {
            if (v) await this.plugin.pollGames?.({ force: true });
          },
        });
        if (s.gameAutoLog !== false) {
          this.numberSetting(containerEl, t("settings.game_auto_log_min"), t("settings.game_auto_log_min_desc"), "gameAutoLogMinMinutes", 1, 240);
        }

        this.toggleSetting(containerEl, t("settings.track_non_steam_games"), t("settings.track_non_steam_games_desc"), "trackNonSteamGames", {
          redraw: true,
          after: async (v) => {
            if (v) await this.plugin.pollGames?.({ force: true });
          },
        });
        if (s.trackNonSteamGames) {
          this.chipListSetting(containerEl, t("settings.game_process_keywords"), t("settings.playing_counts_when_a_process"), "gameProcs", {
            defaultValue: DEFAULTS.gameProcs,
            placeholder: "Minecraft, Genshin",
          });
          if (macOS) {
            this.chipListSetting(containerEl, t("settings.apps_that_count_only_in"), t("settings.these_apps_stay_running_in"), "gameFrontApps", {
              placeholder: "Steam",
            });
          }
        }

        const options = this.advancedSettings(containerEl, t("settings.customize_game_detection"));
        new OB.Setting(options)
          .setName(t("settings.steam_dir"))
          .setDesc(t("settings.steam_dir_desc"))
          .addText((inp) => {
            inp.setPlaceholder("~/Library/Application Support/Steam").setValue(s.steamDir || "").onChange(async (v) => {
              s.steamDir = String(v || "").trim();
              await this.plugin.saveData(s);
              updateSteamStatus();
            });
            inp.inputEl.addEventListener("blur", async () => {
              await this.plugin.pollGames?.({ force: true });
              updateSteamStatus();
            });
          });
      }
    }
  }

  renderAbout(containerEl) {
    const s = this.plugin.settings;
    const host = this.plugin.host || defaultHost;
    const version = this.plugin.manifest?.version || "0.0.0";
    const stack = containerEl.createDiv({ cls: "naut-about-stack" });

    const support = stack.createDiv({ cls: "naut-about-card" });
    const supportHead = support.createDiv({ cls: "naut-about-card-head" });
    supportHead.createDiv({ cls: "naut-about-card-title", text: t("settings.version_and_support") });
    supportHead.createSpan({ cls: "naut-about-version-pill", text: `v${version}` });
    const meta = support.createDiv({ cls: "naut-about-meta" });
    meta.createDiv({ text: t("settings.version_license_tpl", { v0: version }) });
    meta.createDiv({ text: t("settings.about_support_desc") });

    const standaloneUpdates = !hostManagesPluginUpdates(this.app);
    const latestInfo = standaloneUpdates ? this.plugin._latestReleaseInfo : null;
    if (latestInfo && isNewerVersion(latestInfo.latestVersion, version)) {
      const banner = support.createDiv({ cls: "naut-about-update-banner" });
      banner.createSpan({ text: t("settings.update_available_banner_tpl", { v0: latestInfo.latestVersion }) });
      const updBtn = banner.createEl("button", { cls: "mod-cta", text: t("plugin.go_update"), attr: { type: "button" } });
      updBtn.onclick = () => host.openExternalUrl(latestInfo.url);
    }

    if (standaloneUpdates) {
      new OB.Setting(support)
        .setName(t("settings.auto_check_updates"))
        .setDesc(t("settings.auto_check_updates_desc"))
        .addToggle((tgl) => tgl
          .setValue(s.updateCheck !== false)
          .onChange(async (v) => {
            s.updateCheck = v;
            await this.plugin.saveData(s);
          }));
    }

    support.createDiv({ cls: "naut-about-divider" });
    const btns = support.createDiv({ cls: "naut-about-actions" });
    if (standaloneUpdates) {
      const checkBtn = btns.createEl("button", { text: t("settings.check_for_updates"), attr: { type: "button" } });
      checkBtn.onclick = async () => {
        if (checkBtn.disabled) return;
        checkBtn.disabled = true;
        try {
          const res = await this.plugin.checkForUpdates?.({ manual: true });
          if (res && isNewerVersion(res.latestVersion, version)) this.display();
        } finally {
          checkBtn.disabled = false;
        }
      };
    }
    const wikiBtn = btns.createEl("button", { cls: "mod-cta", text: t("settings.open_wiki"), attr: { type: "button" } });
    wikiBtn.onclick = () => host.openExternalUrl(GITHUB_WIKI_URL);
    const repoBtn = btns.createEl("button", { text: t("settings.open_github_repo"), attr: { type: "button" } });
    repoBtn.onclick = () => host.openExternalUrl(GITHUB_REPO_URL);
    const issueBtn = btns.createEl("button", { text: t("settings.report_issue"), attr: { type: "button" } });
    issueBtn.onclick = () => host.openExternalUrl(GITHUB_ISSUES_URL);
    const roadmapBtn = btns.createEl("button", { text: t("settings.view_roadmap"), attr: { type: "button" } });
    roadmapBtn.onclick = () => host.openExternalUrl(ROADMAP_URL);
    const copyBtn = btns.createEl("button", { text: t("settings.copy_debug_info"), attr: { type: "button" } });
    copyBtn.onclick = () => this.plugin.copyDebugInfo?.();

    const intro = stack.createDiv({ cls: "naut-about-card naut-about-intro" });
    intro.createDiv({ cls: "naut-about-card-title", text: "Nautilus Spiral" });
    intro.createDiv({ cls: "naut-about-sub", text: t("settings.about_tagline") });
    const introBtns = intro.createDiv({ cls: "naut-about-actions" });
    const guideBtn = introBtns.createEl("button", { text: t("settings.open_guide_example"), attr: { type: "button" } });
    guideBtn.onclick = () => this.plugin.openWelcomeGuide?.();
  }
}
