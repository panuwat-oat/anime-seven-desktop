// Injected into the youtube.com embed frame (document start). The embed picks its quality from the
// player's CSS size (a 540px-wide phone view -> 720p even when 1080p exists) and drifts with bandwidth.
// Lock it to the sharpest level the clip has, via the embed's own player API; re-check every second
// because each new clip (and an ad) starts over at YouTube's choice.
(function () {
  if (window.top === window || !/(^|\.)youtube(-nocookie)?\.com$/.test(location.hostname)) return;
  var lastKey = '', lastAt = 0;
  setInterval(function () {
    var m = document.getElementById('movie_player');
    // the catalog is Thai dub and the app has no caption button: YouTube may turn (auto) captions on by itself
    if (m && m.isSubtitlesOn && m.isSubtitlesOn()) m.toggleSubtitles();
    if (!m || !m.getAvailableQualityLevels || !m.setPlaybackQualityRange) return;
    var levels = m.getAvailableQualityLevels().filter(function (q) { return q !== 'auto'; });
    if (!levels.length) return;
    var top = levels[0];
    if (m.getPlaybackQuality() === top) return;
    var vd = m.getVideoData ? m.getVideoData() : null;
    var key = (vd && vd.video_id) + '|' + top;
    // ask once per clip+level; ask again only if YouTube still has not switched after 10s
    if (key === lastKey && Date.now() - lastAt < 10000) return;
    lastKey = key; lastAt = Date.now();
    m.setPlaybackQualityRange(top, top);
  }, 1000);
})();
