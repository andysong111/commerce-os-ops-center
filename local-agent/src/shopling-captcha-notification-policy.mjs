export const SHOPLING_CAPTCHA_REMINDER_INTERVAL_MS = 10 * 60_000;
export const SHOPLING_CAPTCHA_MAX_NOTIFICATIONS = 10;

export function notificationCount(challenge) {
  const stored = Number(challenge?.notificationCount);
  if (Number.isInteger(stored) && stored >= 0) return stored;
  return Number(challenge?.notifiedVersion || 0) > 0 ? 1 : 0;
}

export function shoplingCaptchaNotificationDecision(challenge, time = Date.now(), policy = {}) {
  const configuredIntervalMs = Number(policy.reminderIntervalMs);
  const reminderIntervalMs = Number.isFinite(configuredIntervalMs) && configuredIntervalMs >= 60_000
    ? Math.floor(configuredIntervalMs)
    : SHOPLING_CAPTCHA_REMINDER_INTERVAL_MS;
  const configuredMaxNotifications = Number(policy.maxNotifications);
  const maxNotifications = Number.isInteger(configuredMaxNotifications) && configuredMaxNotifications >= 1
    ? configuredMaxNotifications
    : SHOPLING_CAPTCHA_MAX_NOTIFICATIONS;
  const count = notificationCount(challenge);
  if (count >= maxNotifications) {
    return { send: false, reason: "LIMIT_REACHED", count };
  }
  if (count === 0) return { send: true, reason: "INITIAL", count };
  if (Number.isInteger(challenge.imageVersion) && Number.isInteger(challenge.notifiedVersion)
    && challenge.notifiedVersion > 0 && challenge.imageVersion > challenge.notifiedVersion) {
    return { send: true, reason: "IMAGE_UPDATED", count };
  }
  const lastNotifiedAt = Date.parse(challenge?.lastNotifiedAt || challenge?.createdAt || "");
  if (!Number.isFinite(lastNotifiedAt)) {
    return { send: false, reason: "LAST_NOTIFICATION_UNKNOWN", count };
  }
  const elapsedMs = Number(time) - lastNotifiedAt;
  if (elapsedMs < reminderIntervalMs) {
    return {
      send: false,
      reason: "WAITING_INTERVAL",
      count,
      nextAt: new Date(lastNotifiedAt + reminderIntervalMs).toISOString(),
    };
  }
  return { send: true, reason: "REMINDER_DUE", count };
}

