(function () {
  var script = document.currentScript;
  var slug = script && script.getAttribute("data-slug");
  if (!slug) return;
  var KEY = "it_internal";

  var params = new URLSearchParams(location.search);
  try {
    if (params.get("internal") === "1") sessionStorage.setItem(KEY, "1");
    if (params.get("internal") === "0") sessionStorage.removeItem(KEY);
  } catch (e) {}

  function internal() {
    try {
      return sessionStorage.getItem(KEY) === "1";
    } catch (e) {
      return params.get("internal") === "1";
    }
  }

  var SEARCH = /(^|\.)(google\.[a-z.]+|bing\.com|duckduckgo\.com|yahoo\.[a-z.]+|yandex\.[a-z.]+|baidu\.com|ecosia\.org|search\.brave\.com|startpage\.com|kagi\.com|qwant\.com|naver\.com|seznam\.cz|ask\.com|brave\.com)$/;
  var DIRECTORY = /(^|\.)(chromewebstore\.google\.com|chrome\.google\.com|addons\.mozilla\.org|microsoftedge\.microsoft\.com|producthunt\.com|alternativeto\.net|wordpress\.org|marketplace\.visualstudio\.com|npmjs\.com|pypi\.org|obsidian\.md|apify\.com|slant\.co|g2\.com|capterra\.com|saashub\.com)$/;
  var GITHUB = /(^|\.)(github\.com|githubusercontent\.com|gitlab\.com)$/;

  function source() {
    if (params.get("src") === "amo") return "directory";
    if (params.get("src") === "ads") return "ads";
    var ref = document.referrer;
    if (!ref) return "direct";
    var host;
    try {
      host = new URL(ref).hostname.toLowerCase();
    } catch (e) {
      return "other";
    }
    if (host === location.hostname) return "direct";
    if (SEARCH.test(host)) return "search";
    if (DIRECTORY.test(host)) return "directory";
    if (GITHUB.test(host)) return "github";
    return "other";
  }

  var src = source();

  function send(event) {
    var body = JSON.stringify({ t: slug, e: event, s: src, i: internal() ? 1 : 0 });
    try {
      if (navigator.sendBeacon && navigator.sendBeacon("/api/e", new Blob([body], { type: "text/plain" }))) return;
    } catch (e) {}
    try {
      fetch("/api/e", { method: "POST", body: body, headers: { "content-type": "text/plain" }, keepalive: true });
    } catch (e) {}
  }

  window.it = {
    result: function () { send("result"); },
    paidClick: function () { send("paid_click"); },
    commit: function () { send("commit"); },
    error: function () { send("error"); },
    internal: internal,
    source: function () { return src; }
  };

  send("view");
})();
