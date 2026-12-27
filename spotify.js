
/* =========================================================
   MIXORA — Spotify Integration
   OAuth Authorization Code + PKCE
   Spotify Web Playback SDK
   Existing IndexedDB preserved
   ========================================================= */

(() => {
  "use strict";

  const CLIENT_ID = "adcd3b367a704ec7bddf081ee20cf9ce";
  const REDIRECT_URI = "https://gollcool.github.io/Mixora/";

  const DB_NAME = "mixora-db";
  const DB_VERSION = 1;

  const API = "https://api.spotify.com/v1";
  const TOKEN_URL = "https://accounts.spotify.com/api/token";

  const KEYS = {
    access: "mixora_spotify_access",
    refresh: "mixora_spotify_refresh",
    expiry: "mixora_spotify_expiry",
    verifier: "mixora_spotify_verifier",
    state: "mixora_spotify_state"
  };

  const SCOPES = [
    "user-read-private",
    "user-library-read",
    "playlist-read-private",
    "playlist-read-collaborative",
    "streaming",
    "user-modify-playback-state"
  ].join(" ");

  let accessToken = sessionStorage.getItem(KEYS.access);
  let refreshToken = sessionStorage.getItem(KEYS.refresh);
  let expiresAt = Number(sessionStorage.getItem(KEYS.expiry) || 0);

  let player = null;
  let deviceId = null;
  let playerReady = false;
  let playerReadyPromise = null;

  /* -------------------------
     PKCE HELPERS
  ------------------------- */

  function randomString(length = 64) {
    const chars =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";

    const values = crypto.getRandomValues(new Uint8Array(length));

    return Array.from(values)
      .map(value => chars[value % chars.length])
      .join("");
  }

  function base64url(buffer) {
    return btoa(String.fromCharCode(...new Uint8Array(buffer)))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  }

  async function createChallenge(verifier) {
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(verifier)
    );

    return base64url(digest);
  }

  /* -------------------------
     AUTHORIZATION
  ------------------------- */

  async function authorize() {
    const verifier = randomString(64);
    const state = randomString(32);
    const challenge = await createChallenge(verifier);

    sessionStorage.setItem(KEYS.verifier, verifier);
    sessionStorage.setItem(KEYS.state, state);

    const params = new URLSearchParams({
      client_id: CLIENT_ID,
      response_type: "code",
      redirect_uri: REDIRECT_URI,
      code_challenge_method: "S256",
      code_challenge: challenge,
      scope: SCOPES,
      state
    });

    location.href =
      "https://accounts.spotify.com/authorize?" + params.toString();
  }

  function saveTokens(data) {
    accessToken = data.access_token;

    if (data.refresh_token) {
      refreshToken = data.refresh_token;
      sessionStorage.setItem(KEYS.refresh, refreshToken);
    }

    expiresAt = Date.now() + (data.expires_in * 1000);

    sessionStorage.setItem(KEYS.access, accessToken);
    sessionStorage.setItem(KEYS.expiry, String(expiresAt));
  }

  async function exchangeCode() {
    const params = new URLSearchParams(location.search);

    const error = params.get("error");
    if (error) {
      history.replaceState({}, "", REDIRECT_URI);
      throw new Error("Spotify authorization: " + error);
    }

    const code = params.get("code");
    if (!code) return false;

    const returnedState = params.get("state");
    const savedState = sessionStorage.getItem(KEYS.state);

    if (!returnedState || returnedState !== savedState) {
      throw new Error("Проверка OAuth state не пройдена.");
    }

    const verifier = sessionStorage.getItem(KEYS.verifier);

    if (!verifier) {
      throw new Error("PKCE verifier не найден. Подключи Spotify заново.");
    }

    const response = await fetch(TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: new URLSearchParams({
        client_id: CLIENT_ID,
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT_URI,
        code_verifier: verifier
      })
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(
        data.error_description || data.error || "Ошибка получения токена"
      );
    }

    saveTokens(data);

    sessionStorage.removeItem(KEYS.verifier);
    sessionStorage.removeItem(KEYS.state);

    history.replaceState({}, "", REDIRECT_URI);

    return true;
  }

  async function refreshAccessToken() {
    if (!refreshToken) {
      throw new Error("Авторизация истекла. Подключи Spotify снова.");
    }

    const response = await fetch(TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: new URLSearchParams({
        client_id: CLIENT_ID,
        grant_type: "refresh_token",
        refresh_token: refreshToken
      })
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(
        data.error_description || data.error || "Не удалось обновить токен"
      );
    }

    saveTokens(data);

    return accessToken;
  }

  async function getToken() {
    if (!accessToken) {
      throw new Error("Сначала подключи Spotify в настройках MIXORA.");
    }

    if (Date.now() >= expiresAt - 60000) {
      await refreshAccessToken();
    }

    return accessToken;
  }

  function disconnect() {
    accessToken = null;
    refreshToken = null;
    expiresAt = 0;

    Object.values(KEYS).forEach(key => {
      sessionStorage.removeItem(key);
    });

    if (player) {
      player.disconnect();
      player = null;
      deviceId = null;
      playerReady = false;
    }
  }

  /* -------------------------
     SPOTIFY API
  ------------------------- */

  async function api(path, options = {}) {
    const token = await getToken();

    const response = await fetch(
      path.startsWith("http") ? path : API + path,
      {
        ...options,
        headers: {
          Authorization: "Bearer " + token,
          ...(options.body ? { "Content-Type": "application/json" } : {}),
          ...(options.headers || {})
        }
      }
    );

    if (response.status === 204) return null;

    if (!response.ok) {
      let message = "";

      try {
        const data = await response.json();
        message = data.error?.message || data.error_description || "";
      } catch (_) {}

      throw new Error(
        "Spotify API " + response.status +
        (message ? ": " + message : "")
      );
    }

    return response.json();
  }

  async function getAllPages(path) {
    let next = path;
    const all = [];

    while (next) {
      const page = await api(next);

      if (!page) break;

      if (Array.isArray(page.items)) {
        all.push(...page.items);
      }

      next = page.next || null;
    }

    return all;
  }

  /* -------------------------
     INDEXED DB
  ------------------------- */

  function openDB() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onsuccess = () => {
        const database = request.result;

        if (
          !database.objectStoreNames.contains("tracks") ||
          !database.objectStoreNames.contains("playlists")
        ) {
          database.close();
          reject(new Error("Структура базы MIXORA отличается от ожидаемой."));
          return;
        }

        resolve(database);
      };

      request.onerror = () => reject(request.error);
    });
  }

  async function saveTracks(items) {
    if (!items.length) return 0;

    const database = await openDB();

    return new Promise((resolve, reject) => {
      const transaction = database.transaction("tracks", "readwrite");
      const store = transaction.objectStore("tracks");

      for (const item of items) {
        const request = store.get(item.id);

        request.onsuccess = () => {
          const previous = request.result || {};

          store.put({
            ...previous,
            ...item,
            blob: previous.blob || item.blob || null,
            favorite: previous.favorite || item.favorite || false
          });
        };
      }

      transaction.oncomplete = () => {
        database.close();
        resolve(items.length);
      };

      transaction.onerror = () => {
        database.close();
        reject(transaction.error);
      };

      transaction.onabort = () => {
        database.close();
        reject(transaction.error);
      };
    });
  }

  async function savePlaylist(item) {
    const database = await openDB();

    return new Promise((resolve, reject) => {
      const transaction = database.transaction("playlists", "readwrite");
      const store = transaction.objectStore("playlists");
      const request = store.get(item.id);

      request.onsuccess = () => {
        const previous = request.result || {};

        store.put({
          ...previous,
          ...item,
          ids: item.ids || previous.ids || []
        });
      };

      transaction.oncomplete = () => {
        database.close();
        resolve();
      };

      transaction.onerror = () => {
        database.close();
        reject(transaction.error);
      };
    });
  }

  /* -------------------------
     TRACK CONVERSION
  ------------------------- */

  function convertTrack(track) {
    if (!track || !track.id) return null;

    if (track.is_local) return null;

    const artists = Array.isArray(track.artists)
      ? track.artists.map(artist => artist.name).join(", ")
      : "";

    const albumImages = track.album?.images || [];

    return {
      id: "spotify_" + track.id,
      spotifyId: track.id,
      spotifyUri: track.uri || "spotify:track:" + track.id,

      name: track.name || "Без названия",
      artist: artists || "Неизвестный исполнитель",

      album: track.album?.name || "",

      artwork:
        albumImages[0]?.url ||
        albumImages[1]?.url ||
        albumImages[2]?.url ||
        "",

      source: "Spotify",
      sourceUrl: track.external_urls?.spotify || "",

      onlineOnly: true,
      added: Date.now()
    };
  }

  /* -------------------------
     LIKED TRACKS IMPORT
  ------------------------- */

  async function importLiked() {
    const items = await getAllPages("/me/tracks?limit=50");

    const converted = items
      .map(item => convertTrack(item.track))
      .filter(Boolean);

    await saveTracks(converted);

    return converted.length;
  }

  /* -------------------------
     PLAYLIST IMPORT
  ------------------------- */

  async function importPlaylists() {
    const spotifyPlaylists = await getAllPages(
      "/me/playlists?limit=50"
    );

    let totalTracks = 0;
    let successfulPlaylists = 0;
    let failedPlaylists = 0;

    for (const playlist of spotifyPlaylists) {
      if (!playlist?.id) continue;

      try {
        const entries = await getAllPages(
          "/playlists/" +
          encodeURIComponent(playlist.id) +
          "/items?limit=50"
        );

        const converted = entries
          .map(entry => convertTrack(entry.item || entry.track))
          .filter(Boolean);

        await saveTracks(converted);

        const uniqueIds = [...new Set(converted.map(track => track.id))];

        await savePlaylist({
          id: "spotify_playlist_" + playlist.id,
          spotifyId: playlist.id,
          name: playlist.name || "Spotify playlist",
          ids: uniqueIds,
          artwork: playlist.images?.[0]?.url || "",
          source: "Spotify",
          added: Date.now()
        });

        totalTracks += uniqueIds.length;
        successfulPlaylists++;

      } catch (error) {
        failedPlaylists++;
        console.error(
          "Не удалось импортировать плейлист:",
          playlist.name,
          error
        );
      }
    }

    return {
      playlists: successfulPlaylists,
      totalPlaylists: spotifyPlaylists.length,
      tracks: totalTracks,
      failed: failedPlaylists
    };
  }

  /* -------------------------
     SEARCH
  ------------------------- */

  async function search(query) {
    const result = await api(
      "/search?type=track&limit=30&q=" +
      encodeURIComponent(query)
    );

    return (result.tracks?.items || [])
      .map(convertTrack)
      .filter(Boolean);
  }

  /* -------------------------
     WEB PLAYBACK SDK
  ------------------------- */

  function loadSDK() {
    if (window.Spotify) return Promise.resolve();

    if (window.__mixoraSpotifySDKPromise) {
      return window.__mixoraSpotifySDKPromise;
    }

    window.__mixoraSpotifySDKPromise = new Promise((resolve, reject) => {
      window.onSpotifyWebPlaybackSDKReady = resolve;

      const script = document.createElement("script");

      script.src = "https://sdk.scdn.co/spotify-player.js";
      script.async = true;

      script.onerror = () => {
        reject(new Error("Не удалось загрузить Spotify Web Playback SDK."));
      };

      document.head.appendChild(script);
    });

    return window.__mixoraSpotifySDKPromise;
  }

  async function connectPlayer() {
    await getToken();
    await loadSDK();

    if (player && playerReady) {
      await player.activateElement();
      return deviceId;
    }

    if (playerReadyPromise) {
      return playerReadyPromise;
    }

    playerReadyPromise = new Promise(async (resolve, reject) => {
      try {
        player = new Spotify.Player({
          name: "MIXORA",
          getOAuthToken: async callback => {
            try {
              callback(await getToken());
            } catch (error) {
              console.error(error);
            }
          },
          volume: 0.7
        });

        player.addListener("ready", ({ device_id }) => {
          deviceId = device_id;
          playerReady = true;

          console.log("MIXORA Spotify device ready:", deviceId);

          resolve(deviceId);
        });

        player.addListener("not_ready", () => {
          deviceId = null;
          playerReady = false;
        });

        player.addListener("player_state_changed", state => {
          window.dispatchEvent(
            new CustomEvent("mixora-spotify-state", {
              detail: state
            })
          );
        });

        player.addListener("initialization_error", error => {
          console.error("Spotify initialization:", error.message);
        });

        player.addListener("authentication_error", error => {
          console.error("Spotify authentication:", error.message);
        });

        player.addListener("account_error", error => {
          console.error("Spotify account:", error.message);
        });

        player.addListener("playback_error", error => {
          console.error("Spotify playback:", error.message);
        });

        const connected = await player.connect();

        if (!connected) {
          throw new Error("Spotify не смог подключить MIXORA.");
        }

        setTimeout(() => {
          if (!playerReady) {
            reject(
              new Error(
                "Spotify-устройство не появилось. Попробуй подключить плеер ещё раз."
              )
            );
          }
        }, 15000);

      } catch (error) {
        playerReadyPromise = null;
        reject(error);
      }
    });

    return playerReadyPromise;
  }

  async function playSpotify(uri) {
    if (!uri) {
      throw new Error("У композиции отсутствует Spotify URI.");
    }

    await getToken();

    if (!playerReady || !deviceId) {
      await connectPlayer();
    }

    if (!deviceId) {
      throw new Error("Устройство MIXORA ещё не готово.");
    }

    await player.activateElement();

    const response = await fetch(
      API + "/me/player/play?device_id=" +
      encodeURIComponent(deviceId),
      {
        method: "PUT",
        headers: {
          Authorization: "Bearer " + await getToken(),
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          uris: [uri]
        })
      }
    );

    if (!response.ok) {
      let message = "";

      try {
        const data = await response.json();
        message = data.error?.message || "";
      } catch (_) {}

      throw new Error(
        "Не удалось запустить Spotify: " +
        response.status +
        (message ? " — " + message : "")
      );
    }
  }

  async function togglePlayback() {
    if (!player) {
      await connectPlayer();
      return;
    }

    const state = await player.getCurrentState();

    if (state && !state.paused) {
      await player.pause();
    } else {
      await player.resume();
    }
  }

  /* -------------------------
     STARTUP
  ------------------------- */

  async function startup() {
    try {
      await exchangeCode();
    } catch (error) {
      console.error("MIXORA Spotify OAuth:", error);

      const status = document.getElementById("spotifyStatus");

      if (status) {
        status.textContent = "Ошибка Spotify: " + error.message;
      }
    }
  }

  /* -------------------------
     PUBLIC API
  ------------------------- */

  window.MIXORA_SPOTIFY = {
    authorize,
    disconnect,

    importLiked,
    importPlaylists,

    search,

    connectPlayer,
    playSpotify,

    pause: () => player?.pause(),
    resume: togglePlayback,

    next: () => player?.nextTrack(),
    previous: () => player?.previousTrack(),

    getDeviceId: () => deviceId,
    getPlayer: () => player
  };

  startup();

})();
