const copy = {
  en: {
    label: "Advertised retention (days)",
    hint: "Leave blank if unknown. A red chip appears when a release exceeds the longest retention and every enabled provider, including backups, has a value.",
    range: "Enter a whole number from 1 to 20000.",
    days: (days: string) => `${days} days retention`,
    warning: "Beyond retention",
    explanation: "Older than the advertised retention of all enabled providers.",
  },
  de: {
    label: "Beworbene Aufbewahrung (Tage)",
    hint: "Leer lassen, wenn unbekannt. Ein roter Hinweis erscheint, wenn das Release älter als die längste Aufbewahrungszeit ist und alle aktiven Provider inklusive Backups einen Wert haben.",
    range: "Gib eine ganze Zahl zwischen 1 und 20000 ein.",
    days: (days: string) => `${days} Tage Aufbewahrung`,
    warning: "Zu alt",
    explanation: "Älter als die beworbene Aufbewahrungszeit aller aktiven Provider.",
  },
};

const language = globalThis.navigator?.language;
export const retentionCopy = language?.startsWith("de") ? copy.de : copy.en;

export function formatRetention(days: number) {
  return retentionCopy.days(new Intl.NumberFormat(language).format(days));
}
