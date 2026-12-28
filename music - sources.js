/* =====================================================
   MIXORA — UNIFIED MUSIC SEARCH
   Jamendo + Internet Archive + separate Spotify search
   Preserves existing IndexedDB, library and playlists.
   ===================================================== */

(() => {
  "use strict";

  const JAMENDO_CLIENT_ID = "0dad70b4";
  const JAMENDO_API = "https://api.jamendo.com/v3.0/tracks/";
  const ARCHIVE_API = "https://archive.org/advancedsearch.php";
  const LIMIT = 20;

  let externalResults = [];

  /* ---------- BASIC HELPERS ---------- */

  function unique(items) {
    const seen = new Set();

    return items.filter(item => {
      if (!item || !item.id || seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
  }

  function safeText(value) {
    return String(value ?? "");
  }

  async function fetchJSON(url, timeout = 16000) {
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

  /* ---------- JAMENDO JSONP FALLBACK ---------- */

  function jsonp(url, timeout = 15000) {
    return new Promise((resolve, reject) => {
      const callback =
        "__mixoraJamendo_" +
        Date.now() +
        "_" +
        Math.random().toString(36).slice(2);

      const script = document.createElement("script");
      const requestURL = new URL(url);

      let timer;

      function cleanup() {
        clearTimeout(timer);
        script.remove();
        delete window[callback];
      }

      window[callback] = data => {
        cleanup();
        resolve(data);
      };

      requestURL.searchParams.set("callback", callback);

      script.src = requestURL.toString();

      script.onerror = () => {
        cleanup();
        reject(new Error("Jamendo не ответил."));
      };

      timer = setTimeout(() => {
        cleanup();
        reject(new Error("Превышено время ожидания Jamendo."));
      }, timeout);

      document.head.appendChild(script);
    });
  }

  async function jamendoRequest(params) {
    const url = new URL(JAMENDO_API);

    url.searchParams.set("client_id", JAMENDO_CLIENT_ID);
    url.searchParams.set("format", "json");
    url.searchParams.set("limit", String(LIMIT));
    url.searchParams.set("type", "single albumtrack");
    url.searchParams.set("audioformat", "mp32");
    url.searchParams.set("imagesize", "300");

    Object.entries(params).forEach(([key, value]) => {
      url.searchParams.set(key, value);
    });

    try {
      return await fetchJSON(url.toString());
    } catch (error) {
      return await jsonp(url.toString());
    }
  }

  /* ---------- JAMENDO TRACK CONVERSION ---------- */

  function normalizeJamendo(track) {
    const id = String(track.id || "");

    const downloadAllowed =
      track.audiodownload_allowed === true ||
      track.audiodownload_allowed === 1 ||
      track.audiodownload_allowed === "1" ||
      track.audiodownload_allowed === "true";

    return {
      id: "jamendo_" + id,
      source: "jamendo",
      sourceId: id,

      name: track.name || "Без названия",
      artist: track.artist_name || "Неизвестный исполнитель",
      album: track.album_name || "",

      artwork:
        track.image ||
        track.album_image ||
        "",

      streamUrl: track.audio || "",

      sourceUrl:
        track.shareurl ||
        track.shorturl ||
        "https://www.jamendo.com/track/" + id,

      onlineOnly: true,

      downloadAllowed: downloadAllowed,

      downloadUrl:
        downloadAllowed
          ? (track.audiodownload || "")
          : "",

      licenseUrl: track.license_ccurl || "",
      duration: Number(track.duration) || 0,

      favorite: false,
      added: Date.now()
    };
  }

  /* ---------- JAMENDO SEARCH ---------- */

  async function searchJamendo(query) {
    const q = safeText(query).trim();

    if (!q) return [];

    const requests = await Promise.allSettled([
      jamendoRequest({ namesearch: q }),
      jamendoRequest({ fuzzytags: q })
    ]);

    const result = [];

    for (const request of requests) {
      if (request.status !== "fulfilled") continue;

      const data = request.value;

      if (Array.isArray(data?.results)) {
        result.push(
          ...data.results.map(normalizeJamendo)
        );
      }
    }

    if (
      requests.every(request => request.status === "rejected")
    ) {
      throw new Error("Не удалось подключиться к Jamendo.");
    }

    return unique(result);
  }

  /* ---------- INTERNET ARCHIVE SEARCH ---------- */

  async function searchArchive(query) {
    const q = safeText(query)
      .replace(/[\\"]/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    if (!q) return [];

    const phrase = '"' + q + '"';

    const expression =
      "mediatype:audio AND (" +
      "title:" + phrase +
      " OR creator:" + phrase +
      " OR subject:" + phrase +
      " OR description:" + phrase +
      ")";

    const url = new URL(ARCHIVE_API);

    url.searchParams.set("q", expression);

    [
      "identifier",
      "title",
      "creator",
      "year",
      "description"
    ].forEach(field => {
      url.searchParams.append("fl[]", field);
    });

    url.searchParams.set("rows", String(LIMIT));
    url.searchParams.set("page", "1");
    url.searchParams.set("output", "json");

    const data = await fetchJSON(url.toString());

    const documents =
      data?.response?.docs || [];

    return documents.map(item => {
      const identifier = String(item.identifier || "");

      return {
        id: "archive_" + identifier,
        source: "archive",
        sourceId: identifier,

        name: item.title || "Без названия",

        artist:
          Array.isArray(item.creator)
            ? item.creator.join(", ")
            : item.creator || "Неизвестный исполнитель",

        album: "",
        artwork: "",

        streamUrl: "",

        sourceUrl:
          "https://archive.org/details/" + identifier,

        onlineOnly: true,
        downloadAllowed: false,
        downloadUrl: "",

        favorite: false,
        added: Date.now()
      };
    });
  }

  /* ---------- ARCHIVE AUDIO RESOLUTION ---------- */

  async function resolveArchiveTrack(track) {
    if (track.streamUrl) return track;

    const identifier = safeText(track.sourceId);

    if (!identifier) {
      throw new Error("Не найден ID записи.");
    }

    const data = await fetchJSON(
      "https://archive.org/metadata/" +
      encodeURIComponent(identifier)
    );

    const allowedExtensions = [
      "mp3",
      "ogg",
      "oga",
      "m4a",
      "flac",
      "wav"
    ];

    const files = (data.files || []).filter(file => {
      const name = safeText(file.name);
      const extension = name.split(".").pop().toLowerCase();

      return (
        allowedExtensions.includes(extension) &&
        !file.private &&
        !name.includes("__ia_thumb")
      );
    });

    const priority = [
      "mp3",
      "ogg",
      "m4a",
      "flac",
      "wav",
      "oga"
    ];

    files.sort((a, b) => {
      const extA = safeText(a.name).split(".").pop().toLowerCase();
      const extB = safeText(b.name).split(".").pop().toLowerCase();

      return priority.indexOf(extA) - priority.indexOf(extB);
    });

    if (!files.length) {
      throw new Error(
        "В этой записи не найден подходящий аудиофайл."
      );
    }

    const selected = files[0];

    const encodedName = safeText(selected.name)
      .split("/")
      .map(encodeURIComponent)
      .join("/");

    track.streamUrl =
      "https://archive.org/download/" +
      encodeURIComponent(identifier) +
      "/" +
      encodedName;

    track.duration = Number(selected.length) || 0;

    return track;
  }

  /* ---------- RESOLVE ANY TRACK ---------- */

  async function resolveTrack(track) {
    if (track.source === "archive") {
      return resolveArchiveTrack(track);
    }

    if (track.source === "jamendo") {
      if (!track.streamUrl) {
        throw new Error("Нет доступного аудиопотока.");
      }

      return track;
    }

    throw new Error("Неизвестный музыкальный источник.");
  }

  /* ---------- UNIFIED SEARCH ---------- */

  async function search(query) {
    const q = safeText(query).trim();

    if (!q) {
      return {
        query: "",
        results: [],
        errors: []
      };
    }

    const requests = await Promise.allSettled([
      searchJamendo(q),
      searchArchive(q)
    ]);

    const results = [];
    const errors = [];

    if (requests[0].status === "fulfilled") {
      results.push(...requests[0].value);
    } else {
      errors.push({
        source: "Jamendo",
        message: requests[0].reason?.message || "Ошибка поиска"
      });
    }

    if (requests[1].status === "fulfilled") {
      results.push(...requests[1].value);
    } else {
      errors.push({
        source: "Internet Archive",
        message: requests[1].reason?.message || "Ошибка поиска"
      });
    }

    return {
      query: q,
      results: unique(results),
      errors
    };
  }

  /* =====================================================
     MIXORA INTERFACE INTEGRATION
     ===================================================== */

  function setStatus(message) {
    const element = document.getElementById("status");

    if (element) {
      element.textContent = message || "";
    }
  }

  function createButton(text, title, callback) {
    const button = document.createElement("button");

    button.className = "icon-btn";
    button.textContent = text;
    button.title = title;
    button.addEventListener("click", callback);

    return button;
  }

  function createTrackElement(track, index) {
    const row = document.createElement("div");
    row.className = "track";

    let cover;

    if (track.artwork) {
      cover = document.createElement("img");
      cover.src = track.artwork;
      cover.alt = "";
      cover.loading = "lazy";
      cover.onerror = () => {
        cover.style.display = "none";
      };
    } else {
      cover = document.createElement("div");
      cover.textContent = "♫";
    }

    cover.className = "cover";

    const info = document.createElement("div");
    info.className = "track-info";

    const name = document.createElement("strong");
    name.textContent = track.name;

    const artist = document.createElement("small");
    artist.textContent = track.artist;

    const badge = document.createElement("span");
    badge.className = "badge";

    if (track.source === "jamendo") {
      badge.textContent = track.downloadAllowed
        ? "Jamendo · загрузка разрешена"
        : "Jamendo · онлайн";
    } else {
      badge.textContent = "Internet Archive · онлайн";
    }

    info.append(name, artist, badge);

    const actions = document.createElement("div");
    actions.className = "track-actions";

    actions.appendChild(
      createButton(
        "＋",
        "Добавить в библиотеку",
        () => addExternalTrack(index)
      )
    );

    actions.appendChild(
      createButton(
        "▶",
        "Слушать",
        () => playExternalTrack(index)
      )
    );

    if (track.downloadAllowed && track.downloadUrl) {
      actions.appendChild(
        createButton(
          "⬇",
          "Загрузить разрешённый файл",
          () => {
            window.open(
              track.downloadUrl,
              "_blank",
              "noopener"
            );
          }
        )
      );
    }

    actions.appendChild(
      createButton(
        "↗",
        "Открыть источник",
        () => {
          window.open(
            track.sourceUrl,
            "_blank",
            "noopener"
          );
        }
      )
    );

    row.append(cover, info, actions);

    return row;
  }

  function showExternalResults(results) {
    const box = document.getElementById("searchResults");

    box.innerHTML = "";

    if (!results.length) {
      box.innerHTML =
        '<div class="empty">Ничего не найдено.</div>';
      return;
    }

    results.forEach((track, index) => {
      box.appendChild(
        createTrackElement(track, index)
      );
    });
  }

  /* ---------- OVERRIDE MAIN SEARCH ---------- */

  window.searchMusic = async function () {
    const input = document.getElementById("searchInput");
    const box = document.getElementById("searchResults");

    const query = input?.value.trim();

    if (!query) {
      setStatus("Введи название песни или жанр.");
      return;
    }

    box.innerHTML =
      '<div class="empty">Ищем в Jamendo и Internet Archive...</div>';

    setStatus("");

    try {
      const response = await search(query);

      externalResults = response.results;

      showExternalResults(externalResults);

      if (response.errors.length) {
        setStatus(
          "Некоторые источники не ответили: " +
          response.errors
            .map(item => item.source + ": " + item.message)
            .join(" | ")
        );
      } else {
        setStatus(
          "Найдено композиций: " + externalResults.length
        );
      }

    } catch (error) {
      box.innerHTML =
        '<div class="empty"></div>';

      setStatus("Ошибка поиска: " + error.message);
    }
  };

  /* ---------- ADD EXTERNAL TRACK TO LIBRARY ---------- */

  async function addExternalTrack(index) {
    const track = externalResults[index];

    if (!track) return;

    try {
      if (tracks.some(item => item.id === track.id)) {
        setStatus("Этот трек уже есть в библиотеке.");
        return;
      }

      let item = { ...track };

      // Для Archive определяем аудиофайл до сохранения.
      if (item.source === "archive") {
        item = await resolveArchiveTrack(item);
      }

      item.favorite = false;
      item.added = Date.now();

      await saveRecord("tracks", item);
      await load();

      setStatus(
        "Добавлено в библиотеку: " + item.name
      );

    } catch (error) {
      setStatus(
        "Не удалось добавить трек: " + error.message
      );
    }
  }

  /* ---------- PLAY EXTERNAL TRACK ---------- */

  async function playExternalTrack(index) {
    let track = externalResults[index];

    if (!track) return;

    try {
      setStatus("Подготавливаем воспроизведение...");

      track = await resolveTrack({ ...track });

      // Ставим внешний трек в отдельную очередь.
      queue = [track];
      currentIndex = 0;

      await playTrack(track);

      const sourceLabel =
        track.source === "jamendo"
          ? "Jamendo"
          : "Internet Archive";

      const playerSource =
        document.getElementById("playerSource");

      if (playerSource) {
        playerSource.textContent =
          sourceLabel + " — онлайн";
      }

      setStatus("Сейчас играет: " + track.name);

    } catch (error) {
      setStatus(
        "Не удалось воспроизвести: " + error.message
      );
    }
  }

  /* ---------- SEPARATE SPOTIFY SEARCH ---------- */

  window.searchSpotifyMixora = async function () {
    const query =
      document.getElementById("searchInput").value.trim();

    const box = document.getElementById("searchResults");

    if (!query) {
      setStatus("Введи название композиции.");
      return;
    }

    if (!window.MIXORA_SPOTIFY) {
      setStatus("Spotify-модуль не загружен.");
      return;
    }

    box.innerHTML =
      '<div class="empty">Ищем в Spotify...</div>';

    setStatus("");

    try {
      const results =
        await window.MIXORA_SPOTIFY.search(query);

      box.innerHTML = "";

      if (!results.length) {
        box.innerHTML =
          '<div class="empty">Spotify ничего не нашёл.</div>';
        return;
      }

      results.forEach(track => {
        const row = document.createElement("div");
        row.className = "track";

        let cover;

        if (track.artwork) {
          cover = document.createElement("img");
          cover.src = track.artwork;
          cover.alt = "";
          cover.className = "cover";
        } else {
          cover = document.createElement("div");
          cover.className = "cover";
          cover.textContent = "♫";
        }

        const info = document.createElement("div");
        info.className = "track-info";

        const name = document.createElement("strong");
        name.textContent = track.name;

        const artist = document.createElement("small");
        artist.textContent = track.artist;

        const badge = document.createElement("span");
        badge.className = "badge";
        badge.textContent = "Spotify · онлайн";

        info.append(name, artist, badge);

        const actions = document.createElement("div");
        actions.className = "track-actions";

        actions.appendChild(
          createButton("＋", "Добавить в библиотеку", async () => {
            try {
              if (tracks.some(item => item.id === track.id)) {
                setStatus("Этот трек уже есть в библиотеке.");
                return;
              }

              await saveRecord("tracks", {
                ...track,
                added: Date.now(),
                favorite: false
              });

              await load();

              setStatus("Добавлено: " + track.name);

            } catch (error) {
              setStatus(error.message);
            }
          })
        );

        actions.appendChild(
          createButton("▶", "Открыть Spotify-плеер", async () => {
            try {
              await window.MIXORA_SPOTIFY.playSpotify(
                track.spotifyUri
              );
            } catch (error) {
              setStatus(error.message);
            }
          })
        );

        row.append(cover, info, actions);
        box.appendChild(row);
      });

      setStatus(
        "Spotify: найдено " + results.length + " композиций."
      );

    } catch (error) {
      box.innerHTML =
        '<div class="empty"></div>';

      setStatus("Spotify: " + error.message);
    }
  };

  /* ---------- UPDATE SEARCH BUTTONS ---------- */

  function setupSearchButtons() {
    const row = document.querySelector("#search .row");

    if (!row) return;

    const buttons = row.querySelectorAll("button");

    if (buttons[0]) {
      buttons[0].textContent = "Искать везде";
    }

    if (!row.querySelector("[data-mixora-spotify]")) {
      const spotifyButton =
        document.createElement("button");

      spotifyButton.className = "btn secondary";
      spotifyButton.textContent = "Искать в Spotify";
      spotifyButton.dataset.mixoraSpotify = "true";

      spotifyButton.addEventListener(
        "click",
        window.searchSpotifyMixora
      );

      const localButton = buttons[1];

      if (localButton) {
        row.insertBefore(spotifyButton, localButton);
      } else {
        row.appendChild(spotifyButton);
      }
    }

    const input =
      document.getElementById("searchInput");

    if (input && !input.dataset.mixoraEnter) {
      input.dataset.mixoraEnter = "true";

      input.addEventListener("keydown", event => {
        if (event.key === "Enter") {
          window.searchMusic();
        }
      });

      input.placeholder =
        "Название песни, исполнитель, rock, jazz...";
    }
  }

  /* ---------- PUBLIC API ---------- */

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

  // Основной HTML уже создан к моменту загрузки этого файла.
  setupSearchButtons();

  console.log("MIXORA: внешние музыкальные источники подключены.");

})();
