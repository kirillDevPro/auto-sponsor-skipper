/**
 * content/channel.js — reads the current watch page's channel id/handle from
 * the YouTube DOM for the per-channel whitelist. Missing owner information
 * fails open so normal skipping can continue.
 */

;(() => {
  const NS = self.__SBSKIP__;

  // Mirrored in settings/whitelist.js. The classic tree cannot import ES modules.
  /** Decode one stored ID. Only handles are case-insensitive. */
  function channelKey(value) {
    if (typeof value !== "string" || /%2f/i.test(value)) return null;
    let id;
    try {
      id = decodeURIComponent(value).normalize("NFC");
    } catch {
      return null;
    }
    if (/^@[\p{L}\p{N}][\p{L}\p{N}\p{M}._·-]*$/u.test(id) && !/[._·-]$/.test(id)) {
      return id.toLowerCase().normalize("NFC");
    }
    if (/^channel\/UC[A-Za-z0-9_-]+$/.test(id)) return id;
    if (/^(?:c|user)\/[\p{L}\p{N}\p{M}._·-]+$/u.test(id)) return id;
    return null;
  }

  /** Read the first channel path component, never the query or fragment. */
  function channelFromUrl(value) {
    let url;
    try {
      url = new URL(value, "https://www.youtube.com");
    } catch {
      return null;
    }
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port ||
        !/^(?:www\.|m\.|music\.)?youtube\.com$/.test(url.hostname)) return null;
    const [, first, second] = url.pathname.split("/");
    return channelKey(["channel", "user", "c"].includes(first) ? first + "/" + (second || "") : first);
  }

  const selectors = [
    "ytd-video-owner-renderer a.yt-simple-endpoint",
    "#owner #channel-name a",
    "#upload-info a"
  ];
  // Storage delivers a new array with every change. Decode legacy entries
  // once per snapshot rather than on every player check.
  const indexes = new WeakMap();

  /** Read only owner links. Recommended videos have their own channel links. */
  function owner() {
    for (const selector of selectors) {
      const link = document.querySelector(selector);
      const id = link?.href && channelFromUrl(link.href);
      if (id) return { link, id };
    }
    return null;
  }

  /**
   * Read the owner from the page's microdata. The server sends it with the
   * page, so it can be seconds ahead of the owner link. It is never updated by
   * an in-page navigation and describes only the video it identifies.
   */
  function author(videoId) {
    if (!videoId || document.querySelector('meta[itemprop="identifier"]')?.content !== videoId) return null;
    const url = document.querySelector('[itemprop="author"] link[itemprop="url"]')?.href;
    return url ? channelFromUrl(url) : null;
  }

  NS.channel = {
    current() {
      return owner()?.id ?? null;
    },

    /**
     * True until the page shows this video's owner. An in-page navigation keeps
     * the previous owner link for about a second. Its container names the video
     * it describes. Without that name the link is taken as current.
     * @param {string} videoId
     * @returns {boolean}
     */
    isPending(videoId) {
      const link = owner()?.link;
      if (!link) return true;
      const shown = link.closest("[video-id]")?.getAttribute("video-id");
      return !!shown && shown !== videoId;
    },

    /**
     * Match the owner link, or the page metadata if it is known to belong to
     * the current watch navigation.
     * @param {string[]} list
     * @param {string} videoId
     * @returns {boolean}
     */
    isWhitelisted(list, videoId) {
      let index = indexes.get(list);
      if (!index) {
        const keys = list.map(channelKey).filter(Boolean);
        index = { keys: new Set(keys), hasIds: keys.some((key) => key.startsWith("channel/")) };
        indexes.set(list, index);
      }
      if (index.keys.has(NS.channel.current()) || index.keys.has(author(videoId))) return true;
      if (!index.hasIds || !videoId || document.querySelector('meta[itemprop="videoId"]')?.content !== videoId) return false;
      const ownerId = document.querySelector('meta[itemprop="channelId"]')?.content;
      return !!ownerId && index.keys.has("channel/" + ownerId);
    }
  };
})();
