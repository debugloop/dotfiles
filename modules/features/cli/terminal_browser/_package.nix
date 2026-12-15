{
  lib,
  stdenv,
  fetchurl,
  autoPatchelfHook,
  makeWrapper,
  jq,
  runtimeShell,
  wrapGAppsHook3,
  alsa-lib,
  at-spi2-atk,
  cairo,
  cups,
  dbus,
  expat,
  glib,
  gtk3,
  gsettings-desktop-schemas,
  libdrm,
  libgbm,
  libGL,
  libpulseaudio,
  libsecret,
  libx11,
  libxcb,
  libxcomposite,
  libxdamage,
  libxext,
  libxfixes,
  libxkbcommon,
  libxrandr,
  libxshmfence,
  nspr,
  nss,
  pango,
  systemd,
  vulkan-loader,
}: let
  runtimeLibraries = [
    libdrm
    libgbm
    libGL
    libpulseaudio
    libsecret
    libxshmfence
    vulkan-loader
  ];
in
  stdenv.mkDerivation (finalAttrs: {
    pname = "terminal-browser";
    version = "0.13.4";

    src = fetchurl {
      url = "https://terminal-browser.sh/install/dl/stable/v${finalAttrs.version}/terminal-browser-linux-x64.tar.gz";
      hash = "sha256-YnfaqrqxZxGrPxlhzf+tnvrF5wrFXVB24shkltZJ06Q=";
    };

    nativeBuildInputs = [autoPatchelfHook makeWrapper wrapGAppsHook3];
    buildInputs = [
      alsa-lib
      at-spi2-atk
      cairo
      cups
      dbus
      expat
      glib
      gtk3
      gsettings-desktop-schemas
      libgbm
      libx11
      libxcb
      libxcomposite
      libxdamage
      libxext
      libxfixes
      libxkbcommon
      libxrandr
      nspr
      nss
      pango
      stdenv.cc.cc.lib
      systemd
    ];
    runtimeDependencies = map lib.getLib runtimeLibraries;

    dontBuild = true;
    dontStrip = true;
    dontWrapGApps = true;

    postPatch = ''
      # Keep profiles and state across Nix store path changes.
      substituteInPlace cli/dist/main.js browser/dist/main.js \
        --replace-fail 'var APP_DIR_NAME = `terminal-browser''${INSTALL_ROOT.dev ? "-dev" : ""}-''${suffix}`;' \
          'var APP_DIR_NAME = "terminal-browser";'

      # Nix owns updates. Setup must not change managed configuration on first use.
      substituteInPlace cli/dist/main.js \
        --replace-fail 'if (command === "upgrade") return upgradeCommand2();' \
          'if (command === "upgrade") { process.stderr.write("Update terminal-browser through Nix.\n"); return 1; }' \
        --replace-fail 'if (command !== "setup") ensureSetup();' ""
    '';

    installPhase = ''
      runHook preInstall
      mkdir -p "$out/lib/terminal-browser" "$out/bin"
      cp -r . "$out/lib/terminal-browser/"
      substitute ${./new-tab-guard.sh} "$out/bin/terminal-browser" \
        --subst-var-by shell ${runtimeShell} \
        --subst-var-by real "$out/lib/terminal-browser/bin/terminal-browser" \
        --subst-var-by jq ${lib.getExe jq}
      chmod +x "$out/bin/terminal-browser"

      rm "$out/lib/terminal-browser/electron/libvulkan.so.1"
      ln -s ${lib.getLib vulkan-loader}/lib/libvulkan.so.1 \
        "$out/lib/terminal-browser/electron/libvulkan.so.1"
      runHook postInstall
    '';

    preFixup = ''
      wrapProgram "$out/lib/terminal-browser/bin/terminal-browser" \
        "''${gappsWrapperArgs[@]}" \
        --set-default TERMINAL_BROWSER_NO_TELEMETRY 1
    '';

    meta = {
      description = "Chromium browser with graphics inside a terminal";
      homepage = "https://github.com/zenbu-labs/terminal-browser";
      license = lib.licenses.mit;
      sourceProvenance = [lib.sourceTypes.binaryNativeCode];
      platforms = ["x86_64-linux"];
      mainProgram = "terminal-browser";
    };
  })
