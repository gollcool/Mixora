/* MIXORA Spotify integration — OAuth Authorization Code with PKCE.
   No Client Secret is used. Spotify content remains hosted by Spotify. */
(() => {
  "use strict";
  const CLIENT_ID = "adcd3b367a704ec7bddf081ee20cf9ce";
  const REDIRECT_URI = "https://gollcool.github.io/Mixora/";
  const SCOPES = [
    "user-read-private",
    "user-library-read",
    "playlist-read-private",
    "playlist-read-collaborative"
  ];
  const DB_NAME = "mixora-db";
  const TRACKS = "tracks";
  const PLAYLISTS = "playlists";
  const API = "https://api.spotify.com/v1";
  const TOKEN_KEY = "mixora_spotify_access_token";
  const EXPIRES_KEY = "mixora_spotify_expires_at";
  const REFRESH_KEY = "mixora_spotify_refresh_token";
  const $ = id => document.getElementById(id);
  let accessToken = sessionStorage.getItem("mixora_spotify_access_token") || "";
  let expiresAt = Number(sessionStorage.getItem("mixora_spotify_expires_at") || 0);
  let spotifyResults = [];
  let busy = false;

  const esc = s => String(s ?? "").replace(/[&<>"']/g, c =>
    ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
  const validToken = () => !!accessToken && Date.now() < expiresAt - 30000;

  function status(message, error = false) {
    const el = $("mixoraSpotifyStatus");
    if (el) {
      el.textContent = message;
      el.style.color = error ? "#ff9b9b" : "#baffac";
      el.style.whiteSpace = "pre-line";
    }
  }

  function ensureUI() {
    const settings = $("settings");
    const search = $("search");
    if (!settings || !search) return;

    if (!$("mixoraSpotifyPanel")) {
      const panel = document.createElement("div");
      panel.className = "settings";
      panel.id = "mixoraSpotifyPanel";
      panel.innerHTML = `
        <b>Spotify — подключение аккаунта</b>
        <p class="hint">Официальный вход Spotify. MIXORA получает доступ к разрешённым данным библиотеки и плейлистов. Музыка остаётся на стороне Spotify.</p>
        <div class="actions">
          <button id="mixoraSpotifyConnect">Подключить Spotify</button>
          <button class="secondary" id="mixoraSpotifyDisconnect">Отключить</button>
        </div>
        <div class="hint" id="mixoraSpotifyStatus">Аккаунт не подключён.</div>
        <div class="actions">
          <button class="secondary" id="mixoraSpotifyImportSaved">Импортировать «Любимые треки»</button>
          <button class="secondary" id="mixoraSpotifyImportPlaylists">Импортировать плейлисты</button>
        </div>
        <p class="hint">Импортируются названия, исполнители, обложки и ссылки — не аудиофайлы Spotify.</p>`;
      const existing = settings.querySelector(".settings");
      if (existing) existing.after(panel); else settings.append(panel);

      $("mixoraSpotifyConnect").addEventListener("click", connect);
      $("mixoraSpotifyDisconnect").addEventListener("click", disconnect);
      $("mixoraSpotifyImportSaved").addEventListener("click", importSavedTracks);
      $("mixoraSpotifyImportPlaylists").addEventListener("click", importPlaylists);
    }

    if (!$("mixoraSpotifySearch")) {
      const panel = document.createElement("div");
      panel.className = "settings";
      panel.id = "mixoraSpotifySearch";
      panel.innerHTML = `
        <b>Поиск Spotify</b>
        <p class="hint">Ищи композиции в каталоге Spotify и открывай их в официальном плеере.</p>
        <div class="searchline">
          <input id="mixoraSpotifyQuery" type="text" placeholder="Название или исполнитель">
          <button id="mixoraSpotifySearchBtn">Искать Spotify</button>
        </div>
        <div id="mixoraSpotifyResults"></div>`;
      const results = $("onlineResults");
      if (results) results.after(panel); else search.append(panel);
      $("mixoraSpotifySearchBtn").addEventListener("click", searchSpotify);
      $("mixoraSpotifyQuery").addEventListener("keydown", e => {
        if (e.key === "Enter") searchSpotify();
      });
    }
  }

  async function sha256(plain) {
    const data = new TextEncoder().encode(plain);
    const digest = await crypto.subtle.digest("SHA-256", data);
    return btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function randomString(length = 64) {
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
    const bytes = crypto.getRandomValues(new Uint8Array(length));
    return Array.from(bytes, b => chars[b % chars.length]).join("");
  }

  async function connect() {
    try {
      if (!window.isSecureContext) throw new Error("Для Spotify требуется HTTPS.");
      const verifier = randomString(64);
      const challenge = await sha256(verifier);
      const state = randomString(24);
      sessionStorage.setItem("mixora_spotify_verifier", verifier);
      sessionStorage.setItem("mixora_spotify_state", state);
      const url = new URL("https://accounts.spotify.com/authorize");
      url.search = new URLSearchParams({
        response_type: "code",
        client_id: CLIENT_ID,
        scope: SCOPES.join(" "),
        redirect_uri: REDIRECT_URI,
        code_challenge_method: "S256",
        code_challenge: challenge,
        state
      });
      location.href = url.toString();
    } catch (e) {
      status("Не удалось начать вход: " + e.message, true);
    }
  }

  async function handleCallback() {
    const params = new URLSearchParams(location.search);
    const code = params.get("code");
    const returnedState = params.get("state");
    const error = params.get("error");
    if (!code && !error) return;
    history.replaceState({}, document.title, REDIRECT_URI);
    if (error) {
      status("Spotify отклонил вход: " + error, true);
      return;
    }
    const expectedState = sessionStorage.getItem("mixora_spotify_state");
    const verifier = sessionStorage.getItem("mixora_spotify_verifier");
    sessionStorage.removeItem("mixora_spotify_state");
    sessionStorage.removeItem("mixora_spotify_verifier");
    if (!expectedState || returnedState !== expectedState || !verifier) {
      status("Проверка авторизации не прошла. Подключи Spotify ещё раз.", true);
      return;
    }
    try {
      const response = await fetch("https://accounts.spotify.com/api/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: CLIENT_ID,
          grant_type: "authorization_code",
          code,
          redirect_uri: REDIRECT_URI,
          code_verifier: verifier
        })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error_description || data.error || response.status);
      saveToken(data);
      status("Spotify подключён. Можно искать и импортировать библиотеку.");
    } catch (e) {
      status("Ошибка получения токена: " + e.message, true);
    }
  }

  function saveToken(data) {
    accessToken = data.access_token;
    expiresAt = Date.now() + Number(data.expires_in || 3600) * 1000;
    sessionStorage.setItem(TOKEN_KEY, accessToken);
    sessionStorage.setItem(EXPIRES_KEY, String(expiresAt));
    if (data.refresh_token) sessionStorage.setItem(REFRESH_KEY, data.refresh_token);
  }

  function disconnect() {
    accessToken = "";
    expiresAt = 0;
    [TOKEN_KEY, EXPIRES_KEY, REFRESH_KEY].forEach(k => sessionStorage.removeItem(k));
    status("Spotify отключён от MIXORA.");
  }

  // Обновляет токен по PKCE (без Client Secret), чтобы долгий импорт не прерывался.
  async function ensureToken() {
    if (validToken()) return;
    const refresh = sessionStorage.getItem(REFRESH_KEY);
    if (refresh) {
      const response = await fetch("https://accounts.spotify.com/api/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: CLIENT_ID, grant_type: "refresh_token", refresh_token: refresh
        })
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok && data.access_token) return saveToken(data);
    }
    throw apiError(401);
  }

  function apiError(code, detail = "", wait = 0) {
    const text = {
      400: "Spotify не принял запрос (400).",
      401: "Сессия Spotify закончилась (401). Нажми «Отключить», затем «Подключить Spotify».",
      403: "Доступ запрещён (403). Проверь: у владельца приложения Spotify есть Premium, твой email добавлен в User Management в Developer Dashboard, а плейлист тебе доступен.",
      404: "Не найдено (404). Плейлист удалён, скрыт или это подборка самого Spotify, недоступная приложениям.",
      429: "Слишком много запросов (429). Подожди " +
        (wait ? "примерно " + Math.ceil(wait / 60) + " мин." : "несколько минут") + " и повтори импорт."
    }[code] || (code >= 500 ? "Сбой на стороне Spotify (" + code + "). Повтори позже." : "Ошибка Spotify API (" + code + ").");
    const error = new Error(text + (detail ? " Ответ Spotify: " + detail : ""));
    error.status = code;
    return error;
  }

  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

  async function api(path) {
    const url = path.startsWith(API) ? path : API + path;
    for (let attempt = 0; ; attempt++) {
      await ensureToken();
      let response;
      try {
        response = await fetch(url, { headers: { Authorization: "Bearer " + accessToken } });
      } catch {
        throw new Error("Нет связи со Spotify. Проверь интернет и повтори.");
      }
      if (response.ok) return response.json();
      if (response.status === 429) {
        const wait = Number(response.headers.get("Retry-After")) || 0;
        const delay = wait || 5 * (attempt + 1);
        if (attempt < 3 && delay <= 60) {
          status("Spotify просит подождать " + delay + " сек.…");
          await pause(delay * 1000);
          continue;
        }
        throw apiError(429, "", wait);
      }
      const data = await response.json().catch(() => ({}));
      throw apiError(response.status, data.error?.message || "");
    }
  }

  function trackData(item) {
    // Плейлисты отдают песню в поле "item", «Любимые треки» — в поле "track".
    const t = item?.item || item?.track || item;
    if (!t?.id || t.is_local || item?.is_local || (t.type && t.type !== "track")) return null;
    return {
      id: "spotify:" + t.id,
      name: t.name || "Без названия",
      artist: (t.artists || []).map(a => a.name).join(", ") || "Spotify",
      album: t.album?.name || "",
      image: t.album?.images?.[0]?.url || "",
      source: "Spotify",
      provider: "Spotify",
      providerId: t.id,
      sourceUrl: t.external_urls?.spotify || ("https://open.spotify.com/track/" + t.id),
      onlineOnly: true,
      added: Date.now()
    };
  }

  function spotifyCard(t, i) {
    const img = t.image ? `<img src="${esc(t.image)}" alt="" loading="lazy">` : "♫";
    return `<div class="result-card"><div class="result-top">
      <div class="cover">${img}</div><div class="meta"><b>${esc(t.name)}</b>
      <small>${esc(t.artist)} · Spotify</small><span class="badge lock">Только Spotify</span></div></div>
      <div class="result-actions">
      <button onclick="window.mixoraSpotifyOpen(${i})">▶ Открыть в Spotify</button>
      <button class="secondary" onclick="window.mixoraSpotifySave(${i})">＋ В библиотеку</button>
      </div></div>`;
  }

  async function searchSpotify() {
    const q = $("mixoraSpotifyQuery")?.value.trim();
    if (!q) return status("Введи название или исполнителя.", true);
    const btn = $("mixoraSpotifySearchBtn");
    btn.disabled = true;
    status("Ищем в Spotify…");
    try {
      const data = await api("/search?" + new URLSearchParams({
        q, type: "track", limit: "10"
      }));
      spotifyResults = (data.tracks?.items || []).map(trackData).filter(Boolean);
      $("mixoraSpotifyResults").innerHTML = spotifyResults.map(spotifyCard).join("") ||
        '<div class="empty">Ничего не найдено.</div>';
      status("Найдено в Spotify: " + spotifyResults.length);
    } catch (e) {
      status(e.message, true);
    } finally {
      btn.disabled = false;
    }
  }

  window.mixoraSpotifyOpen = i => {
    const t = spotifyResults[i];
    if (t?.sourceUrl) window.open(t.sourceUrl, "_blank", "noopener");
  };

  function openDB() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      // Та же схема, что в index.html (на случай самого первого запуска).
      request.onupgradeneeded = () => {
        for (const name of [TRACKS, PLAYLISTS]) {
          if (!request.result.objectStoreNames.contains(name)) {
            request.result.createObjectStore(name, { keyPath: "id" });
          }
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function readAll(store) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const request = db.transaction(store).objectStore(store).getAll();
      request.onsuccess = () => { db.close(); resolve(request.result || []); };
      request.onerror = () => { db.close(); reject(request.error); };
    });
  }

  // Spotify ID уже сохранённой песни (в том числе из импорта CSV).
  function spotifyId(t) {
    if (t.provider !== "Spotify") return "";
    return t.providerId || /open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/([A-Za-z0-9]+)/.exec(t.sourceUrl || "")?.[1] || "";
  }

  /* Одна транзакция: добавляет только новые песни и (если нужно) обновляет плейлист.
     Ничего не удаляет и не перезаписывает заполненные поля. */
  async function saveImport(songs, playlist) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([TRACKS, PLAYLISTS], "readwrite");
      const trackStore = tx.objectStore(TRACKS);
      const playlistStore = tx.objectStore(PLAYLISTS);
      const result = { newTracks: 0, newPlaylist: false };
      const tracksRequest = trackStore.getAll();
      tracksRequest.onsuccess = () => {
        const known = new Map();
        for (const t of tracksRequest.result) {
          const sid = spotifyId(t);
          if (sid && !known.has(sid)) known.set(sid, t);
        }
        const ids = [];
        for (const song of songs) {
          let record = known.get(song.providerId);
          if (!record) {
            record = { ...song, id: crypto.randomUUID() };
            known.set(song.providerId, record);
            trackStore.put(record);
            result.newTracks++;
          } else {
            let changed = false;
            for (const key of ["album", "image", "sourceUrl", "providerId"]) {
              if (!record[key] && song[key]) { record[key] = song[key]; changed = true; }
            }
            if (changed) trackStore.put(record);
          }
          ids.push(record.id);
        }
        if (!playlist) return;
        const playlistsRequest = playlistStore.getAll();
        playlistsRequest.onsuccess = () => {
          const old = playlistsRequest.result.find(p => p.spotifyPlaylistId === playlist.spotifyPlaylistId);
          result.newPlaylist = !old;
          playlistStore.put({
            ...(old || { ...playlist, id: crypto.randomUUID() }),
            ids: [...new Set([...(old?.ids || []), ...ids])],
            spotifySnapshotId: playlist.spotifySnapshotId
          });
        };
      };
      tx.oncomplete = () => { db.close(); resolve(result); };
      tx.onabort = () => { db.close(); reject(tx.error || new Error("Не удалось записать в память устройства.")); };
    });
  }

  // Перечитывает базу средствами самого MIXORA, без перезагрузки страницы.
  async function refresh() {
    if (typeof window.load === "function") await window.load();
  }

  window.mixoraSpotifySave = async i => {
    const t = spotifyResults[i];
    if (!t) return;
    try {
      const { newTracks } = await saveImport([t]);
      await refresh();
      status(newTracks ? "Добавлено в библиотеку MIXORA (только ссылка и данные)." :
        "Эта композиция уже есть в библиотеке.");
    } catch (e) { status("Не удалось добавить: " + e.message, true); }
  };

  function setBusy(value) {
    busy = value;
    for (const id of ["mixoraSpotifyImportSaved", "mixoraSpotifyImportPlaylists", "mixoraSpotifyDisconnect"]) {
      if ($(id)) $(id).disabled = value;
    }
  }

  async function importSavedTracks() {
    if (busy) return;
    setBusy(true);
    let count = 0, seen = 0;
    try {
      status("Загружаем сохранённые треки Spotify…");
      let url = "/me/tracks?limit=50";
      while (url) {
        const data = await api(url);
        const songs = (data.items || []).map(trackData).filter(Boolean);
        count += (await saveImport(songs)).newTracks;
        seen += (data.items || []).length;
        status("Загружено " + seen + " из " + (data.total ?? "?") + "…");
        url = data.next;
      }
      await refresh();
      status("Готово. Новых песен: " + count + ". Аудиофайлы не копировались.");
    } catch (e) {
      await refresh();
      status(e.message + "\nДо ошибки добавлено новых песен: " + count + ".", true);
    } finally {
      setBusy(false);
    }
  }

  // Все страницы одного плейлиста. При ошибке возвращает то, что успели получить.
  async function loadPlaylist(id, label) {
    const songs = [];
    let skipped = 0, loaded = false;
    let url = "/playlists/" + encodeURIComponent(id) + "/items?limit=50";
    try {
      while (url) {
        const data = await api(url);
        loaded = true;
        for (const entry of data.items || []) {
          const song = trackData(entry);
          if (song) songs.push(song); else skipped++;
        }
        status(label + " — песен: " + songs.length + "…");
        url = data.next;
      }
      return { songs, skipped, loaded };
    } catch (error) {
      return { songs, skipped, loaded, error };
    }
  }

  async function importPlaylists() {
    if (busy) return;
    setBusy(true);
    const total = { created: 0, updated: 0, same: 0, tracks: 0, skipped: 0 };
    const problems = [];
    let stopped = "";
    try {
      status("Получаем плейлисты Spotify…");
      const list = [];
      let url = "/me/playlists?limit=50";
      while (url) {
        const data = await api(url);
        list.push(...(data.items || []).filter(p => p?.id));
        url = data.next;
      }
      for (let i = 0; i < list.length; i++) {
        const pl = list[i];
        const name = pl.name || "Spotify playlist";
        const label = (i + 1) + "/" + list.length + " «" + name + "»";
        const [playlists, tracks] = await Promise.all([readAll(PLAYLISTS), readAll(TRACKS)]);
        const old = playlists.find(p => p.spotifyPlaylistId === pl.id);
        const have = new Set(tracks.map(t => t.id));
        // Не изменившийся и уже загруженный плейлист не запрашиваем заново: бережём лимит.
        if (old?.ids?.length && pl.snapshot_id && old.spotifySnapshotId === pl.snapshot_id &&
            old.ids.every(id => have.has(id))) {
          total.same++;
          continue;
        }
        status(label + "…");
        const { songs, skipped, loaded, error } = await loadPlaylist(pl.id, label);
        total.skipped += skipped;
        if (loaded) {
          const saved = await saveImport(songs, {
            name, ids: [], spotifyPlaylistId: pl.id, source: "Spotify",
            externalUrl: pl.external_urls?.spotify || "",
            spotifySnapshotId: error ? "" : (pl.snapshot_id || "")
          });
          total.tracks += saved.newTracks;
          if (saved.newPlaylist) total.created++; else total.updated++;
          await refresh();
        }
        if (error) {
          // 403 и 404 касаются одного плейлиста, остальные ошибки — всего импорта.
          if (error.status !== 403 && error.status !== 404) throw error;
          problems.push("«" + name + "»: " + (error.status === 403 ? "нет доступа (403)" : "не найден (404)"));
        }
      }
    } catch (e) {
      stopped = e.message;
    }
    try { await refresh(); } finally { setBusy(false); }
    const lines = [
      stopped ? "Импорт остановлен: " + stopped + "\nУже загруженное сохранено, повтор безопасен." : "Импорт завершён.",
      "Новых плейлистов: " + total.created + ", обновлено: " + total.updated + ", без изменений: " + total.same + ".",
      "Новых песен: " + total.tracks + "."
    ];
    if (total.skipped) lines.push("Пропущено (подкасты, локальные или удалённые файлы): " + total.skipped + ".");
    if (problems.length) lines.push("Не загружены:\n" + problems.join("\n"));
    status(lines.join("\n"), !!stopped || problems.length > 0);
  }

  // Метка «Только Spotify» вместо «Только онлайн» для песен без аудио в MIXORA.
  function patchInterface() {
    const original = window.badgeFor;
    if (typeof original === "function") {
      window.badgeFor = t => t.provider === "Spotify" && !t.blob && !t.streamUrl
        ? '<span class="badge lock">Только Spotify</span>' : original(t);
    }
    // Старый блок в настройках говорит, что прямого подключения ещё нет.
    document.querySelectorAll("#settings > .settings:not([id])").forEach(el => {
      if (el.querySelector("b")?.textContent === "Spotify") el.hidden = true;
    });
  }

  window.addEventListener("DOMContentLoaded", async () => {
    patchInterface();
    ensureUI();
    await refresh().catch(() => {});
    await handleCallback();
    if (validToken()) status("Spotify подключён. Можно искать и импортировать библиотеку.");
  });
})();
