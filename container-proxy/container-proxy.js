// Container Proxy: one proxy for each container, set in the container dialog.
{
  Cu.importGlobalProperties(["btoa"]);

  // The preference PREF + userContextId contains the proxy URL of a container,
  // without the password. Login Manager contains the password for that URL.
  const PREF = "privacy.userContext.proxy.";
  // URL scheme: [nsIProxyInfo type, default port].
  const SCHEMES = {
    http: ["http", 80],
    https: ["https", 443],
    socks4: ["socks4", 1080],
    socks5: ["socks", 1080],
  };
  const LAST = 0xffffffff; // Filter position: the result of the last filter applies.
  const DEFAULT_TIMEOUT = 0xffffffff;

  const ProxyService = Cc["@mozilla.org/network/protocol-proxy-service;1"].getService(
    Ci.nsIProtocolProxyService
  );

  const log = error => Services.console.logStringMessage(`Container Proxy: ${error}`);
  const getProxy = userContextId =>
    Services.prefs.getStringPref(PREF + userContextId, "");

  // Throws if the text is not a correct proxy URL.
  function parseProxy(text) {
    const uri = Services.io.newURI(text);
    const [type, defaultPort] = SCHEMES[uri.scheme];
    const user = decodeURIComponent(uri.username);
    const password = decodeURIComponent(uri.password);
    if (!uri.host || !uri.port || !["", "/"].includes(uri.pathQueryRef)) {
      throw new Error("The proxy URL must be scheme://user:password@host:port");
    }
    if (password && (!user || type == "socks4")) {
      throw new Error("A password needs a user, and SOCKS 4 has no password");
    }
    return {
      type,
      host: uri.host,
      port: uri.port == -1 ? defaultPort : uri.port,
      user,
      password,
      origin: `moz-proxy://${uri.hostPort}`, // As Firefox writes it for its own proxy logins.
      url: uri.mutate().setPassword("").finalize().spec.replace(/\/$/, ""),
    };
  }

  const findLogins = ({ origin, url }) =>
    Services.logins.searchLoginsAsync({ origin, httpRealm: url });

  // An empty password removes the login.
  async function savePassword(proxy, password) {
    for (const login of await findLogins(proxy)) {
      await Services.logins.removeLoginAsync(login);
    }
    if (password) {
      const login = Cc["@mozilla.org/login-manager/loginInfo;1"].createInstance(Ci.nsILoginInfo);
      login.init(proxy.origin, null, proxy.url, proxy.user, password);
      await Services.logins.addLoginAsync(login);
    }
  }

  async function setProxy(userContextId, text) {
    const old = getProxy(userContextId);
    const proxy = text && parseProxy(text);
    if (proxy) {
      Services.prefs.setStringPref(PREF + userContextId, proxy.url);
    } else {
      Services.prefs.clearUserPref(PREF + userContextId);
    }
    if (proxy.password) {
      await savePassword(proxy, proxy.password);
    }
    const isUsed = Services.prefs.getChildList(PREF)
      .some(name => Services.prefs.getStringPref(name, "") == old);
    if (old && !isUsed) {
      await savePassword(parseProxy(old), "");
    }
  }

  const newProxyInfo = ({ type, host, port }, user = "", password = "") =>
    ProxyService.newProxyInfoWithAuth(
      type,
      host,
      port,
      user,
      password,
      "", // Firefox ignores this authorization header for the type "http".
      "", // Connection isolation key.
      Ci.nsIProxyInfo.TRANSPARENT_PROXY_RESOLVES_HOST,
      DEFAULT_TIMEOUT,
      null // No failover: if the proxy is down, the request fails.
    );

  // Nothing listens on this port, so each request fails.
  const BLOCKED = newProxyInfo({ type: "socks", host: "127.0.0.1", port: 1 });

  const isLoopback = uri =>
    Services.scriptSecurityManager.createContentPrincipal(uri, {}).isLoopbackHost;

  async function getProxyInfo(channel, text) {
    const proxy = parseProxy(text);
    if (proxy.password) {
      throw new Error("The preference must not contain a password");
    }
    if (!proxy.user) {
      return newProxyInfo(proxy);
    }
    const [login] = await findLogins(proxy);
    const password = login?.password ?? "";
    if (proxy.type.startsWith("socks")) {
      return newProxyInfo(proxy, proxy.user, password);
    }
    // Firefox sends this header only to the proxy, not through a tunnel.
    const bytes = unescape(encodeURIComponent(`${proxy.user}:${password}`)); // UTF-8
    channel.QueryInterface(Ci.nsIHttpChannel)
      .setRequestHeader("Proxy-Authorization", `Basic ${btoa(bytes)}`, false);
    return newProxyInfo(proxy);
  }

  ProxyService.registerChannelFilter({
    QueryInterface: ChromeUtils.generateQI(["nsIProtocolProxyChannelFilter"]),
    async applyFilter(channel, defaultProxy, callback) {
      let proxy = defaultProxy;
      try {
        const userContextId = channel.loadInfo?.originAttributes.userContextId;
        const text = userContextId && getProxy(userContextId);
        if (text && !isLoopback(channel.URI)) {
          proxy = await getProxyInfo(channel, text);
        }
      } catch (error) {
        proxy = BLOCKED; // Do not connect without the proxy.
        log(error);
      }
      callback.onProxyFilterResult(proxy);
    },
  }, LAST);

  function isValid(text) {
    try {
      return !text || Boolean(parseProxy(text));
    } catch {
      return false;
    }
  }

  function addField(window) {
    const { document } = window;
    const { userContextId } = window.arguments[0];
    const form = document.querySelector(".container-editor");
    const saveButton = document.querySelector("dialog").getButton("accept");
    const input = document.createElementNS("http://www.w3.org/1999/xhtml", "moz-input-text");
    input.label = "Proxy";
    input.placeholder = "socks5://user:password@127.0.0.1:1080";
    input.description =
      "URL with http, https, socks4 or socks5. A saved password does not show. Empty: the settings of the browser.";
    input.value = userContextId ? getProxy(userContextId) : "";
    form.append(input);

    // For both events, the listener of the dialog runs first. It enables the
    // button if the name is correct, and it creates the container.
    form.addEventListener("input", () => {
      saveButton.disabled ||= !isValid(input.value.trim());
    });
    document.addEventListener("dialogaccept", () => {
      const { ContextualIdentityService } = ChromeUtils.importESModule(
        "moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs"
      );
      setProxy(
        userContextId ?? Math.max(...ContextualIdentityService.getPublicUserContextIds()),
        input.value.trim()
      ).catch(log);
    });
  }

  Services.obs.addObserver(window => {
    if (window.location.href == "chrome://browser/content/preferences/dialogs/containers.xhtml") {
      addField(window);
    }
  }, "subdialog-loaded");

  Services.obs.addObserver(({ wrappedJSObject: { userContextId } }) => {
    setProxy(userContextId, "").catch(log);
  }, "contextual-identity-deleted");
}
