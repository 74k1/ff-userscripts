// Test for container-proxy.js. Load it after container-proxy.js in a disposable profile.
{
  Cu.importGlobalProperties(["atob"]);

  const PREF = "privacy.userContext.proxy.";
  const report = [];
  const check = (name, actual, expected) => {
    const pass = JSON.stringify(actual) == JSON.stringify(expected);
    report.push(
      `${pass ? "PASS" : "FAIL"} ${name}` +
        (pass ? "" : `\n  expected ${JSON.stringify(expected)}\n  actual   ${JSON.stringify(actual)}`)
    );
  };

  // A web server and a proxy for all schemes on one port. It logs each request
  // and answers it. A request without a proxy shows as "GET /".
  const log = [];
  const fromUTF8 = bytes => decodeURIComponent(escape(bytes));
  function answer(data, connection) {
    if (data[0] == "\x05" && !connection.greeted) {
      connection.greeted = true;
      return data.slice(2).includes("\x02") ? "\x05\x02" : "\x05\x00";
    }
    if (data[0] == "\x05") {
      const isName = data[3] == "\x03";
      connection.route.push("socks5", isName ? data.slice(5, 5 + data.charCodeAt(4)) : "address");
      return "\x05\x00\x00\x01\0\0\0\0\0\0";
    }
    if (data[0] == "\x01") {
      const end = 2 + data.charCodeAt(1);
      connection.route.push(fromUTF8(`${data.slice(2, end)}:${data.slice(end + 1)}`));
      return "\x01\x00";
    }
    if (data[0] == "\x04") {
      const [user, name] = data.slice(8).split("\0");
      connection.route.push(user, "socks4", name || "address");
      return "\x00\x5a\0\0\0\0\0\0";
    }
    const [, request] = data.match(/^(\S+ \S+)/);
    const [, authorization] = data.match(/^Proxy-Authorization: (.*)\r$/im) ?? [];
    const login = authorization && fromUTF8(atob(authorization.replace("Basic ", "")));
    log.push([login, ...connection.route, request].filter(Boolean).join(" "));
    const body = "<link rel=icon href=data:,>";
    return `HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: ${body.length}\r\n` +
      `Cache-Control: no-store\r\nConnection: close\r\n\r\n${body}`;
  }

  function listen() {
    const server = Cc["@mozilla.org/network/server-socket;1"].createInstance(Ci.nsIServerSocket);
    server.init(-1, true, -1);
    server.asyncListen({
      onSocketAccepted(_, transport) {
        const connection = { route: [] };
        const input = transport.openInputStream(0, 0, 0).QueryInterface(Ci.nsIAsyncInputStream);
        const output = transport.openOutputStream(Ci.nsITransport.OPEN_BLOCKING, 0, 0);
        const reader = Cc["@mozilla.org/binaryinputstream;1"].createInstance(Ci.nsIBinaryInputStream);
        reader.setInputStream(input);
        const read = () => input.asyncWait({
          onInputStreamReady() {
            let data;
            try {
              data = reader.readBytes(input.available());
            } catch {
              return; // The browser closed the connection.
            }
            const reply = answer(data, connection);
            output.write(reply, reply.length);
            if (reply.startsWith("HTTP")) {
              output.close();
            } else {
              read();
            }
          },
        }, 0, 0, Services.tm.mainThread);
        read();
      },
      onStopListening() {},
    });
    return server;
  }

  async function run(window) {
    const { gBrowser } = window;
    const wait = ms => new Promise(done => window.setTimeout(done, ms));
    const server = listen();
    const port = server.port;
    const site = `http://site.test:${port}/`;
    const load = async (userContextId, url = site) => {
      log.length = 0;
      const tab = gBrowser.addTrustedTab(url, { userContextId });
      const { promise, resolve } = Promise.withResolvers();
      const listener = {
        onStateChange(browser, progress, _, flags) {
          const { STATE_STOP, STATE_IS_WINDOW } = Ci.nsIWebProgressListener;
          if (browser == tab.linkedBrowser && progress.isTopLevel && flags & STATE_STOP && flags & STATE_IS_WINDOW) {
            resolve();
          }
        },
      };
      gBrowser.addTabsProgressListener(listener);
      await Promise.race([promise, wait(10000)]);
      gBrowser.removeTabsProgressListener(listener);
      gBrowser.removeTab(tab, { animate: false });
      return log.slice();
    };
    const setProxy = (userContextId, url) =>
      Services.prefs.setStringPref(PREF + userContextId, url);

    // Without a proxy, site.test is this server. A leak thus shows in the log.
    Services.prefs.setStringPref("network.dns.localDomains", "site.test");
    Services.prefs.setBoolPref("dom.security.https_only_mode", false);
    Services.prefs.setBoolPref("dom.security.https_first", false);

    check("no proxy", await load(1), ["GET /"]);
    setProxy(1, `http://127.0.0.1:${port}`);
    check("http", await load(1), [`GET ${site}`]);
    check("other container", await load(2), ["GET /"]);
    check("no container", await load(0), ["GET /"]);
    check("loopback", await load(1, `http://localhost:${port}/`), ["GET /"]);
    setProxy(1, `socks5://127.0.0.1:${port}`);
    check("socks5 resolves the name", await load(1), ["socks5 site.test GET /"]);
    setProxy(1, `socks4://127.0.0.1:${port}`);
    check("socks4 resolves the name", await load(1), ["socks4 site.test GET /"]);
    for (const url of ["http://127.0.0.1:1", "socks5://127.0.0.1:1", "socks5://", "socks5://h:0", "ftp://h", "text",
      `http://user:password@127.0.0.1:${port}`]) {
      setProxy(1, url);
      check(`no connection: ${url.replace(port, "port")}`, await load(1), []);
    }
    setProxy(1, `http://127.0.0.1:${port}`);
    check("recovers", await load(1), [`GET ${site}`]);

    const preferences = gBrowser.addTrustedTab("about:preferences#containers");
    gBrowser.selectedTab = preferences;
    await wait(2500);
    const page = preferences.linkedBrowser.contentWindow;
    const row = id => page.document.querySelector(`#containers-list moz-box-item[value="${id}"]`);
    const open = async button => {
      button.click();
      await wait(1000);
      const dialog = page.gSubDialog._topDialog._frame.contentDocument;
      const [name, proxy] = dialog.querySelectorAll(".container-editor > moz-input-text");
      const save = dialog.querySelector("dialog").getButton("accept");
      const type = async (field, text) => {
        const input = field.shadowRoot.querySelector("input");
        input.value = text;
        input.dispatchEvent(new dialog.defaultView.InputEvent("input", { bubbles: true, composed: true }));
        await wait(50);
      };
      return { name, proxy, save, type };
    };
    const edit = () => open(row(1).querySelector('[action="edit"]'));

    let { name, proxy, save, type } = await edit();
    check("dialog shows the proxy", [proxy.value, save.disabled], [`http://127.0.0.1:${port}`, false]);
    for (const text of ["socks5//h", "socks4://user:password@h", "http://:password@h"]) {
      await type(proxy, text);
      check(`incorrect proxy: ${text}`, save.disabled, true);
    }
    await type(name, "Test");
    check("correct name, incorrect proxy", save.disabled, true);
    await type(proxy, " socks5://127.0.0.1:4447 ");
    check("correct proxy", save.disabled, false);
    await type(name, "");
    check("correct proxy, no name", save.disabled, true);
    await type(name, "Test");
    save.click();
    await wait(500);
    check("save", [Services.prefs.getStringPref(PREF + 1), row(1).label], ["socks5://127.0.0.1:4447", "Test"]);

    ({ proxy, save, type } = await edit());
    await type(proxy, "");
    save.click();
    await wait(500);
    check("empty removes the proxy", Services.prefs.prefHasUserValue(PREF + 1), false);

    ({ name, proxy, save, type } = await open(page.document.querySelector("#containers-add-button")));
    await type(name, "New");
    await type(proxy, "http://127.0.0.1:4444");
    save.click();
    await wait(500);
    const added = page.document.querySelector('#containers-list moz-box-item[label="New"]') ??
      [...page.document.querySelectorAll("#containers-list moz-box-item")].at(-1);
    const id = added.getAttribute("value");
    check("new container", [added.label, Services.prefs.getStringPref(PREF + id, "")], ["New", "http://127.0.0.1:4444"]);
    added.querySelector('[action="remove"]').click();
    await wait(500);
    check("removed container", [row(id), Services.prefs.prefHasUserValue(PREF + id)], [null, false]);

    const saveProxy = async (userContextId, text) => {
      const dialog = await open(row(userContextId).querySelector('[action="edit"]'));
      const shown = dialog.proxy.value;
      await dialog.type(dialog.proxy, text);
      dialog.save.click();
      await wait(500);
      return shown;
    };
    const logins = async () =>
      (await Services.logins.getAllLogins()).map(login => `${login.username}:${login.password}`).sort();
    const password = "p@ss:w\u00f6rt\u20ac";
    const encoded = encodeURIComponent(password);

    await saveProxy(1, `http://user:${encoded}@127.0.0.1:${port}/`);
    check("http login", await load(1), [`user:${password} GET ${site}`]);
    check("http tunnel login", (await load(1, "https://site.test/"))[0], `user:${password} CONNECT site.test:443`);
    await saveProxy(2, `http://other:secret@127.0.0.1:${port}`);
    check("two users, one proxy", [await load(1), await load(2)], [[`user:${password} GET ${site}`], [`other:secret GET ${site}`]]);
    check("logins", await logins(), ["other:secret", `user:${password}`]);
    check("dialog shows no password", await saveProxy(1, `http://user@127.0.0.1:${port}`), `http://user@127.0.0.1:${port}`);
    check("save without a password keeps it", await load(1), [`user:${password} GET ${site}`]);
    await saveProxy(1, `http://user:new@127.0.0.1:${port}`);
    check("new password", [await load(1), await logins()], [[`user:new GET ${site}`], ["other:secret", "user:new"]]);
    await saveProxy(1, `socks5://user:${encoded}@127.0.0.1:${port}`);
    check("socks5 login", await load(1), [`user:${password} socks5 site.test GET /`]);
    check("new proxy removes the old login", await logins(), ["other:secret", `user:${password}`]);
    await saveProxy(2, `socks5://user@127.0.0.1:${port}`);
    await saveProxy(1, "");
    check("login in use stays", [await load(1), await load(2)], [["GET /"], [`user:${password} socks5 site.test GET /`]]);
    Services.prefs.savePrefFile(null);
    const file = window.PathUtils.join(window.PathUtils.profileDir, "prefs.js");
    const text = await window.IOUtils.readUTF8(file);
    check("prefs.js has the user, no password", [text.includes("socks5://user@"), text.includes(encoded)], [true, false]);
    row(2).querySelector('[action="remove"]').click();
    await wait(500);
    check("removed container removes the login", [row(2), await logins()], [null, []]);
    await saveProxy(1, `socks4://user@127.0.0.1:${port}`);
    check("socks4 user", await load(1), ["user socks4 site.test GET /"]);
    server.close();
  }

  const observer = async window => {
    Services.obs.removeObserver(observer, "browser-delayed-startup-finished");
    await new Promise(done => window.setTimeout(done, 1500));
    try {
      await run(window);
    } catch (error) {
      report.push(`FAIL ${error}\n${error.stack}`);
    }
    await window.IOUtils.writeUTF8(Services.env.get("CONTAINER_PROXY_REPORT"), report.join("\n") + "\n");
    Services.startup.quit(Ci.nsIAppStartup.eForceQuit);
  };
  Services.obs.addObserver(observer, "browser-delayed-startup-finished");
}
