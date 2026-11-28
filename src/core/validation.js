const DISCORD_WEBHOOK_RE = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9._-]+(?:\?.*)?$/i;

export function isValidDiscordWebhook(url) {
  return DISCORD_WEBHOOK_RE.test(String(url || "").trim());
}
