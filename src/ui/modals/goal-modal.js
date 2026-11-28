import * as OB from "obsidian";
import { t } from "../../i18n/index.js";

/**
 * Prompt the user to define a concrete completion criterion before starting a mainline task.
 */
export class GoalModal extends OB.Modal {
  constructor(app, label, done) {
    super(app);
    this.label = label;
    this.done = done;
    this.text = "";
  }

  onOpen() {
    const { contentEl } = this;
    this.modalEl.addClass("naut-focus-modal", "naut-goal-modal");
    contentEl.createDiv({ cls: "naut-fm-title", text: t("modals.set_a_goal_first") });
    contentEl.createDiv({ cls: "naut-fm-sub", text: t("modals.when_is_the_mainline_task_tpl", { v0: this.label }) });
    const input = contentEl.createEl("textarea", { cls: "naut-goal-input", attr: { rows: "3", placeholder: t("modals.e_g_finish_the_first") } });
    const bar = contentEl.createDiv({ cls: "naut-goal-btns" });
    const later = bar.createEl("button", { text: t("modals.not_yet") });
    const ok = bar.createEl("button", { cls: "mod-cta", text: t("modals.set_it_and_start") });
    const go = () => {
      const goalText = input.value.replace(/\s+/g, " ").trim();
      if (!goalText) { input.addClass("naut-bad-input"); input.focus(); return; }
      this.text = goalText;
      this.close();
    };
    ok.onclick = go;
    later.onclick = () => this.close();
    input.addEventListener("input", () => input.removeClass("naut-bad-input"));
    input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); go(); } });
    window.setTimeout(() => input.focus(), 30);
  }

  onClose() { this.contentEl.empty(); this.done(this.text); }
}
