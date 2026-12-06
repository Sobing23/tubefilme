// Regel "Film erschien erst nach dem Upload" (seit 06.12.2026).
//
// Ein Film kann nicht über ein Jahr vor seiner Uraufführung auf YouTube
// gestanden haben. Am 06.12.2026 standen so 15 Fehlzuordnungen in der
// Bibliothek, alle über einen Allerweltstitel: "Ballerina" (Upload 2023) als
// "From the World of John Wick: Ballerina" (2025), "Dracula" (Upload 2014)
// als "Dracula - Die Auferstehung" (2025), "Les Miserables" (Upload 2014) als
// "Die Wütenden" (2019).
//
// Ein Jahr Abstand, weil TMDB bei Videopremieren oft ein späteres Datum
// führt als der tatsächliche Start ("Bull Shark 3 (2024)": TMDB August 2025,
// Upload Mai 2025 -- richtig zugeordnet).
const TAG = 864e5;
export const UPLOAD_SPIELRAUM_TAGE = 365;

export function erschienNachUpload(releaseDate, publishedAt) {
  const r = Date.parse(releaseDate || "");
  const u = Date.parse(publishedAt || "");
  if (!Number.isFinite(r) || !Number.isFinite(u)) return false;
  return r - u > UPLOAD_SPIELRAUM_TAGE * TAG;
}
