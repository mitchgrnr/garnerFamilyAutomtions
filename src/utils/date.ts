/**
 * Formats a Date object to America/Chicago YYYY-MM-DD string.
 * @param date The date to format.
 * @returns The formatted date string.
 */
export function getCentralDateStr(date: Date): string {
  const options: Intl.DateTimeFormatOptions = {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  };
  const parts = new Intl.DateTimeFormat("en-US", options).formatToParts(date);
  const month = parts.find(p => p.type === "month")?.value ?? "01";
  const day = parts.find(p => p.type === "day")?.value ?? "01";
  const year = parts.find(p => p.type === "year")?.value ?? "1970";
  return `${year}-${month}-${day}`;
}

/**
 * Gets the weekday name in America/Chicago timezone.
 * @param date The date object.
 * @returns Weekday name (e.g. "Sunday").
 */
export function getCentralDayOfWeek(date: Date): string {
  const options: Intl.DateTimeFormatOptions = {
    timeZone: "America/Chicago",
    weekday: "long",
  };
  return new Intl.DateTimeFormat("en-US", options).format(date);
}

/**
 * Gets the day of the month (1-31) in America/Chicago timezone.
 * @param date The date object.
 * @returns The day of the month.
 */
export function getCentralDayOfMonth(date: Date): number {
  const options: Intl.DateTimeFormatOptions = {
    timeZone: "America/Chicago",
    day: "numeric",
  };
  return parseInt(new Intl.DateTimeFormat("en-US", options).format(date), 10);
}

/**
 * Checks if a given Date is the last day of the month in America/Chicago.
 * @param date The date object.
 * @returns True if it's the last day of the month.
 */
export function isCentralLastDayOfMonth(date: Date): boolean {
  const tomorrow = new Date(date.getTime() + 24 * 60 * 60 * 1000);
  return getCentralDayOfMonth(tomorrow) === 1;
}

/**
 * Constructs a full ISO-8601 timestamp with America/Chicago timezone offset.
 * @param dateStr The date in YYYY-MM-DD.
 * @param timeStr The time in HH:MM (24-hour format).
 * @returns Complete ISO-8601 string.
 */
export function getCentralDateTimeISO(dateStr: string, timeStr: string): string {
  const dt = new Date(`${dateStr}T${timeStr}:00`);
  const tzStr = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    timeZoneName: "longOffset",
  }).format(dt);
  const match = tzStr.match(/GMT([-+]\d+):?(\d+)?/);
  if (!match) return `${dateStr}T${timeStr}:00-05:00`;
  const hours = Math.abs(parseInt(match[1], 10)).toString().padStart(2, "0");
  const minutes = match[2] || "00";
  const offset = `${match[1].startsWith("-") ? "-" : "+"}${hours}:${minutes}`;
  return `${dateStr}T${timeStr}:00${offset}`;
}

/**
 * Extracts Chicago timezone time in HH:MM format.
 * @param date The Date object.
 */
export function getCentralTimeStr(date: Date): string {
  const options: Intl.DateTimeFormatOptions = {
    timeZone: "America/Chicago",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  };
  const parts = new Intl.DateTimeFormat("en-US", options).formatToParts(date);
  let hour = parts.find(p => p.type === "hour")?.value ?? "00";
  if (hour === "24") hour = "00";
  const minute = parts.find(p => p.type === "minute")?.value ?? "00";
  return `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
}

/**
 * Adds a specific number of minutes to an America/Chicago ISO-8601 string.
 * @param isoStr The starting ISO string.
 * @param minutes The minutes to add.
 */
export function addMinutesToISO(isoStr: string, minutes: number): string {
  const dt = new Date(isoStr);
  const future = new Date(dt.getTime() + minutes * 60 * 1000);
  const dateStr = getCentralDateStr(future);
  const timeStr = getCentralTimeStr(future);
  return getCentralDateTimeISO(dateStr, timeStr);
}

/**
 * Normalizes an HH:MM time string, padding single-digit hours to HH:MM format.
 * Defaults to "08:00" if empty or invalid.
 * @param rawTime Input time string from template.
 */
export function padTimeStr(rawTime: string | null | undefined): string {
  const trimmed = (rawTime || "").trim();
  const match = trimmed.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return "08:00";
  return `${match[1].padStart(2, "0")}:${match[2]}`;
}
