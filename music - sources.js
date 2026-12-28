
/* MIXORA — Multi-source music search
   Sources: Jamendo + Internet Archive
   Keeps existing IndexedDB and Spotify module untouched.
*/
(() => {
  "use strict";

  const JAMENDO_CLIENT_ID = "0dad70b4";

  const JAMENDO_API = "https://api.jamendo.com/v3.0";
  const ARCHIVE_SEARCH = "https://archive.org/advancedsearch.php";
  const ARCHIVE_METADATA = "https://archive.org/metadata";

  const MAX_RESULTS_PER_SOURCE = 20;

  function clean(value) {
    if (value === null || value === undefined) return "";
    return String(value).trim();
  }

  function safeNumber(value, fallback = 0) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  async function fetchJSON(url) {
    const response = await fetch(url, {
      method: "GET",
      headers: { "Accept": "application/json" }
    });

    if (!response.ok) {
      throw new Error("HTTP " + response.status);
    }

    return response.json();
  }

  function normalizeJamendo(track) {
    const id = clean(track.id);
    if (!id) return null;

    const streamUrl = clean(track.audio);

    return {
      id: "jamendo_" + id,
      source: "jamendo",
      sourceId: id,

      name: clean(track.name) || "Без названия",
      artist: clean(track.artist_name) || "Неизвестный исполнитель",
      album: clean(track.album_name) || "",
      artwork: clean(track.album_image || track.image),

      streamUrl: streamUrl || null,
      spotifyUri: null,
      sourceUrl: clean(track.shareurl),

      onlineOnly: true,
      downloadAllowed:
        track.audiodownload_allowed === true &&
        Boolean(clean(track.audiodownload)),
      downloadUrl:
        track.audiodownload_allowed === true
          ? clean(track.audiodownload)
          : null,

      duration: safeNumber(track.duration),
      added: Date.now()
    };
  }

  async function searchJamendo(query, limit = MAX_RESULTS_PER_SOURCE) {
    const q = clean(query);
    if (!q) return [];

    const params = new URLSearchParams({
      client_id: JAMENDO_CLIENT_ID,
      format: "json",
      limit: String(Math.min(Math.max(limit, 1), 50)),
      namesearch: q,
      type: "single albumtrack",
      audioformat: "mp32",
      imagesize: "300"
    });

    const data = await fetchJSON(
      JAMENDO_API + "/tracks/?" + params.toString()
    );

    if (data.headers && data.headers.status !== "success") {
      throw new Error("Jamendo: API вернул ошибку");
    }

    return (data.results || [])
      .map(normalizeJamendo)
      .filter(Boolean);
  }

  function escapeArchiveQuery(value) {
    return clean(value)
      .replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function normalizeArchiveItem(item) {
    const id = clean(item.identifier);
    if (!id) return null;

    const title = clean(item.title) || "Без названия";

    let artist = item.creator;
    if (Array.isArray(artist)) {
      artist = artist.join(", ");
    }
    artist = clean(artist) || "Неизвестный исполнитель";

    return {
      id: "archive_" + id,
      source: "archive",
      sourceId: id,

      name: title,
      artist,
      album: "",
      artwork: "https://archive.org/services/img/" +
        encodeURIComponent(id),

      streamUrl: null,
      spotifyUri: null,
      sourceUrl: "https://archive.org/details/" +
        encodeURIComponent(id),

      onlineOnly: true,
      downloadAllowed: false,
      downloadUrl: null,

      duration: 0,
      added: Date.now()
    };
  }

  async function searchArchive(query, limit = MAX_RESULTS_PER_SOURCE) {
    const q = escapeArchiveQuery(query);
    if (!q) return [];

    const params = new URLSearchParams({
      q: 'mediatype:audio AND (title:("' + q +
        '") OR creator:("' + q + '"))',
      fl: "identifier,title,creator,year",
      rows: String(Math.min(Math.max(limit, 1), 50)),
      page: "1",
      output: "json",
      "sort[]": "downloads desc"
    });

    const data = await fetchJSON(
      ARCHIVE_SEARCH + "?" + params.toString()
    );

    const docs = data.response && data.response.docs
      ? data.response.docs
      : [];

    return docs.map(normalizeArchiveItem).filter(Boolean);
  }

  function getExtension(filename) {
    const match = clean(filename).toLowerCase().match(/\.([a-z0-9]+)$/);
    return match ? match[1] : "";
  }

  function isUsableAudioFile(file) {
    if (!file || !file.name) return false;

    if (
      file.private === true ||
      file.private === "true"
    ) return false;

    const name = clean(file.name).toLowerCase();
    const format = clean(file.format).toLowerCase();
    const ext = getExtension(name);

    const allowedExtensions = [
      "mp3", "ogg", "oga", "m4a", "flac", "wav"
    ];

    const allowedFormats = [
      "mp3", "vbr mp3", "ogg vorbis", "ogg",
      "flac", "wave", "wav", "aac", "m4a"
    ];

    return (
      allowedExtensions.includes(ext) ||
      allowedFormats.includes(format)
    );
  }

  function audioFileScore(file) {
    const ext = getExtension(file.name);
    const format = clean(file.format).toLowerCase();

    if (ext === "mp3" || format.includes("mp3")) return 1;
    if (ext === "m4a" || format.includes("aac")) return 2;
    if (ext === "ogg" || ext === "oga") return 3;
    if (ext === "flac" || format.includes("flac")) return 4;
    if (ext === "wav" || format.includes("wave")) return 5;

    return 99;
  }

  function archiveFileUrl(identifier, filename) {
    const safeName = clean(filename)
      .split("/")
      .map(part => encodeURIComponent(part))
      .join("/");

    return "https://archive.org/download/" +
      encodeURIComponent(identifier) + "/" + safeName;
  }

  async function resolveArchiveTrack(track) {
    if (!track || track.source !== "archive") {
      throw new Error("Это не трек Internet Archive");
    }

    const identifier = clean(track.sourceId);
    if (!identifier) {
      throw new Error("Не найден ID записи Archive");
    }

    const metadata = await fetchJSON(
      ARCHIVE_METADATA + "/" + encodeURIComponent(identifier)
    );

    const files = Array.isArray(metadata.files)
      ? metadata.files
      : [];

    const candidates = files
      .filter(isUsableAudioFile)
      .sort((a, b) => audioFileScore(a) - audioFileScore(b));

    if (!candidates.length) {
      throw new Error("В этой записи не найден доступный аудиофайл");
    }

    const selected = candidates[0];

    return {
      ...track,
      streamUrl: archiveFileUrl(identifier, selected.name),
      resolvedFile: selected.name,
      duration: safeNumber(selected.length)
    };
  }

  async function resolveTrack(track) {
    if (!track) throw new Error("Трек не передан");

    if (track.source === "jamendo") {
      if (!track.streamUrl) {
        throw new Error("У Jamendo нет доступного потока");
      }
      return track;
    }

    if (track.source === "archive") {
      return resolveArchiveTrack(track);
    }

    throw new Error("Неизвестный музыкальный источник");
  }

  async function search(query, options = {}) {
    const q = clean(query);
    if (!q) {
      return {
        query: q,
        results: [],
        errors: []
      };
    }

    const limit = safeNumber(
      options.limit,
      MAX_RESULTS_PER_SOURCE
    );

    const jobs = await Promise.allSettled([
      searchJamendo(q, limit),
      searchArchive(q, limit)
    ]);

    const results = [];
    const errors = [];

    if (jobs[0].status === "fulfilled") {
      results.push(...jobs[0].value);
    } else {
      errors.push({
        source: "jamendo",
        message: jobs[0].reason?.message || "Ошибка Jamendo"
      });
    }

    if (jobs[1].status === "fulfilled") {
      results.push(...jobs[1].value);
    } else {
      errors.push({
        source: "archive",
        message: jobs[1].reason?.message || "Ошибка Internet Archive"
      });
    }

    return {
      query: q,
      results,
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

  console.info("MIXORA music sources loaded");
})();
