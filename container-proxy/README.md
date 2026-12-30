# Container Proxy

One proxy for each container. The container dialog gets one more field.

![The pencil of the i2p container opens its settings. The new Proxy field contains http://127.0.0.1:4444.](container-proxy.png)

Open `about:preferences#containers`, select the pencil of a container, and write
the URL of the proxy. The proxy applies to the next request.

| URL                                   | Proxy                               |
| ------------------------------------- | ----------------------------------- |
| `http://127.0.0.1:4444`               | HTTP, default port 80               |
| `https://user:password@proxy.example` | HTTP through TLS, default port 443  |
| `socks4://user@127.0.0.1:1080`        | SOCKS 4a, default port 1080         |
| `socks5://user:password@[::1]:1080`   | SOCKS 5, default port 1080          |
| Empty                                 | The proxy settings of the browser   |

The user and the password are optional. SOCKS 4 has no password. If one of them
contains a special character, percent-encode it: `@` is `%40`. You cannot save
an incorrect URL.

## Password

1. Write the full URL in the dialog, for example
   `socks5://user:password@host:1080`, and select Save.
2. The script divides it. The preference gets `socks5://user@host:1080`. Login
   Manager gets the password, encrypted.
3. For each request of the container, the script finds the password for that URL
   and logs in to the proxy.

The dialog then shows the URL without the password.

| Change                             | Result                                      |
| ---------------------------------- | ------------------------------------------- |
| Save the URL without the password  | The saved password stays                    |
| Write the URL with a new password  | The new password replaces the old one       |
| Change a different part of the URL | The old password is removed. Write it again |
| Remove the URL or the container    | The password is removed                     |

If a different container uses the same URL, the password stays. If the URL has no
user, there is no login.

The key for the encryption is in the same profile. To protect the key, set a
primary password. The browser then asks for it before the first request that needs
a proxy password. If you cancel, the request fails.

## Function

- The proxy resolves the host names. The browser sends no DNS request for them.
- If the proxy does not answer, the request fails. There is no direct connection.
- `localhost`, `127.0.0.0/8` and `::1` do not use the proxy.
- The proxy of the container has priority over the proxy of an extension.
- WebRTC can send UDP without a proxy. To prevent this, LibreWolf sets
  `media.peerconnection.ice.proxy_only_if_behind_proxy` to true. In Firefox,
  set it yourself.

## Storage

The preference `privacy.userContext.proxy.N` contains the URL for container
number N, without the password. You can also set it in `user.js` or with Nix. If
the URL there is incorrect or contains a password, all requests of the container
fail.

## Design

The script registers one `nsIProtocolProxyChannelFilter`. For each request, it
reads the preference and the login and makes the proxy from them, so there is no
second copy of the settings. The dialog and the filter use the same parser. The
login has the URL as its realm.

The script does not use the proxy login dialog of the browser. That dialog cannot
keep two users for one proxy, and LibreWolf does not save passwords from it.

The idea is from
[firefox-container-proxy](https://github.com/bekh6ex/firefox-container-proxy).
That extension keeps a list of proxies and has its own settings page.
