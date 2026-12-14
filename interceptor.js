(function initializeXMediaInterceptor() {
  "use strict";

  const SOURCE = "x-likes-downloader";
  const RAW_X_PAYLOAD = "RAW_X_PAYLOAD";

  function isRelevantUrl(value) {
    try {
      const url = new URL(value, location.href);
      const isXHost = url.hostname === "x.com"
        || url.hostname.endsWith(".x.com")
        || url.hostname === "twitter.com"
        || url.hostname.endsWith(".twitter.com");
      return isXHost && /\/(?:i\/api|graphql|statuses)\//.test(url.pathname);
    } catch {
      return false;
    }
  }

  function inspectPayload(payload) {
    window.postMessage({ source: SOURCE, type: RAW_X_PAYLOAD, payload }, location.origin);
  }

  async function inspectFetchResponse(response) {
    if (!isRelevantUrl(response.url)) return;
    const contentType = response.headers.get("content-type") || "";
    if (!contentType.includes("json")) return;
    inspectPayload(await response.json());
  }

  const nativeFetch = window.fetch;
  window.fetch = async function interceptedFetch(...args) {
    const response = await nativeFetch.apply(this, args);
    inspectFetchResponse(response.clone()).catch(() => {});
    return response;
  };

  const nativeOpen = XMLHttpRequest.prototype.open;
  const nativeSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function interceptedOpen(method, url, ...args) {
    this.__xLikesDownloaderUrl = url;
    return nativeOpen.call(this, method, url, ...args);
  };

  XMLHttpRequest.prototype.send = function interceptedSend(...args) {
    this.addEventListener("load", () => {
      const url = this.responseURL || this.__xLikesDownloaderUrl;
      if (!isRelevantUrl(url)) return;

      try {
        const contentType = this.getResponseHeader("content-type") || "";
        if (this.responseType === "json") {
          inspectPayload(this.response);
        } else if (!this.responseType || this.responseType === "text") {
          if (contentType.includes("json")) inspectPayload(JSON.parse(this.responseText));
        }
      } catch {
        // X may return partial or non-JSON responses for some internal requests.
      }
    }, { once: true });

    return nativeSend.apply(this, args);
  };

})();
