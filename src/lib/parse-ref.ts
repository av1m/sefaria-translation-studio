export interface ParsedRef {
  ref: string;
  indexTitle: string;
}

const SEFARIA_URL_RE =
  /^https?:\/\/(?:www\.)?sefaria\.org(?:\.il)?\//i;

const REF_ADDRESS_RE =
  /^(.+?)[ .](\d+[ab]?(?:[.:]\d+[ab]?)*(?:-\d+[ab]?(?:[.:]\d+[ab]?)*)?)$/i;

export function parseRef(input: string): ParsedRef {
  let raw = input.trim();

  if (SEFARIA_URL_RE.test(raw)) {
    const url = new URL(raw);
    raw = decodeURIComponent(url.pathname.slice(1)); // strip leading /
    raw = raw.replace(/\/+$/, ""); // trailing slashes
  }

  raw = raw.replace(/[_\s]+/g, " ").trim();
  const address = REF_ADDRESS_RE.exec(raw);
  if (!address) return { ref: raw, indexTitle: raw };

  const [, indexTitle, sections] = address;
  const normalized = sections.toLowerCase().replace(/\./g, ":").replace(/\b0+(?=\d)/g, "");
  return { ref: `${indexTitle} ${normalized}`, indexTitle };
}

/** Return the top-level chapter or Talmud page when the Ref stays within one. */
export function chapterRef(input: string): string | null {
  try {
    const { ref, indexTitle } = parseRef(input);
    const [start, end] = ref.slice(indexTitle.length).trim().split("-");
    if (!start) return null;
    const startParts = start.split(":");
    const endParts = end?.split(":");
    // Sefaria ranges can omit the shared prefix, e.g. Genesis 1:2-5.
    if (endParts && endParts.length >= startParts.length && endParts[0] !== startParts[0]) {
      return null;
    }
    return `${indexTitle} ${startParts[0]}`;
  } catch {
    return null;
  }
}

const SEFARIA_WEB_BASE = "https://www.sefaria.org";

/** Build a Sefaria.org reader URL from a canonical Ref string. */
export function refToSefariaUrl(ref: string, lang?: string): string {
  const { ref: canonicalRef, indexTitle } = parseRef(ref);
  const sections = canonicalRef.slice(indexTitle.length).trim();
  const titlePath = indexTitle.replace(/ /g, "_");
  const path = sections
    ? `${titlePath}.${sections.replace(/:/g, ".")}`
    : titlePath;
  const url = `${SEFARIA_WEB_BASE}/${path}`;
  if (!lang) return url;
  return `${url}?lang=${encodeURIComponent(lang)}`;
}
