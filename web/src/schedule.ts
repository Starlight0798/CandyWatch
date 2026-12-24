import type { Monitor } from "./types";
import { t } from "./i18n";

export const secondsPerDay = 86_400;
export function scheduleSeconds({
  start,
  end,
}: NonNullable<Monitor["schedule"]>) {
  const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  if (!clock.test(start) || !clock.test(end)) return 0;
  const seconds = (value: string) => {
    const [hours, minutes] = value.split(":").map(Number);
    return hours * 3600 + minutes * 60;
  };
  return (seconds(end) - seconds(start) + secondsPerDay) % secondsPerDay;
}

export function dailyRequests(
  interval: number | null,
  schedule: Monitor["schedule"],
) {
  if (interval === null) return null;
  if (!schedule) return secondsPerDay / interval;
  const duration = scheduleSeconds(schedule);
  if (!duration || !schedule.interval) return null;
  return duration / schedule.interval + (secondsPerDay - duration) / interval;
}

export function scheduleLabel({ interval, schedule }: Monitor) {
  const regular = `${t("每", "every")} ${interval}s`;
  return schedule
    ? `${regular} · ${schedule.start}–${schedule.end} ${t("每", "every")} ${schedule.interval}s (${t("服务器时间", "server time")})`
    : regular;
}
