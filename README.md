# Browser scripts

Scripts for the interface of Firefox and LibreWolf. Each script is one file and
operates without the others. No userscript loader. Tested on LibreWolf 162.

## [Tree Tabs](tree-tabs/README.md)

Trees and panels for the native vertical tabs:
`tree-tabs/tree-tabs.js`.

![Dragging Lobsters from Main to Unix preserves the nesting of suckless.org, Plan 9 and OpenBSD and shows the pins for Unix.](tree-tabs/tree-tabs.png)

## [Container Proxy](container-proxy/README.md)

One proxy for each container, set in its dialog:
`container-proxy/container-proxy.js`.

![The pencil of the i2p container opens its settings. The new Proxy field contains http://127.0.0.1:4444.](container-proxy/container-proxy.png)

## Install

The browser reads the scripts as part of its AutoConfig file. With Nix:

```nix
pkgs.librewolf.override (old: {
  extraAutoConfig = ''pref("general.config.sandbox_enabled", false);'';
  extraPrefsFiles = (old.extraPrefsFiles or [ ]) ++ [
    "${./tree-tabs/tree-tabs.js}"
    "${./container-proxy/container-proxy.js}"
  ];
  extraPrefs = ''lockPref("autoadmin.global_config_url", "");'';
})
```

Keep `old.extraPrefsFiles`: it contains the default configuration of LibreWolf.

The first preference turns off the AutoConfig sandbox. It does not change the
sandbox for web pages. AutoConfig code then has all the permissions of the
browser process. On LibreWolf, this includes `librewolf.overrides.cfg` in the
home directory, which other programs can write. The last preference stops
LibreWolf from using that file. If you use the file, move its contents into
`extraPrefs`.

Without Nix, append the scripts to the AutoConfig file in the program
directory, and set the sandbox preference in `defaults/pref/autoconfig.js`.

## Test

Build the browser with the test after its script in `extraPrefsFiles`, one test
at a time. Then run it with an empty profile. The test writes the report and
closes the browser. For `test/tree-tabs.js`, the preference
`sidebar.verticalTabs` must be true.

```sh
TREE_TABS_REPORT=/tmp/report xvfb-run librewolf --no-remote --profile "$(mktemp -d)"
CONTAINER_PROXY_REPORT=/tmp/report xvfb-run librewolf --no-remote --profile "$(mktemp -d)"
```
