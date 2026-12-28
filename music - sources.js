/* MIXORA — external music sources
   Jamendo + Internet Archive
   Existing local library and Spotify module are not modified.
*/
(() => {
  "use strict";

  const JAMENDO_CLIENT_ID = "0dad70b4";
  const JAMENDO_API = "https://api.jamendo.com/v3.0/tracks/";
  const ARCHIVE_API = "https://archive.org/advancedsearch.php";

  const MAX_RESULTS = 15;

  function clean(value) {
    return String(value || "").trim();
  }

  function uniqueById(items) {
    const map = new Map();

    for (const item of items) {
      if (item && item.id && !map.has(item.id)) {
        map.set(item.id, item);
      }
    }

    return Array.from(map.values());
  }

  async function fetchJSON(url, timeout = 15000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);

    try {
      const response = await fetch(url, {
        method: "GET",
        signal: controller.signal
      });

      if (!response.ok) {
        throw new Error("HTTP " + response.status);
      }

      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }

  function jamendoURL(params) {
    const url = new URL(JAMENDO_API);

    url.searchParams.set("client_id", JAMENDO_CLIENT_ID);
    url.searchParams.set("format", "json");
    url.searchParams.set("limit", String(MAX_RESULTS));
    url.searchParams.set("type", "single albumtrack");
    url.searchParams.set("audioformat", "mp32");
    url.searchParams.set("imagesize", "300");

    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value);
    }

    return url.toString();
  }

  function normalizeJamendo(track) {
    const id = String(track.id || "");

    return {
      id: "jamendo_" + id,
      source: "jamendo",
      sourceId: id,

      name: clean(track.name) || "Без названия",
      artist: clean(track.artist_name) || "Неизвестный исполнитель",
      album: clean(track.album_name),

      artwork: track.image || track.album_image || "",
      streamUrl: track.audio || "",

      sourceUrl:
        track.shareurl ||
        track.shorturl ||
        ("https://www.jamendo.com/track/" + id),

      onlineOnly: true,

      downloadAllowed: track.audiodownload_allowed === true,
      downloadUrl:
        track.audiodownload_allowed === true
          ? (track.audiodownload || "")
          : "",

      licenseUrl: track.license_ccurl || "",
      duration: Number(track.duration) || 0,
      added: Date.now()
    };
  }

  async function searchJamendo(query) {
    const q = clean(query);

    if (!q) return [];

    const requests = [
      fetchJSON(jamendoURL({ namesearch: q })),
      fetchJSON(jamendoURL({ fuzzytags: q }))
    ];

    const settled = await Promise.allSettled(requests);
    const tracks = [];

    for (const result of settled) {
      if (result.status !== "fulfilled") continue;

      const data = result.value;

      if (data && data.headers && data.headers.status === "failed") {
        continue;
      }

      if (data && Array.isArray(data.results)) {
        tracks.push(...data.results.map(normalizeJamendo));
      }
    }

    return uniqueById(tracks);
  }

  function escapeArchiveQuery(value) {
    return value
      .replace(/[\\()[\]{}"]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  async function searchArchive(query) {
    const q = escapeArchiveQuery(clean(query));

    if (!q) return [];

    const searchExpression =
      'mediatype:audio AND (' +
      'title:(' + q + ') OR ' +
      'creator:(' + q + ') OR ' +
      'subject:(' + q + ') OR ' +
      'description:(' + q + ')' +
      ')';

    const url = new URL(ARCHIVE_API);

    url.searchParams.set("q", searchExpression);
    url.searchParams.set(
      "fl[]",
      "identifier,title,creator,year,description"
    );
    url.searchParams.set("rows", String(MAX_RESULTS));
    url.searchParams.set("page", "1");
    url.searchParams.set("output", "json");

    const data = await fetchJSON(url.toString());

    const docs =
      data &&
      data.response &&
      Array.isArray(data.response.docs)
        ? data.response.docs
        : [];

    return docs.map(item => {
      const identifier = clean(item.identifier);

      return {
        id: "archive_" + identifier,
        source: "archive",
        sourceId: identifier,

        name: clean(item.title) || "Без названия",
        artist: Array.isArray(item.creator)
          ? item.creator.join(", ")
          : clean(item.creator) || "Неизвестный исполнитель",

        album: "",
        artwork: "",

        streamUrl: "",
        sourceUrl: "https://archive.org/details/" + identifier,

        onlineOnly: true,
        downloadAllowed: false,
        downloadUrl: "",
        licenseUrl: "",

        duration: 0,
        added: Date.now()
      };
    });
  }

  async function resolveArchiveTrack(track) {
    if (!track || track.source !== "archive") {
      throw new Error("Это не трек Internet Archive.");
    }

    if (track.streamUrl) {
      return track;
    }

    const identifier = clean(track.sourceId);

    if (!identifier) {
      throw new Error("Не найден ID записи.");
    }

    const url =
      "https://archive.org/metadata/" +
      encodeURIComponent(identifier);

    const data = await fetchJSON(url);

    const files = Array.isArray(data.files) ? data.files : [];

    const audioExtensions = [
      "mp3",
      "ogg",
      "oga",
      "m4a",
      "flac",
      "wav"
    ];

    const candidates = files
      .filter(file => {
        const name = clean(file.name);
        const extension = name.split(".").pop().toLowerCase();

        return (
          audioExtensions.includes(extension) &&
          !name.includes("__ia_thumb") &&
          !file.private &&
          file.source !== "original"
        );
      })
      .sort((a, b) => {
        const preferred = ["mp3", "ogg", "m4a", "flac", "wav"];

        const extA = clean(a.name).split(".").pop().toLowerCase();
        const extB = clean(b.name).split(".").pop().toLowerCase();

        return preferred.indexOf(extA) - preferred.indexOf(extB);
      });

    if (!candidates.length) {
      throw new Error("В этой записи не найден доступный аудиофайл.");
    }

    const selected = candidates[0];

    track.streamUrl =
      "https://archive.org/download/" +
      encodeURIComponent(identifier) +
      "/" +
      selected.name
        .split("/")
        .map(encodeURIComponent)
        .join("/");

    track.duration = Number(selected.length) || track.duration || 0;

    return track;
  }

  async function resolveTrack(track) {
    if (!track) {
      throw new Error("Трек не выбран.");
    }

    if (track.source === "archive") {
      return resolveArchiveTrack(track);
    }

    if (track.source === "jamendo") {
      if (!track.streamUrl) {
        throw new Error("У Jamendo нет доступного аудиопотока.");
      }

      return track;
    }

    throw new Error("Неизвестный музыкальный источник.");
  }

  async function search(query) {
    const q = clean(query);

    if (!q) {
      return {
        query: "",
        results: [],
        errors: []
      };
    }

    const jobs = await Promise.allSettled([
      searchJamendo(q),
      searchArchive(q)
    ]);

    const results = [];
    const errors = [];

    if (jobs[0].status === "fulfilled") {
      results.push(...jobs[0].value);
    } else {
      errors.push({
        source: "Jamendo",
        message: jobs[0].reason?.message || "Ошибка поиска"
      });
    }

    if (jobs[1].status === "fulfilled") {
      results.push(...jobs[1].value);
    } else {
      errors.push({
        source: "Internet Archive",
        message: jobs[1].reason?.message || "Ошибка поиска"
      });
    }

    return {
      query: q,
      results: uniqueById(results),
      errors
    };
  }

  window.MIXORA_SOURCES = {
    search,
    searchJamendo,
    searchArchive,
    resolveTrack,
    resolveArchiveTrack,

    getSources() {
      return ["jamendo", "archive"];
    }
  };

})();
