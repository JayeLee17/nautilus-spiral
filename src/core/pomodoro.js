import { normalize } from "./time.js";

/**
 * Resolve configured Pomodoro duration in minutes (15, 25, or clamped custom 1-240).
 */
export function pomoMinutes(pomo) {
  const p = pomo || {};
  if (p.preset === "15") return 15;
  if (p.preset === "custom") return Math.min(240, Math.max(1, Math.round(Number(p.customMinutes) || 45)));
  return 25;
}

/**
 * Convert an active Pomodoro timestamp record into normalized [startMin, endMin] spiral minutes.
 */
export function pomoTimeRange(rec, cfg) {
  if (!rec || !Number.isFinite(rec.start) || !Number.isFinite(rec.end) || rec.end <= rec.start) return null;
  const d = new Date(rec.start);
  const startMin = normalize(d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60, cfg);
  const spanMin = Math.max(0.5, (rec.end - rec.start) / 60e3);
  return [startMin, startMin + spanMin];
}

/**
 * Split a Pomodoro interval [startMin, endMin] around nowMin into elapsed vs reserved sub-ranges.
 */
export function pomoSplit(startMin, endMin, nowMin) {
  if (endMin <= startMin) return { elapsed: null, reserved: null };
  if (nowMin <= startMin) return { elapsed: null, reserved: [startMin, endMin] };
  if (nowMin >= endMin) return { elapsed: [startMin, endMin], reserved: null };
  return { elapsed: [startMin, nowMin], reserved: [nowMin, endMin] };
}

/**
 * Format remaining Pomodoro milliseconds as MM:SS.
 */
export function pomoFormatLeft(ms) {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(sec / 60), s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
