import * as OB from "obsidian";
import { t } from "../../i18n/index.js";
import { dur } from "../../core/time.js";

/**
 * Post-Pomodoro decision modal (mark DONE, pause, keep DOING, or start another round).
 */
export class PomodoroDoneModal extends OB.Modal {
  constructor(app, plugin, rec, opts = {}) {
    super(app);
    this.plugin = plugin;
    this.rec = rec;
    this.opts = opts || {};
  }

  onOpen() {
    const { contentEl } = this;
    const rec = this.rec;
    const early = !!this.opts.early;
    const elapsedMin = Math.max(0, Math.floor(Number(this.opts.elapsedMin) || 0));
    const logged = early ? (this.opts.logged !== false && elapsedMin >= 1) : (this.opts.logged !== false);
    this.modalEl.addClass("naut-pomo-modal");
    const title = early
      ? (elapsedMin >= 1
        ? t("modals.pomodoro_stopped_tpl", { v0: dur(elapsedMin) })
        : t("modals.pomodoro_stopped"))
      : t("modals.pomodoro_done_tpl", { v0: dur(rec.minutes) });
    contentEl.createDiv({ cls: "naut-fm-title", text: title });
    const sub = early && rec.task
      ? (logged
        ? t("modals.logged_for_to_the_note_tpl", { v0: rec.task.label, v1: dur(elapsedMin) })
        : elapsedMin >= 1
          ? t("modals.worked_on_tracked_via_session_tpl", { v0: rec.task.label, v1: dur(elapsedMin) })
          : t("modals.under_1_minute_for_not_tpl", { v0: rec.task.label }))
      : rec.task
        ? (logged
          ? t("modals.your_block_for_is_complete_tpl", { v0: rec.task.label, v1: dur(rec.minutes) })
          : t("modals.your_block_for_is_complete_1_tpl", { v0: rec.task.label, v1: dur(rec.minutes) }))
        : rec.label
          ? t("modals.your_block_for_is_complete_2_tpl", { v0: rec.label, v1: dur(rec.minutes) })
          : t("modals.your_block_is_complete_and_tpl", { v0: dur(rec.minutes) });
    contentEl.createDiv({ cls: "naut-fm-sub", text: sub });
    const bar = contentEl.createDiv({ cls: "naut-goal-btns" });
    if (rec.task) {
      bar.createEl("button", { text: t("modals.pause") }).onclick = async () => {
        this.close();
        await this.plugin.pausePomodoroTask(rec.task);
      };
    } else {
      bar.createEl("button", { text: t("modals.close") }).onclick = () => this.close();
    }
    if (early) {
      bar.createEl("button", { text: t("modals.keep_doing") }).onclick = async () => {
        this.close();
        if (rec.task) await this.plugin.resumePomodoroDoing(rec.task, rec.dayKey);
      };
    } else {
      bar.createEl("button", { text: t("modals.another_round") }).onclick = async () => {
        this.close();
        await this.plugin.startPomodoro(rec.minutes, rec.task ? { ref: rec.task } : rec.label ? { independent: true, label: rec.label } : null);
      };
    }
    if (rec.task) {
      bar.createEl("button", { cls: "mod-cta", text: t("modals.mark_done") }).onclick = async () => {
        this.close();
        await this.plugin.completePomodoroTask(rec.task);
      };
    }
  }

  onClose() {
    if (this.plugin?._pomoModalTask?.key === this.rec?.task?.key) this.plugin._pomoModalTask = null;
    this.contentEl.empty();
  }
}
