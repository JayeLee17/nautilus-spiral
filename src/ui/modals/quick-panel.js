import * as OB from "obsidian";
import { t } from "../../i18n/index.js";

/**
 * Quick action command palette for Nautilus Spiral actions.
 */
export class QuickPanel extends OB.FuzzySuggestModal {
  constructor(app, plugin) {
    super(app);
    this.plugin = plugin;
    this.setPlaceholder(t("modals.nautilus_spiral_what_to_do"));
    this.view = app.workspace.getActiveViewOfType(OB.MarkdownView);
  }

  getItems() {
    return this.plugin.actions().filter((a) => !a.hidden && (!a.when || a.when()) && (!a.editor || this.view));
  }

  getItemText(a) { return a.name; }

  renderSuggestion(m, el) {
    el.addClass("naut-quick-item");
    el.createSpan({ text: m.item.name });
    const k = this.plugin.hotkeyText(m.item.id);
    if (k) el.createEl("kbd", { cls: "naut-kbd", text: k });
  }

  onChooseItem(a) {
    if (a.editor) a.run(this.view.editor, this.view);
    else a.run();
  }
}
