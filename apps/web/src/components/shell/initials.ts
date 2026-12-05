// Up to two initials from a name, id or email, as the prototype draws avatars.
export function initials(value: string | undefined): string {
  const words = String(value || "?").split(/[\s._@/-]+/).filter(Boolean).slice(0, 2);
  return words.map((word) => word[0]).join("").toUpperCase();
}
