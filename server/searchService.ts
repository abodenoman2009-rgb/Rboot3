import type { GroundedSource, WikiSearchResult } from "./types.ts";

export function cleanSearchQuery(input: string): string {
  const cleaned = input
    .trim()
    .replace(
      /^(ابحث عن|ابحث لي عن|ما هو|ما هي|من هو|من هي|كم سعر|اخبرني عن|أخبرني عن|حدثني عن)\s+/i,
      ""
    )
    .replace(/[؟?!.]+$/g, "")
    .trim();
  return cleaned || input.trim();
}

async function queryWikipediaLang(
  lang: "ar" | "en",
  query: string,
  timeoutMs: number
): Promise<{ title: string; summary?: string; url: string } | null> {
  const host = `${lang}.wikipedia.org`;
  const searchUrl = `https://${host}/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
    query
  )}&format=json&utf8=1&srlimit=1`;

  const searchRes = await fetch(searchUrl, {
    headers: {
      Accept: "application/json",
      "User-Agent": "RafeeqApp/1.0",
    },
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!searchRes.ok) return null;

  const searchJson = (await searchRes.json()) as {
    query?: { search?: Array<{ title?: string }> };
  };
  const topTitle = searchJson.query?.search?.[0]?.title?.trim();
  if (!topTitle) return null;

  const extractUrl = `https://${host}/w/api.php?action=query&prop=extracts&exintro=1&explaintext=1&exchars=650&redirects=1&format=json&utf8=1&titles=${encodeURIComponent(
    topTitle
  )}`;

  const extractRes = await fetch(extractUrl, {
    headers: {
      Accept: "application/json",
      "User-Agent": "RafeeqApp/1.0",
    },
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!extractRes.ok) {
    return {
      title: topTitle,
      url: `https://${host}/wiki/${encodeURIComponent(topTitle.replace(/ /g, "_"))}`,
    };
  }

  const extractJson = (await extractRes.json()) as {
    query?: {
      pages?: Record<string, { title?: string; extract?: string }>;
    };
  };
  const pages = extractJson.query?.pages;
  const firstKey = pages ? Object.keys(pages)[0] : undefined;
  const page = firstKey && firstKey !== "-1" ? pages?.[firstKey] : undefined;
  const resolvedTitle = page?.title?.trim() || topTitle;
  const rawExtract = page?.extract?.replace(/\s+/g, " ").trim() || "";
  const summary = rawExtract ? rawExtract.slice(0, 520) : undefined;

  return {
    title: resolvedTitle,
    summary,
    url: `https://${host}/wiki/${encodeURIComponent(resolvedTitle.replace(/ /g, "_"))}`,
  };
}

export async function searchWikipediaAr(rawQuery: string): Promise<WikiSearchResult> {
  const query = cleanSearchQuery(rawQuery);
  const googleUrl = `https://www.google.com/search?q=${encodeURIComponent(query)}`;

  try {
    const arResult = await queryWikipediaLang("ar", query, 3200);
    if (arResult) {
      return {
        query,
        wikiTitle: arResult.title,
        summary: arResult.summary,
        wikiUrl: arResult.url,
        googleUrl,
      };
    }

    const enResult = await queryWikipediaLang("en", query, 2500);
    if (enResult) {
      return {
        query,
        wikiTitle: enResult.title,
        summary: enResult.summary,
        wikiUrl: enResult.url,
        googleUrl,
      };
    }

    return { query, googleUrl };
  } catch {
    return { query, googleUrl };
  }
}

export function buildFallbackSources(wiki: WikiSearchResult): GroundedSource[] {
  const sources: GroundedSource[] = [];
  if (wiki.wikiUrl && wiki.wikiTitle) {
    sources.push({
      title: `${wiki.wikiTitle} — ويكيبيديا`,
      uri: wiki.wikiUrl,
    });
  }
  sources.push({
    title: `فتح نتائج البحث في جوجل (${wiki.query})`,
    uri: wiki.googleUrl,
  });
  return sources;
}

export function extractGroundingSources(
  chunks: Array<{ web?: { uri?: string; title?: string } }> | undefined
): GroundedSource[] {
  if (!Array.isArray(chunks)) return [];
  const seen = new Set<string>();
  const sources: GroundedSource[] = [];
  for (const chunk of chunks) {
    const uri = chunk?.web?.uri?.trim();
    const title = chunk?.web?.title?.trim() || uri || "";
    if (!uri || seen.has(uri)) continue;
    try {
      const parsed = new URL(uri);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
    } catch {
      continue;
    }
    seen.add(uri);
    sources.push({ title, uri });
    if (sources.length >= 4) break;
  }
  return sources;
}
