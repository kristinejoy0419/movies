// Tiny TMDB client. Works with either a v3 API key or a v4 "API Read Access Token".
// Get one free at https://www.themoviedb.org/settings/api

window.TMDB = (() => {
  const BASE = "https://api.themoviedb.org/3";
  const IMG = "https://image.tmdb.org/t/p/";
  const REGION = "US";

  // TMDB genre ids -> our catalog tags, so titles you type in still steer suggestions.
  const GENRE_TAGS = {
    28: "action", 12: "adventure", 16: "animation", 35: "comedy", 80: "crime",
    99: "documentary", 18: "drama", 10751: "family", 14: "fantasy", 36: "history",
    27: "horror", 10402: "musical", 9648: "mystery", 10749: "romance", 878: "sci-fi",
    53: "thriller", 10752: "war", 37: "western",
    // TV genres
    10759: "action", 10762: "family", 10765: "sci-fi", 10768: "war",
  };

  // Streaming services people can pick in Settings (TMDB watch-provider ids, US).
  const SERVICES = [
    { id: 8, name: "Netflix" },
    { id: 337, name: "Disney+" },
    { id: 9, name: "Prime Video" },
    { id: 1899, name: "Max" },
    { id: 15, name: "Hulu" },
    { id: 350, name: "Apple TV+" },
    { id: 531, name: "Paramount+" },
    { id: 386, name: "Peacock" },
  ];

  let key = "";
  // Poster from Wikipedia, used when there's no TMDB key yet.
  async function wikiPoster(title, year, kind) {
    const url = new URL("https://en.wikipedia.org/w/api.php");
    const q = `${title} ${year || ""} ${kind === "series" ? "TV series" : "film"}`;
    Object.entries({
      action: "query", format: "json", origin: "*", generator: "search", gsrsearch: q, gsrlimit: "1",
      prop: "pageimages", piprop: "thumbnail", pithumbsize: "342", pilicense: "any",
    }).forEach(([k, v]) => url.searchParams.set(k, v));
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Wikipedia ${res.status}`);
    const pages = Object.values((await res.json()).query?.pages || {});
    return (pages[0] && pages[0].thumbnail && pages[0].thumbnail.source) || "";
  }

  const setKey = (k) => { key = (k || "").trim(); };
  const hasKey = () => !!key;

  async function get(path, params = {}) {
    if (!key) throw new Error("No TMDB key");
    const url = new URL(BASE + path);
    const isToken = key.startsWith("eyJ");
    if (!isToken) url.searchParams.set("api_key", key);
    url.searchParams.set("language", "en-US");
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") url.searchParams.set(k, v);
    const res = await fetch(url, isToken ? { headers: { Authorization: `Bearer ${key}` } } : {});
    if (!res.ok) throw new Error(`TMDB ${res.status}`);
    return res.json();
  }

  const isoDaysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
  const today = () => new Date().toISOString().slice(0, 10);

  // Find a title (movie or series) by name. Returns a normalized object or null.
  async function find(title, year, kind = "movie") {
    const path = kind === "series" ? "/search/tv" : "/search/movie";
    const params = { query: title, include_adult: "false" };
    if (year) params[kind === "series" ? "first_air_date_year" : "year"] = year;
    let data = await get(path, params);
    if (!data.results.length && kind === "movie") data = await get("/search/tv", { query: title });
    const r = data.results[0];
    return r ? normalize(r) : null;
  }

  function normalize(r) {
    return {
      tmdbId: r.id,
      mediaType: r.title ? "movie" : "tv",
      title: r.title || r.name,
      year: Number((r.release_date || r.first_air_date || "").slice(0, 4)) || undefined,
      poster: r.poster_path ? IMG + "w342" + r.poster_path : "",
      overview: r.overview || "",
      date: r.release_date || r.first_air_date || "",
      score: r.vote_count >= 20 ? Math.round(r.vote_average * 10) / 10 : null,
      tags: [...new Set((r.genre_ids || []).map((g) => GENRE_TAGS[g]).filter(Boolean))],
      genreIds: r.genre_ids || [],
    };
  }

  const list = (data) => data.results.filter((r) => !r.adult).map(normalize);

  const nowPlaying = async () => list(await get("/movie/now_playing", { region: REGION }));

  const newOnStreaming = async (serviceIds) => list(await get("/discover/movie", {
    watch_region: REGION,
    with_watch_monetization_types: "flatrate",
    with_watch_providers: (serviceIds && serviceIds.length ? serviceIds : SERVICES.map((s) => s.id)).join("|"),
    "primary_release_date.gte": isoDaysAgo(150),
    "primary_release_date.lte": today(),
    sort_by: "popularity.desc",
    include_adult: "false",
  }));

  // New releases rated G or PG in the US (theaters or streaming).
  const newForKids = async () => list(await get("/discover/movie", {
    certification_country: REGION,
    "certification.lte": "PG",
    "primary_release_date.gte": isoDaysAgo(150),
    "primary_release_date.lte": today(),
    sort_by: "popularity.desc",
    include_adult: "false",
    "vote_count.gte": 5,
  }));

  // Rating, score, poster and where it's streaming (US), in one call.
  async function details(tmdbId, mediaType = "movie") {
    const isTv = mediaType === "tv";
    const d = await get(`/${mediaType}/${tmdbId}`, {
      append_to_response: (isTv ? "content_ratings" : "release_dates") + ",watch/providers,external_ids",
    });
    let rating = "";
    if (isTv) {
      rating = ((d.content_ratings?.results || []).find((r) => r.iso_3166_1 === REGION) || {}).rating || "";
    } else {
      const us = (d.release_dates?.results || []).find((r) => r.iso_3166_1 === REGION);
      rating = ((us?.release_dates || []).find((x) => x.certification) || {}).certification || "";
    }
    const wp = (d["watch/providers"]?.results || {})[REGION] || {};
    const names = (arr) => [...new Set((arr || []).sort((a, b) => a.display_priority - b.display_priority).map((p) => cleanProvider(p.provider_name)))];
    return {
      tmdbId: d.id,
      mediaType,
      rating,
      score: d.vote_count >= 20 ? Math.round(d.vote_average * 10) / 10 : null,
      rt: await rottenTomatoes(d.external_ids?.wikidata_id),
      rtChecked: true,
      poster: d.poster_path ? IMG + "w342" + d.poster_path : "",
      streaming: names(wp.flatrate).concat(names(wp.free), names(wp.ads)).filter((v, i, a) => a.indexOf(v) === i).slice(0, 4),
      providerIds: (wp.flatrate || []).map((p) => p.provider_id),
      rentBuy: !!((wp.rent && wp.rent.length) || (wp.buy && wp.buy.length)),
      link: wp.link || "",
      date: d.release_date || d.first_air_date || "",
      fetched: Date.now(),
    };
  }
  // Rotten Tomatoes critics score (0-100), or null when there isn't one. RT has no open API, so this
  // reads the score Wikidata keeps for the title (updated from RT), or else the score quoted in the
  // English Wikipedia article ("On Rotten Tomatoes, the film holds an approval rating of 91%...").
  const WIKI_UA = { "Api-User-Agent": "MovieNightFamilySite/1.0" };
  async function rottenTomatoes(wikidataId) {
    if (!wikidataId) return null;
    try {
      const e = (await (await fetch(`https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${wikidataId}&props=sitelinks|claims&sitefilter=enwiki&format=json&origin=*`, { headers: WIKI_UA })).json()).entities[wikidataId] || {};
      const rt = (e.claims?.P444 || []).filter((c) => (c.qualifiers?.P447 || []).some((q) => q.datavalue?.value?.id === "Q105584"))
        .map((c) => ({ v: parseInt(c.mainsnak?.datavalue?.value, 10), t: c.qualifiers?.P585?.[0]?.datavalue?.value?.time || "" }))
        .filter((x) => Number.isFinite(x.v) && x.v <= 100).sort((x, y) => (y.t > x.t ? 1 : -1));
      if (rt.length) return rt[0].v;
      const title = e.sitelinks?.enwiki?.title;
      if (!title) return null;
      const w = (await (await fetch(`https://en.wikipedia.org/w/api.php?action=parse&prop=wikitext&format=json&formatversion=2&origin=*&page=${encodeURIComponent(title)}`, { headers: WIKI_UA })).json()).parse?.wikitext || "";
      const re = /Rotten Tomatoes/g;
      let m;
      while ((m = re.exec(w))) {
        const hit = w.slice(m.index + 15, m.index + 415).match(/\{\{\s*Rotten Tomatoes prose\s*\|\s*(\d{1,3})\b|\b(\d{1,3}) ?(?:%|percent)/);
        if (hit) { const n = +(hit[1] || hit[2]); if (n <= 100) return n; }
      }
      return null;
    } catch (err) { return null; }
  }

  // "Netflix Standard with Ads" -> "Netflix", "Amazon Prime Video" -> "Prime Video", etc.
  function cleanProvider(n) {
    return n.replace(/ (Standard )?with Ads$/i, "").replace(/ Amazon Channel$/i, "").replace(/ Apple TV Channel$/i, "")
      .replace(/^Amazon Prime Video$/i, "Prime Video").replace(/^Disney Plus$/i, "Disney+").replace(/^Paramount Plus.*$/i, "Paramount+")
      .replace(/^Peacock Premium.*$/i, "Peacock").replace(/^HBO Max$/i, "Max");
  }

  // Kids: gore and scares are fine, but nothing with sexual content, suicide or self-harm, or Santa spoilers.
  // TMDB has no reliable content descriptors, so a title has to pass every check below:
  //  1. not on the blocked list and not a romance;
  //  2. no red-flag words in its TMDB keywords, summary, tagline, or any country's rating descriptors;
  //  3. not rated R, NC-17 or TV-MA unless it's been hand-checked (the catalog or the kids' watched list).
  //     Those ratings are where sexual content lives, and the free data can't tell us whether a given
  //     R movie has it (Clayface slipped through that way: its keywords are all body horror).
  const SEXUAL = /\b(sex|sexual\w*|sexy|sexo|nudity|nude|nudez|naked|topless|erotic\w*|seduc\w*|prostitut\w*|sex worker|call girl|hooker|stripper|strip club|brothel|adultery|affair|infidelity|cheating|mistress|lover|lovers|lust\w*|orgy|threesome|one[- ]night stand|hook[- ]?up|virgin\w*|lingerie|softcore|incest|rape\w*|molest\w*|escort|gigolo|porn\w*|bdsm|kink\w*|fetish|swinger\w*|sexploitation|polyamor\w*|romance|romantic|love scene)\b/i;
  const ROMANCE = 10749;
  const ADULT_RATINGS = new Set(["R", "NC-17", "X", "TV-MA", "NR-17"]);
  const clean = new Map();
  // Also no suicide, self-harm or Santa spoilers for the kids.
  const SELF_HARM = /\b(santa claus myth|no santa|santa (is|isn't) real|suicid\w*|self[- ]?harm|self[- ]?mutilation|cutting|overdose|hanging|jumping to death|kamikaze)\b/i;
  const KID_BLOCKED_TITLES = new Set([
    "buddy", "godzilla minus zero", // Minus Zero: sequel to Minus One (kamikaze / suicide themes)
    ...(window.SKIPPED_FOR_KIDS || []).map((s) => s.title.toLowerCase()),
  ]);
  // Hand-checked titles: kid picks in the catalog and what the kids have already watched.
  function kidApproved(title) {
    const t = title.toLowerCase();
    if ((window.CATALOG || []).some((c) => c.title.toLowerCase() === t && (c.for || []).some((f) => f === "jordan" || f === "tegan"))) return true;
    const seed = window.SEED_WATCHED || {};
    return [...(seed.jordan || []), ...(seed.tegan || [])].some((w) => (Array.isArray(w) ? w[0] : w).toLowerCase() === t);
  }
  async function isKidSafe(m) {
    const media = m.mediaType === "tv" ? "tv" : "movie";
    const k = media + m.tmdbId;
    if (!clean.has(k)) {
      clean.set(k, get(`/${media}/${m.tmdbId}`, { append_to_response: "keywords," + (media === "tv" ? "content_ratings" : "release_dates") }).then((d) => {
        const words = (d.keywords?.keywords || d.keywords?.results || []).map((x) => x.name);
        const ratings = media === "tv"
          ? (d.content_ratings?.results || []).map((r) => ({ c: r.iso_3166_1, rating: r.rating, descriptors: r.descriptors || [] }))
          : (d.release_dates?.results || []).flatMap((r) => (r.release_dates || []).map((x) => ({ c: r.iso_3166_1, rating: x.certification, descriptors: x.descriptors || [] })));
        const tags = [...words, ...ratings.flatMap((r) => r.descriptors)];
        const blurb = `${d.overview || ""} ${d.tagline || ""}`;
        if (tags.some((t) => SEXUAL.test(t) || SELF_HARM.test(t)) || SEXUAL.test(blurb) || /\bsuicid\w*|self[- ]?harm/i.test(blurb)) return false;
        const us = ratings.filter((r) => r.c === REGION && r.rating).map((r) => r.rating.toUpperCase());
        if (us.some((r) => ADULT_RATINGS.has(r)) && !kidApproved(d.title || d.name || m.title)) return false;
        return true;
      }).catch(() => false));
    }
    return clean.get(k);
  }
  async function kidFilter(list) {
    const ok = await Promise.all(list.map((m) => !KID_BLOCKED_TITLES.has(m.title.toLowerCase()) && !(m.genreIds || []).includes(ROMANCE) && isKidSafe(m)));
    return list.filter((_, i) => ok[i]);
  }

  // New releases filtered by genre. kids=true screens out sexual content (any rating).
  async function newByGenre({ genres = [], kids = false, services = null } = {}) {
    const params = {
      "primary_release_date.gte": isoDaysAgo(120),
      "primary_release_date.lte": today(),
      sort_by: "popularity.desc",
      include_adult: "false",
      "vote_count.gte": 3,
      with_genres: genres.join("|"),
    };
    if (kids) params.without_genres = String(ROMANCE);
    if (services) Object.assign(params, {
      watch_region: REGION,
      with_watch_monetization_types: "flatrate",
      with_watch_providers: (services.length ? services : SERVICES.map((s) => s.id)).join("|"),
    });
    const results = list(await get("/discover/movie", params));
    return kids ? kidFilter(results) : results;
  }

  // TV shows with episodes airing lately (new shows and new seasons), skipping news, reality, talk, soaps and kids' TV.
  async function newTv({ genres = [], services = null, kids = false } = {}) {
    const params = {
      "air_date.gte": isoDaysAgo(45),
      "air_date.lte": today(),
      sort_by: "popularity.desc",
      include_adult: "false",
      "vote_count.gte": 10,
      with_original_language: "en",
      with_genres: genres.join("|"),
      without_genres: "10763,10764,10767,10766,10762,99",
    };
    if (services) Object.assign(params, {
      watch_region: REGION,
      with_watch_monetization_types: "flatrate",
      with_watch_providers: (services.length ? services : SERVICES.map((s) => s.id)).join("|"),
    });
    const out = list(await get("/discover/tv", params)).map((m) => ({ ...m, kind: "series" }));
    return kids ? kidFilter(out) : out;
  }

  // New-season news for shows you liked: a season premiering within a month (a reminder), or one that just started.
  // shows: [{title, year, tmdbId}] -> [{...show, poster, seasonNote, soon}]
  async function seasonNews(shows, { aheadDays = 31, backDays = 30 } = {}) {
    // Every liked show with where its next season stands. hot = premieres within a month or just started.
    const fmt = (d) => new Date(d + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: d.slice(0, 4) === today().slice(0, 4) ? undefined : "numeric" });
    const out = await Promise.all(shows.map(async (sh) => {
      try {
        const id = sh.tmdbId || (await find(sh.title, sh.year, "series") || {}).tmdbId;
        if (!id) return null;
        const d = await get(`/tv/${id}`);
        const base = { title: d.name || sh.title, year: Number((d.first_air_date || "").slice(0, 4)) || sh.year, kind: "series", mediaType: "tv", tmdbId: id,
          poster: d.poster_path ? IMG + "w342" + d.poster_path : "" };
        const next = d.next_episode_to_air, last = d.last_episode_to_air, now = today();
        const seasons = (d.seasons || []).filter((x) => x.season_number > 0);
        // Next season premiere: from the next episode, or a listed season dated in the future.
        let prem = next && next.episode_number === 1 && next.air_date ? { n: next.season_number, date: next.air_date } : null;
        if (!prem) { const f = seasons.find((x) => x.air_date && x.air_date > now); if (f) prem = { n: f.season_number, date: f.air_date }; }
        // TMDB sometimes lists the new season before it has a date: check its first episode.
        const lastN = last ? last.season_number : 0;
        const upcoming = seasons.find((x) => x.season_number > lastN && !x.air_date);
        if (!prem && upcoming) {
          try {
            const sd = await get(`/tv/${id}/season/${upcoming.season_number}`);
            const ep = (sd.episodes || [])[0];
            const date = (ep && ep.air_date) || sd.air_date;
            if (date && date > now) prem = { n: upcoming.season_number, date };
          } catch (e) { /* no season details yet */ }
        }
        // Dates we know about that TMDB hasn't caught up with yet.
        const known = (window.SEASON_DATES || {})[(d.name || sh.title).toLowerCase()];
        if (!prem && known && known.date > now && known.season > lastN) prem = { n: known.season, date: known.date };
        if (prem && prem.date <= isoDaysAgo(-aheadDays)) return { ...base, hot: true, tier: 0, sort: prem.date, seasonNote: `Season ${prem.n} premieres ${fmt(prem.date)}` };
        const cur = next || last;
        if (cur && cur.season_number > 1) {
          const season = seasons.find((x) => x.season_number === cur.season_number);
          const start = season && season.air_date;
          if (start && start <= now && start >= isoDaysAgo(backDays)) return { ...base, hot: true, tier: 0, sort: start, seasonNote: `Season ${cur.season_number} is out now` };
        }
        if (prem) return { ...base, hot: false, tier: 1, sort: prem.date, seasonNote: `Season ${prem.n} premieres ${fmt(prem.date)}` };
        return null; // no release date announced: nothing to remind about
      } catch (e) { return null; }
    }));
    return out.filter(Boolean).sort((a, b) => a.tier - b.tier || a.sort.localeCompare(b.sort));
  }

  // In theaters now, optionally only certain genres.
  async function inTheaters(genres, { kids = false } = {}) {
    const data = await get("/movie/now_playing", { region: REGION });
    const keep = genres && genres.length ? new Set(genres) : null;
    const list = data.results.filter((r) => !r.adult && (!keep || (r.genre_ids || []).some((g) => keep.has(g)))).map(normalize);
    return kids ? kidFilter(list) : list;
  }

  const recommendations = async (tmdbId, mediaType = "movie") =>
    list(await get(`/${mediaType}/${tmdbId}/recommendations`));

  return { wikiPoster, rottenTomatoes, setKey, hasKey, find, details, newByGenre, newTv, seasonNews, inTheaters, nowPlaying, newOnStreaming, newForKids, recommendations, SERVICES };
})();
