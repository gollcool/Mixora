
/* MIXORA — Multi-source music search v2
   Jamendo + Internet Archive
*/
(() => {
  "use strict";

  const JAMENDO_CLIENT_ID = "0dad70b4";
  const JAMENDO_API = "https://api.jamendo.com/v3.0/tracks/";
  const ARCHIVE_SEARCH = "https://archive.org/advancedsearch.php";
  const ARCHIVE_METADATA = "https://archive.org/metadata/";

  const MAX_RESULTS = 30;
  let jsonpCounter = 0;

  function clean(value) {
    return String(value ?? "").trim();
  }

  function getArtist(value) {
    if (Array.isArray(value)) return value.map(clean).join(", ");
    return clean(value);
  }

  async function fetchJSON(url, timeout = 15000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);

    try {
      const response = await fetch(url, {
        method: "GET",
        mode: "cors",
        headers: { Accept: "application/json" },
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

  /* JSONP fallback for Jamendo in browsers with CORS issues. */
  function fetchJSONP(url, timeout = 15000) {
    return new Promise((resolve, reject) => {
      const callbackName =
        "__mixoraJamendo_" + Date.now() + "_" + (++jsonpCounter);

      const script = document.createElement("script");
      let finished = false;

      const timer = setTimeout(() => {
        finish(new Error("Jamendo: время ожидания истекло"));
      }, timeout);

      function cleanup() {
        clearTimeout(timer);
        script.remove();
        try {
          delete window[callbackName];
        } catch (_) {
          window[callbackName] = undefined;
        }
      }

      function finish(error, data) {
        if (finished) return;
        finished = true;
        cleanup();

        if (error) reject(error);
        else resolve(data);
      }

      window[callbackName] = data => finish(null, data);

      script.onerror = () => {
        finish(new Error("Не удалось подключиться к Jamendo"));
      };

      const separator = url.includes("?") ? "&" : "?";

      script.src =
        url + separator +
        "callback=" + encodeURIComponent(callbackName);

      document.head.appendChild(script);
    });
  }

  async function jamendoRequest(params) {
    const url = JAMENDO_API + "?" + params.toString();

    try {
      return await fetchJSON(url);
    } catch (fetchError) {
      try {
        return await fetchJSONP(url);
      } catch (jsonpError) {
        throw new Error(
          "Jamendo недоступен: " +
          (jsonpError.message || fetchError.message)
        );
      }
    }
  }

  function checkJamendoResponse(data) {
    if (!data) throw new Error("Jamendo вернул пустой ответ");

    const headers = data.headers;

    if (headers && headers.status !== "success") {
      throw new Error(
        "Jamendo API: " +
        (headers.error_message || headers.code || "ошибка запроса")
      );
    }

    if (!Array.isArray(data.results)) {
      throw new Error("Jamendo вернул неизвестный формат данных");
    }

    return data.results;
  }

  function normalizeJamendo(track) {
    const id = clean(track.id);
    if (!id) return null;

    const downloadAllowed =
      track.audiodownload_allowed === true ||
      track.audiodownload_allowed === 1 ||
      track.audiodownload_allowed === "true";

    return {
      id: "jamendo_" + id,
      source: "jamendo",
      sourceId: id,

      name: clean(track.name) || "Без названия",
      artist: clean(track.artist_name) || "Неизвестный исполнитель",
      album: clean(track.album_name),
      artwork: clean(track.image || track.album_image),

      streamUrl: clean(track.audio) || null,
      spotifyUri: null,
      sourceUrl: clean(track.shareurl),

      onlineOnly: true,
      downloadAllowed: downloadAllowed,
      downloadUrl: downloadAllowed
        ? (clean(track.audiodownload) || null)
        : null,

      licenseUrl: clean(track.license_ccurl),
      duration: Number(track.duration) || 0,
      added: Date.now()
    };
  }

  async function searchJamendo(query, limit = MAX_RESULTS) {
    const q = clean(query);
    if (!q) return [];

    const params = new URLSearchParams({
      client_id: JAMENDO_CLIENT_ID,
      format: "json",
      limit: String(Math.min(Math.max(Number(limit) || 20, 1), 50)),
      search: q,
      type: "single albumtrack",
      audioformat: "mp32",
      imagesize: "300"
    });

    let data = await jamendoRequest(params);
    let results = checkJamendoResponse(data);

    /* If broad search found nothing, try title matching. */
    if (!results.length) {
      const fallback = new URLSearchParams({
        client_id: JAMENDO_CLIENT_ID,
        format: "json",
        limit: String(Math.min(Math.max(Number(limit) || 20, 1), 50)),
        namesearch: q,
        type: "single albumtrack",
        audioformat: "mp32",
        imagesize: "300"
      });

      data = await jamendoRequest(fallback);
      results = checkJamendoResponse(data);
    }

    return results.map(normalizeJamendo).filter(Boolean);
  }

  /* INTERNET ARCHIVE */

  function cleanLucenePhrase(value) {
    return clean(value)
      .replace(/[+\-&|!(){}\[\]^"~*?:\\/]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  async function searchArchive(query, limit = MAX_RESULTS) {
    const q = cleanLucenePhrase(query);
    if (!q) return [];

    const params = new URLSearchParams();

    params.set(
      "q",
      'mediatype:audio AND (title:"' + q +
      '" OR creator:"' + q +
      '" OR subject:"' + q + '")'
    );

    params.append("fl[]", "identifier");
    params.append("fl[]", "title");
    params.append("fl[]", "creator");
    params.append("fl[]", "year");

    params.set("rows", String(Math.min(Math.max(Number(limit) || 20, 1), 50)));
    params.set("page", "1");
    params.set("output", "json");
    params.set("sort[]", "downloads desc");

    const data = await fetchJSON(
      ARCHIVE_SEARCH + "?" + params.toString()
    );

    const docs = data.response?.docs || [];

    return docs.map(item => {
      const id = clean(item.identifier);
      if (!id) return null;

      return {
        id: "archive_" + id,
        source: "archive",
        sourceId: id,

        name: clean(item.title) || "Без названия",
        artist: getArtist(item.creator) || "Неизвестный исполнитель",
        album: "",

        artwork:
          "https://archive.org/services/img/" +
          encodeURIComponent(id),

        streamUrl: null,
        spotifyUri: null,

        sourceUrl:
          "https://archive.org/details/" +
          encodeURIComponent(id),

        onlineOnly: true,
        downloadAllowed: false,
        downloadUrl: null,

        year: clean(item.year),
        duration: 0,
        added: Date.now()
      };
    }).filter(Boolean);
  }

  /* RESOLVE AN ARCHIVE RECORD TO AN AUDIO FILE */

  function extension(name) {
    const match = clean(name).toLowerCase().match(/\.([a-z0-9]+)$/);
    return match ? match[1] : "";
  }

  function usableAudioFile(file) {
    if (!file || !file.name) return false;

    if (file.private === true || file.private === "true") {
      return false;
    }

    const ext = extension(file.name);
    const format = clean(file.format).toLowerCase();

    const allowed = [
      "mp3", "ogg", "oga", "m4a", "flac", "wav"
    ];

    return allowed.includes(ext) ||
      format.includes("mp3") ||
      format.includes("ogg") ||
      format.includes("flac") ||
      format.includes("wave") ||
      format.includes("aac");
  }

  function fileScore(file) {
    const ext = extension(file.name);

    const order = {
      mp3: 1,
      m4a: 2,
      ogg: 3,
      oga: 3,
      flac: 4,
      wav: 5
    };

    return order[ext] || 99;
  }

  function archiveFileUrl(identifier, filename) {
    const safeFilename = clean(filename)
      .split("/")
      .map(part => encodeURIComponent(part))
      .join("/");

    return (
      "https://archive.org/download/" +
      encodeURIComponent(identifier) +
      "/" + safeFilename
    );
  }

  async function resolveArchiveTrack(track) {
    if (!track || track.source !== "archive") {
      throw new Error("Это не композиция Internet Archive");
    }

    const id = clean(track.sourceId);
    if (!id) throw new Error("Не найден идентификатор записи");

    const metadata = await fetchJSON(
      ARCHIVE_METADATA + encodeURIComponent(id)
    );

    const files = Array.isArray(metadata.files)
      ? metadata.files
      : [];

    const candidates = files
      .filter(usableAudioFile)
      .sort((a, b) => fileScore(a) - fileScore(b));

    if (!candidates.length) {
      throw new Error(
        "В записи не найден подходящий аудиофайл"
      );
    }

    const file = candidates[0];

    return {
      ...track,
      streamUrl: archiveFileUrl(id, file.name),
      resolvedFile: file.name
    };
  }

  async function resolveTrack(track) {
    if (!track) throw new Error("Композиция не передана");

    if (track.source === "jamendo") {
      if (!track.streamUrl) {
        throw new Error("У Jamendo нет ссылки на аудиопоток");
      }

      return track;
    }

    if (track.source === "archive") {
      return resolveArchiveTrack(track);
    }

    throw new Error("Неизвестный источник композиции");
  }

  /* SEARCH BOTH SOURCES */

  async function search(query, options = {}) {
    const q = clean(query);
    if (!q) {
      return { query: q, results: [], errors: [] };
    }

    const limit = Number(options.limit) || 20;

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

  console.info("MIXORA music sources v2 loaded");
})();
