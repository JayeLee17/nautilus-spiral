import * as OB from "obsidian";
import { t } from "../i18n/index.js";
import { aiDay, aiPick, fmtTok } from "../core/ai-core.js";
import { getHooks } from "../core/hooks.js";
import { mainOf, parseJournal } from "../core/journal.js";
import { applyWork, capacity, capSummary, dayReview, schedule } from "../core/schedule.js";
import { clock, clockDay, clockRange, dur, fmtDate, normalize, signed, unionMin } from "../core/time.js";
import { joinFolder } from "../core/tokens.js";
import { isValidDiscordWebhook } from "../core/validation.js";
import { clearHostTimeout, setHostTimeout } from "../host/capabilities.js";
import { isVaultFile } from "../host/obsidian-guards.js";
import { SpiralView } from "../ui/spiral/view.js";

/**
 * Companion text summary of today's spiral capacity and up-next queue.
 */
export async function buildCapacityText(plugin) {
  const cfg = plugin.settings;
  const date = plugin.today();
  const dayKey = date.format(cfg.format);
  const file = plugin.app.vault.getAbstractFileByPath(plugin.journalPath(date));
  if (!isVaultFile(file)) return t("modals.no_daily_note_for_today_tpl", { v0: dayKey });
  const items = parseJournal(await plugin.app.vault.read(file), cfg);
  plugin.withCalendar(items, date);
  const nowM = OB.moment();
  const now = normalize(nowM.hours() * 60 + nowM.minutes(), cfg);
  const bounds = (cfg.dayBounds || {})[dayKey] || {};
  applyWork(items, cfg, dayKey, now, 0, bounds);
  const plan = schedule(items, cfg, now, 0, bounds);
  const C = capacity(items, plan, cfg, now, 0, bounds);
  const lines = [
    `${C.tone === "warning" ? "⚠️ " : ""}${capSummary(C)}`,
    t("plugin.schedulable_events_tpl", {
      v0: dur(C.available),
      v1: dur(C.totalAvailable),
      v2: dur(C.fixed),
      v3: dur(C.totalFixed),
    }),
  ];
  const next = plan.queue.filter((tk) => tk.segments.length > tk.workedN).sort((a, b) => a.segments[a.workedN][0] - b.segments[b.workedN][0]).slice(0, 5);
  if (next.length) {
    lines.push(
      "",
      t("plugin.up_next"),
      ...next.map((tk) => t("plugin.msg_tpl", {
        v0: tk.doing ? t("spiral.doing") : clock(tk.segments[tk.workedN][0]),
        v1: tk.label,
        v2: tk.remaining < tk.dur - 1 ? t("spiral.left_tpl", { v0: dur(tk.remaining) }) : dur(tk.dur),
      })),
    );
  }
  const over = plan.queue.filter((tk) => tk.overflow);
  if (over.length) lines.push("", t("plugin.won_t_fit"), ...over.map((tk) => `· ${tk.label}`));
  if (plan.suspended.length) lines.push("", t("plugin.on_hold") + plan.suspended.map((tk) => tk.label).join(t("modals.list_sep")));
  const tail = await buildDayTail(plugin, dayKey, items);
  if (tail.length) lines.push("", ...tail);
  return lines.join("\n");
}

/**
 * Build HTML report payload for Telegram / Companion integration.
 */
export async function buildTelegramReport(plugin, title = t("ai.nautilus_spiral")) {
  const cfg = plugin.settings;
  const date = plugin.today();
  const dayKey = date.format(cfg.format);
  const H = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const nowM = OB.moment();
  const weekdayNames = "日一二三四五六";
  const head = t("plugin.b_b_tpl", {
    v0: H(title),
    v1: date.format(t("plugin.tg_date_fmt")),
    v2: weekdayNames[date.day()],
    v3: nowM.format("HH:mm"),
  });
  const file = plugin.app.vault.getAbstractFileByPath(plugin.journalPath(date));
  if (!isVaultFile(file)) return t("plugin.no_daily_note_for_today_tpl", { v0: head });
  const items = parseJournal(await plugin.app.vault.read(file), cfg);
  plugin.withCalendar(items, date);
  const now = normalize(nowM.hours() * 60 + nowM.minutes(), cfg);
  const bounds = (cfg.dayBounds || {})[dayKey] || {};
  applyWork(items, cfg, dayKey, now, 0, bounds);
  const plan = schedule(items, cfg, now, 0, bounds);
  const S = bounds.start ?? cfg.dayStart * 60;
  const E = bounds.end ?? cfg.dayEnd * 60;

  const bar = (p, n = 10) => { const k = Math.round(Math.max(0, Math.min(1, p)) * n); return "▓".repeat(k) + "░".repeat(n - k); };
  const pct = (p) => `${Math.round(Math.max(0, Math.min(1, p)) * 100)}%`;
  const clockIcon = (tm) => {
    const norm = ((tm % 1440) + 1440) % 1440;
    const h = Math.floor(norm / 60) % 12 || 12;
    return String.fromCodePoint((norm % 60 >= 30 ? 0x1f55c : 0x1f550) + h - 1);
  };
  const L = (tk, n = 36) => {
    let s = tk.label.replace(/\s*←\s*\[*(\d{4})_(\d{2})_(\d{2})\]*/, " ↩ $2-$3")
      .replace(/\[\[(?:[^\]|]*\|)?([^\]]+)\]\]/g, "$1").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
    if ([...s].length > n) s = [...s].slice(0, n).join("") + "…";
    return (tk.prio ? "‼️ " : "") + H(s);
  };
  const spent = (tk) => (tk.spentToday || 0) + (tk.spentBefore || 0);

  const lines = [head, "━━━━━━━━━━━━━━━"];
  const goneFrac = (now - S) / (E - S);
  lines.push(t("plugin.of_today_gone_tpl", {
    v0: clock(S),
    v1: E >= 1440 ? t("modals.next_day_space") : "",
    v2: clock(E),
    v3: bar(goneFrac),
    v4: pct(goneFrac),
  }));
  const C = capacity(items, plan, cfg, now, 0, bounds);
  lines.push(
    t("plugin.schedulable_b_b_planned_b_tpl", { v0: dur(C.available), v1: dur(C.demand) })
    + t("plugin.b_b_free_tpl", {
      v0: C.status.key === "overload" ? "🔴" : C.status.key === "fragmented" ? "🟠" : "🟢",
      v1: C.status.label,
      v2: dur(C.status.value),
      v3: C.left,
    }),
  );
  const tasks = items.filter((i) => i.kind === "task" && !i.container);
  const done = tasks.filter((i) => i.state === "done");
  const openN = tasks.filter((i) => i.state === "open").length;
  const doneFrac = done.length / (done.length + openN || 1);
  lines.push(t("plugin.done_b_b_open_b_tpl", {
    v0: done.length,
    v1: openN,
    v2: bar(doneFrac),
    v3: pct(doneFrac),
  }));

  const doing = plan.queue.filter((tk) => tk.doing);
  if (doing.length) {
    lines.push("", t("plugin.b_doing_b"));
    for (const tk of doing) {
      const p = tk.progress != null ? tk.progress : spent(tk) / (spent(tk) + tk.remaining || 1);
      lines.push(
        `⭐ <b>${L(tk)}</b>`,
        t("plugin.left_tpl", {
          v0: bar(p, 8),
          v1: spent(tk) >= 1 ? t("plugin.tg_done_part_tpl", { v0: dur(spent(tk)) }) : "",
          v2: dur(tk.remaining),
        }),
      );
    }
  }
  const paused = tasks.filter((tk) => tk.state === "open" && tk.paused);
  if (paused.length) {
    lines.push(t("plugin.paused_tpl", { v0: paused.map((tk) => L(tk, 16)).join(t("modals.list_sep")) }));
  }

  const next = plan.queue.filter((tk) => !tk.doing && tk.segments.length > tk.workedN)
    .sort((a, c) => a.segments[a.workedN][0] - c.segments[c.workedN][0]).slice(0, 5);
  if (next.length) {
    lines.push("", t("plugin.b_up_next_b"));
    for (const tk of next) {
      const at = tk.segments[tk.workedN][0];
      const rightDur = tk.remaining < tk.dur - 1 ? t("spiral.left_tpl", { v0: dur(tk.remaining) }) : dur(tk.dur);
      lines.push(`${clockIcon(at)} <code>${clock(at)}</code> ${L(tk)} · ${rightDur}`);
    }
  }
  const events = items.filter((i) => i.kind === "event" && i.state !== "done" && !i.pinned && i.end > now)
    .sort((a, c) => a.start - c.start).slice(0, 4);
  if (events.length) {
    lines.push("", t("plugin.b_fixed_events_b"));
    for (const ev of events) lines.push(`${ev.start <= now ? "🔴" : "🔔"} <code>${clockRange(ev.start, ev.end)}</code> ${L(ev)}`);
  }
  const over = plan.queue.filter((tk) => tk.overflow);
  if (over.length) {
    lines.push("", t("plugin.b_won_t_fit_b_tpl", { v0: over.length }));
    lines.push(...over.slice(0, 5).map((tk) => `▫️ ${L(tk)}`));
    if (over.length > 5) lines.push(t("plugin.and_more_tpl", { v0: over.length - 5 }));
  }
  if (plan.suspended.length) {
    lines.push("", t("plugin.parked_tpl", {
      v0: plan.suspended.length,
      v1: plan.suspended.slice(0, 4).map((tk) => L(tk, 14)).join(t("modals.list_sep")),
      v2: plan.suspended.length > 4 ? "…" : "",
    }));
  }
  const recent = done.filter((tk) => tk.stamp != null).sort((a, c) => c.stamp - a.stamp).slice(0, 3);
  if (recent.length) {
    lines.push("", t("plugin.just_finished_tpl", { v0: recent.map((tk) => L(tk, 16)).join(t("modals.list_sep")) }));
  }
  const tail = (await buildDayTail(plugin, dayKey, items)).slice(1);
  if (tail.length) lines.push("", ...tail.map(H));
  lines.push("", t("plugin.i_send_now_anytime_to"));
  return lines.join("\n");
}

/**
 * Render an offscreen spiral view into PNG bytes for Telegram delivery.
 */
export async function renderSpiralPng(plugin, offset = 0, px = 1080) {
  if (typeof document === "undefined" || !document.body) return null;
  const hostEl = document.body.createDiv({ cls: "naut-snap" });
  hostEl.setAttr("style", "position:fixed;left:-10000px;top:0;width:420px;pointer-events:none;");
  hostEl.createDiv();
  hostEl.createDiv({ cls: "naut-root" });
  try {
    const v = Object.create(SpiralView.prototype);
    Object.assign(v, { app: plugin.app, plugin, offset, containerEl: hostEl });
    await v.render();
    const svg = hostEl.querySelector("svg.naut-svg");
    if (!svg) return null;
    const props = ["fill", "stroke", "stroke-width", "stroke-opacity", "stroke-linecap", "stroke-dasharray", "opacity", "font-size", "font-weight", "font-family", "text-anchor", "dominant-baseline"];
    for (const el of [svg, ...svg.querySelectorAll("*")]) {
      if (el.tagName === "title") continue;
      const cs = getComputedStyle(el);
      el.setAttribute("style", props.map((k) => `${k}:${cs.getPropertyValue(k)}`).join(";"));
    }
    svg.querySelectorAll("title").forEach((el) => el.remove());
    const bg = getComputedStyle(hostEl.children[1]).getPropertyValue("--background-primary").trim() || "#fff";
    svg.setAttribute("width", px);
    svg.setAttribute("height", px);
    svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    const img = new Image();
    await new Promise((ok, bad) => {
      img.onload = ok;
      img.onerror = () => bad(new Error(t("plugin.could_not_draw_the_spiral")));
      img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(svg));
    });
    const pad = Math.round(px * 0.04);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = px + pad * 2;
    const g = canvas.getContext("2d");
    g.fillStyle = bg;
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(img, pad, pad, px, px);
    const blob = await new Promise((ok) => canvas.toBlob(ok, "image/png"));
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    hostEl.remove();
  }
}

/**
 * Post Telegram photo + caption (with plain message fallback on length or image errors).
 */
export async function sendTelegramWithSpiral(plugin, token, chatId, text, { html = true } = {}) {
  const api = (m) => `https://api.telegram.org/bot${token}/${m}`;
  const plain = html ? text.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&") : text;
  const fits = [...plain].length <= 1000;
  let sentPhoto = false;
  try {
    const png = await plugin.spiralPng(0);
    if (png) {
      const boundary = "----naut" + Date.now().toString(16);
      const enc = new TextEncoder();
      const field = (k, v) => enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`);
      const parts = [field("chat_id", chatId)];
      if (fits && text) {
        parts.push(field("caption", text));
        if (html) parts.push(field("parse_mode", "HTML"));
      }
      parts.push(
        enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="photo"; filename="spiral.png"\r\nContent-Type: image/png\r\n\r\n`),
        png,
        enc.encode(`\r\n--${boundary}--\r\n`),
      );
      const body = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
      let o = 0;
      for (const p of parts) { body.set(p, o); o += p.length; }
      await OB.requestUrl({
        url: api("sendPhoto"),
        method: "POST",
        contentType: `multipart/form-data; boundary=${boundary}`,
        body: body.buffer,
      });
      sentPhoto = true;
      if (fits) return true;
    }
  } catch (e) {
    console.error("[nautilus-spiral] 螺旋图发不出去，只发文字", e);
  }
  if (!text) return sentPhoto;
  await OB.requestUrl({
    url: api("sendMessage"),
    method: "POST",
    contentType: "application/json",
    body: JSON.stringify({ chat_id: chatId, text, ...(html ? { parse_mode: "HTML" } : {}) }),
  });
  return true;
}

/**
 * Append mainline, day-review, AI, and game footer bullets for Companion summaries.
 */
export async function buildDayTail(plugin, dayKey, items) {
  const out = [];
  const done = items.filter((i) => i.kind === "task" && i.state === "done").length;
  const open = items.filter((i) => i.kind === "task" && i.state === "open" && !i.container).length;
  out.push(t("plugin.done_unfinished_tpl", { v0: done, v1: open }));
  const mf = plugin.settings.showMain !== false
    && plugin.app.vault.getAbstractFileByPath(plugin.journalPath(OB.moment(dayKey, plugin.settings.format)));
  if (isVaultFile(mf)) {
    const M = mainOf(await plugin.app.vault.cachedRead(mf));
    const left = M.tasks.filter((tk) => tk.state !== "done");
    if (M.total) {
      const suffix = left.length
        ? t("plugin.tg_unfinished_part_tpl", { v0: left.map((tk) => tk.label).join(t("modals.list_sep")) })
        : t("plugin.tg_all_done_part");
      out.push(t("plugin.mainline_tpl", {
        v0: M.done,
        v1: M.total,
        v2: Math.round((M.done / M.total) * 100),
        v3: suffix,
      }));
    }
  }
  if (plugin.settings.showDayReview !== false) {
    const isToday = dayKey === plugin.today().format(plugin.settings.format);
    if (items.some((i) => i.kind === "task" && i.worked === undefined)) {
      const m = OB.moment();
      applyWork(items, plugin.settings, dayKey, normalize(m.hours() * 60 + m.minutes(), plugin.settings), isToday ? 0 : -1, (plugin.settings.dayBounds || {})[dayKey] || {});
    }
    const s = dayReview(items, plugin.settings, { live: isToday, auto: plugin.autoKeys(dayKey) }).summary;
    if (s.comparedCount) {
      out.push(t("plugin.compared_estimated_actual_off_by_tpl", {
        v0: s.comparedCount,
        v1: dur(s.plannedMinutes),
        v2: dur(s.actualMinutes),
        v3: signed(s.varianceMinutes),
      }));
    }
  }
  const ai = plugin.settings.showAi !== false && aiPick((await plugin.aiUsage()).days[dayKey], plugin.settings);
  if (ai) {
    out.push(t("plugin.agents_agent_hours_output_tok_tpl", {
      v0: dur(ai.wall),
      v1: dur(ai.agent),
      v2: fmtTok(ai.out),
    }));
  }
  const games = Boolean(plugin.settings.trackGames) && (await plugin.gameLog()).days[dayKey];
  if (games && games.length) out.push(t("plugin.game_tpl", { v0: dur(unionMin(games)) }));
  return out;
}

/**
 * Record wake-up or sleep bounds and return summary text.
 */
export async function markDayBoundary(plugin, kind, ms = Date.now()) {
  const cfg = plugin.settings;
  const S = cfg.dayStart * 60;
  const d = new Date(ms);
  if (kind === "wake") {
    const dayKey = fmtDate(d, cfg.format);
    const wakeMin = Math.max(0, Math.round((d.getHours() * 60 + d.getMinutes()) / 5) * 5);
    await plugin.setBounds(dayKey, "start", wakeMin);
    const pe = ((cfg.dayBounds || {})[fmtDate(new Date(ms - 864e5), cfg.format)] || {}).end;
    const slept = pe != null ? d.getHours() * 60 + d.getMinutes() + 1440 - pe : null;
    const sleepLine = slept != null && slept >= 60 && slept <= 20 * 60
      ? t("plugin.slept_up_of_sleep_tpl", {
        v0: clock(pe),
        v1: clock(d.getHours() * 60 + d.getMinutes()),
        v2: dur(slept),
        v3: slept < 6 * 60 ? t("plugin.sleep_short") : slept >= 8 * 60 ? t("plugin.sleep_good") : "",
      })
      : "";
    return t("plugin.started_at_tpl", { v0: clock(wakeMin), v1: sleepLine }) + (await buildCapacityText(plugin));
  }
  const { key: dayKey, t: raw } = aiDay(ms, cfg);
  const work = (cfg.workLog || {})[dayKey] || {};
  for (const segs of Object.values(work)) for (const seg of segs) if (seg[1] == null) seg[1] = Math.max(seg[0], Math.round(raw));
  const startBound = ((cfg.dayBounds || {})[dayKey] || {}).start ?? S;
  const endMin = Math.min(36 * 60, Math.max(startBound + 30, Math.round(raw / 5) * 5));
  await plugin.setBounds(dayKey, "end", endMin);
  const file = plugin.app.vault.getAbstractFileByPath(joinFolder(cfg.folder, `${dayKey}.md`));
  const items = isVaultFile(file) ? parseJournal(await plugin.app.vault.read(file), cfg) : [];
  const b = cfg.dayBounds[dayKey] || {};
  return [
    t("plugin.done_for_the_day_at_tpl", { v0: clockDay(endMin), v1: clockDay(b.start ?? S), v2: clockDay(endMin) }),
    ...(await buildDayTail(plugin, dayKey, items)),
  ].join("\n");
}

/**
 * Send notification message via Discord Webhook or local fallback hook.
 */
export async function sendDiscordNotification(plugin, text) {
  const webhook = String(plugin.secret("discord-webhook") || "").trim();
  if (isValidDiscordWebhook(webhook)) {
    try {
      const r = await OB.requestUrl({
        url: webhook,
        method: "POST",
        contentType: "application/json",
        body: JSON.stringify({ username: t("ai.nautilus_spiral"), content: String(text || "").slice(0, 1950) }),
        throw: false,
      });
      if (r.status >= 200 && r.status < 300) return true;
      console.error("[螺旋日程] Discord Webhook 发送失败", r.status);
      return false;
    } catch (e) {
      console.error("[螺旋日程] Discord Webhook 发送失败", e);
      return false;
    }
  }
  const localFallback = getHooks().discordFallbackSender;
  if (localFallback) return localFallback(plugin, text);
  return false;
}

/**
 * Queue batched notification coalesced over a 4s window.
 */
export function queueNotification(plugin, title, body, file, line, actions = {}) {
  (plugin._nq ||= []).push({ title, body, file, line, actions });
  clearHostTimeout(plugin._nqTimer);
  plugin._nqTimer = setHostTimeout(() => plugin.flushNotify(), 4000);
}

/**
 * Flush queued notifications through Discord/local prompter/OS channels.
 */
export function flushNotifications(plugin) {
  const q = plugin._nq || [];
  plugin._nq = [];
  const groups = new Map();
  for (const x of q) (groups.get(x.title) || groups.set(x.title, []).get(x.title)).push(x);
  for (const [title, list] of groups) {
    const body = [...new Set(list.map((x) => x.body))].join("\n");
    const actions = Object.assign({}, ...list.map((x) => x.actions));
    const keys = Object.keys(actions);
    const { file, line } = list[0];
    const sendPromise = keys.length
      ? Promise.resolve(false)
      : sendDiscordNotification(plugin, `**${title}**\n${body}`);
    sendPromise.then(async (sent) => {
      if (sent && !keys.length) return;
      const askHook = getHooks().interactiveNotifyPrompter;
      if (keys.length && askHook) {
        const r = await askHook(plugin, title, body, keys, 600);
        if (r && actions[r]) return actions[r]();
        if (r === "__click__" && file) {
          if (plugin.app?.isDesktopHost) window?.focus?.();
          else plugin.host.activateObsidianApp();
          plugin.openLine(file, line ?? 0);
          return;
        }
        if (r != null) return;
      }
      showLocalNotification(plugin, title, body, file, line, actions);
    });
  }
}

export function playNotificationSound(plugin) {
  return Boolean(plugin.host.playSystemSound(plugin.settings.notifySound ?? "Pop"));
}

export function showLocalNotification(plugin, title, body, file, line, actions = {}) {
  const playedSound = playNotificationSound(plugin);
  const wantSilent = playedSound || !String(plugin.settings.notifySound ?? "Pop").trim();
  let notified = false;
  try {
    const n = new Notification(title, { body: body.replace(/\*\*/g, ""), silent: wantSilent });
    if (file) n.onclick = () => { window.focus(); plugin.openLine(file, line ?? 0); };
    notified = true;
  } catch { /* Notification unavailable */ }
  const actionKeys = Object.keys(actions || {});
  if (actionKeys.length && typeof document !== "undefined" && typeof document.createDocumentFragment === "function") {
    const frag = document.createDocumentFragment();
    const wrap = frag.appendChild(document.createElement("div"));
    wrap.className = "naut-notice-actions";
    const head = wrap.appendChild(document.createElement("div"));
    head.style.fontWeight = "600";
    head.textContent = title;
    if (body) {
      const desc = wrap.appendChild(document.createElement("div"));
      desc.textContent = body.replace(/\*\*/g, "");
    }
    const row = wrap.appendChild(document.createElement("div"));
    row.style.marginTop = "6px";
    row.style.display = "flex";
    row.style.gap = "6px";
    const notice = new OB.Notice(frag, 15000);
    for (const k of actionKeys) {
      const btn = row.appendChild(document.createElement("button"));
      btn.textContent = k;
      btn.onclick = async () => { try { await actions[k](); } finally { notice.hide?.(); } };
    }
    return;
  }
  if (!notified) new OB.Notice(`${title}\n${body}`, 8000);
}

export function sayNotification(plugin, title, body, file, line) {
  sendDiscordNotification(plugin, `**${title}**\n${body}`).then((sent) => {
    if (!sent) showLocalNotification(plugin, title, body, file, line);
  });
}
