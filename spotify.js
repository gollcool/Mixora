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
  const $ = id => document.getElementById(id);
  let accessToken = sessionStorage.getItem("mixora_spotify_access_token") || "";
  let expiresAt = Number(sessionStorage.getItem("mixora_spotify_expires_at") || 0);
  let spotifyResults = [];

  const esc = s => String(s ?? "").replace(/[&<>"']/g, c =>
    ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
  const validToken = () => !!accessToken && Date.now() < expiresAt - 30000;

  function status(message, error = false) {
    const el = $("mixoraSpotifyStatus");
    if (el) {
      el.textContent = message;
      el.style.color = error ? "#ff9b9b" : "#baffac";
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
      accessToken = data.access_token;
      expiresAt = Date.now() + Number(data.expires_in || 3600) * 1000;
      sessionStorage.setItem("mixora_spotify_access_token", accessToken);
      sessionStorage.setItem("mixora_spotify_expires_at", String(expiresAt));
      status("Spotify подключён. Можно искать и импортировать библиотеку.");
    } catch (e) {
      status("Ошибка получения токена: " + e.message, true);
    }
  }

  function disconnect() {
    accessToken = "";
    expiresAt = 0;
    sessionStorage.removeItem("mixora_spotify_access_token");
    sessionStorage.removeItem("mixora_spotify_expires_at");
    status("Spotify отключён от MIXORA.");
  }

  async function api(path) {
    if (!validToken()) throw new Error("Сессия Spotify закончилась. Подключи аккаунт заново.");
    const response = await fetch("https://api.spotify.com/v1" + path, {
      headers: { Authorization: "Bearer " + accessToken }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const reason = data.error?.message || data.error || response.status;
      throw new Error("Spotify API: " + reason);
    }
    return data;
  }

  function trackData(item) {
    const t = item?.track || item;
    if (!t?.id) return null;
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
      <small>${esc(t.artist)} · Spotify</small><span class="badge lock">🔒 Только онлайн</span></div></div>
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
        q, type: "track", limit: "15"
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
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  async function putTrack(record) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(TRACKS, "readwrite");
      tx.objectStore(TRACKS).put(record);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  }
  async function getTracks() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const request = db.transaction(TRACKS).objectStore(TRACKS).getAll();
      request.onsuccess = () => { db.close(); resolve(request.result || []); };
      request.onerror = () => { db.close(); reject(request.error); };
    });
  }
  async function saveMetadata(t) {
    const all = await getTracks();
    if (all.some(x => x.provider === "Spotify" && x.providerId === t.providerId)) return false;
    await putTrack({ ...t, id: crypto.randomUUID() });
    return true;
  }
  window.mixoraSpotifySave = async i => {
    const t = spotifyResults[i];
    if (!t) return;
    try {
      const added = await saveMetadata(t);
      status(added ? "Добавлено в библиотеку MIXORA (только ссылка и данные)." :
        "Эта композиция уже есть в библиотеке.");
      if (typeof window.renderAll === "function") window.renderAll();
      else document.dispatchEvent(new Event("mixora:refresh"));
    } catch (e) { status("Не удалось добавить: " + e.message, true); }
  };

  async function importSavedTracks() {
    try {
      status("Загружаем сохранённые треки Spotify…");
      let url = "/me/tracks?limit=50";
      let count = 0;
      while (url && count < 500) {
        const data = await api(url);
        for (const item of data.items || []) {
          const t = trackData(item);
          if (t && await saveMetadata(t)) count++;
        }
        url = data.next ? data.next.replace("https://api.spotify.com/v1", "") : "";
      }
      status("Импортировано новых записей: " + count + ". Аудиофайлы не копировались.");
      location.reload();
    } catch (e) { status(e.message, true); }
  }

  async function importPlaylists() {
    try {
      status("Получаем плейлисты Spotify…");
      const data = await api("/me/playlists?limit=50");
      const db = await openDB();
      const existing = await new Promise((resolve, reject) => {
        const r = db.transaction(PLAYLISTS).objectStore(PLAYLISTS).getAll();
        r.onsuccess = () => resolve(r.result || []);
        r.onerror = () => reject(r.error);
      });
      let added = 0;
      for (const pl of data.items || []) {
        if (existing.some(p => p.spotifyPlaylistId === pl.id)) continue;
        const record = {
          id: crypto.randomUUID(),
          name: pl.name || "Spotify playlist",
          ids: [],
          spotifyPlaylistId: pl.id,
          source: "Spotify",
          externalUrl: pl.external_urls?.spotify || ""
        };
        const tx = db.transaction(PLAYLISTS, "readwrite");
        tx.objectStore(PLAYLISTS).put(record);
        await new Promise((resolve, reject) => {
          tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
        });
        added++;
      }
      db.close();
      status("Импортировано плейлистов: " + added + ". Содержимое плейлистов можно открыть в Spotify.");
      location.reload();
    } catch (e) { status(e.message, true); }
  }

  window.addEventListener("DOMContentLoaded", async () => {
    ensureUI();
    await handleCallback();
    if (validToken()) status("Spotify подключён. Можно искать и импортировать библиотеку.");
  });
})();
