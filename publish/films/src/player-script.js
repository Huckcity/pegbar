// The player page's behaviour, served at /player.js.
//
// Two jobs, both optional: a manage link's key turns the hidden manage section
// into an unpublish control, and a captions track gets a visible CC toggle. An
// ordinary viewer with no script keeps the server-rendered page unchanged.
//
// The manage key is read from the fragment once, kept in this closure, and sent
// only in the unpublish request's X-Pegbar-Manage header. The fragment is
// replaced before anything is drawn so the key does not stay in the URL bar or
// in the history entry.
export const PLAYER_SCRIPT_PATH = "/player.js";

export const PLAYER_SCRIPT = `(function () {
  "use strict";

  setupCaptions();
  setupManage();

  function setupCaptions() {
    var video = document.querySelector("video");
    var toggle = document.getElementById("cc-toggle");
    if (!video || !toggle) return;
    var track = null;
    if (video.textTracks && video.textTracks.length) track = video.textTracks[0];
    if (!track) return;

    toggle.hidden = false;
    showToggleState(track.mode !== "disabled");
    toggle.addEventListener("click", function () {
      var next = track.mode === "disabled";
      track.mode = next ? "showing" : "disabled";
      showToggleState(next);
    });

    function showToggleState(on) {
      toggle.setAttribute("aria-pressed", on ? "true" : "false");
      toggle.setAttribute("title", on ? "Captions are on" : "Captions are off");
    }
  }

  function setupManage() {
    var film = document.querySelector("[data-film-id]");
    var manage = document.getElementById("manage");
    if (!film || !manage) return;
    var filmId = film.getAttribute("data-film-id") || "";
    var key = manageKey(location.hash);
    if (!filmId || !key) return;

    history.replaceState(null, "", location.pathname + location.search);
    var button = document.getElementById("manage-unpublish");
    var status = document.getElementById("manage-status");
    if (!button || !status) return;
    manage.hidden = false;
    status.hidden = false;
    button.addEventListener("click", function () {
      unpublish(filmId, key, button, status);
    });
  }

  function manageKey(hash) {
    var raw = String(hash || "").replace(/^#/, "");
    if (!raw) return "";
    try {
      return new URLSearchParams(raw).get("manage") || "";
    } catch (error) {
      return "";
    }
  }

  function unpublish(filmId, key, button, status) {
    button.disabled = true;
    button.textContent = "Unpublishing\\u2026";
    status.textContent = "Taking the film down\\u2026";

    fetch("/api/films/" + encodeURIComponent(filmId) + "/unpublish", {
      method: "POST",
      headers: { "X-Pegbar-Manage": key, "Accept": "application/json" },
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error"
    }).then(function (response) {
      if (response.ok || response.status === 404) {
        showGone(status);
        return;
      }
      if (response.status === 403) {
        button.hidden = true;
        status.textContent = "That manage key is not right, so the film was not taken down.";
        return;
      }
      status.textContent =
        "The film was not taken down (error " + response.status + "). Try again.";
      button.disabled = false;
      button.textContent = "Unpublish this film";
    }).catch(function () {
      status.textContent = "The film was not taken down: the connection failed. Try again.";
      button.disabled = false;
      button.textContent = "Unpublish this film";
    });
  }

  function showGone(status) {
    var video = document.querySelector("video");
    if (video && typeof video.pause === "function") video.pause();
    remove("film-view");
    remove("report");
    remove("manage");
    if (status) {
      status.hidden = false;
      status.textContent = "The film has been taken down.";
    }
    var gone = document.getElementById("unpublished");
    if (gone) gone.hidden = false;
    var film = document.querySelector("[data-film-id]");
    if (film) film.setAttribute("data-state", "unpublished");
    var heading = document.getElementById("unpublished-heading");
    if (heading && typeof heading.focus === "function") heading.focus();
    document.title = "This film is no longer published \\u00b7 Pegbar";
  }

  function remove(id) {
    var node = document.getElementById(id);
    if (!node) return;
    if (typeof node.remove === "function") node.remove();
    else node.hidden = true;
  }
})();
`;
