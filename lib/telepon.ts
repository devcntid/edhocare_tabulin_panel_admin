/**
 * The one phone normaliser (admin form, CSV, patient app E-04 and Portal login). Rules: digits only, strip a +62/62 prefix,
 * collapse leading zeros to a single 0 ("00812345678" -> "0812345678"), then 10 to 13 digits. Empty input gives "".
 */
export function normalisasiHp(raw: string): string {
  let d = raw.replace(/\D/g, "");
  if (d.startsWith("62")) d = d.slice(2);
  d = d.replace(/^0+/, "");
  return d ? `0${d}` : "";
}

export const HP_VALID = /^[0-9]{10,13}$/;

/** Normalised number, or null when it is not 10 to 13 digits. */
export function hpValid(raw: string): string | null {
  const hp = normalisasiHp(raw);
  return HP_VALID.test(hp) ? hp : null;
}
