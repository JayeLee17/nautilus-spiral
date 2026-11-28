import * as OB from "obsidian";

/**
 * Determine whether an object is an Obsidian vault file, supporting both
 * `OB.TFile` instances and duck-typed / cross-realm file objects.
 */
export function isVaultFile(file) {
  if (!file || typeof file !== "object") return false;
  if (OB.TFile && file instanceof OB.TFile) return true;
  if (OB.TFolder && file instanceof OB.TFolder) return false;
  if (Array.isArray(file.children)) return false;
  return typeof file.path === "string" && file.path.length > 0 && typeof file.extension === "string";
}

/**
 * Determine whether a workspace view is a MarkdownView, supporting both
 * `OB.MarkdownView` instances and duck-typed / cross-realm views.
 */
export function isMarkdownView(view) {
  if (!view || typeof view !== "object") return false;
  if (OB.MarkdownView && view instanceof OB.MarkdownView) return true;
  return typeof view.getMode === "function" && view.editor != null && isVaultFile(view.file);
}
