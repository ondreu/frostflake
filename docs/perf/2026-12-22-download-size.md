# Smaller downloads

December 22, 2026. Measured on GitHub runners from `main` `a34129d`, before and
after the change on the same base. MB is 1,000,000 bytes. Nothing was published.

## Result

| Platform | Download | Installed | Cold start | Build |
| --- | --- | --- | --- | --- |
| Linux AppImage | 115.0 → 102.7 MB | same file | 2.20 → 2.00 s | 11.4 → 16.1 min |
| Linux `.deb` | 40.3 → 31.5 MB | 122.0 → 67.6 MB (program) | 1.67 → 1.59 s | same build |
| Windows installer | 23.4 → 22.3 MB | 81.5 → 75.9 MB | **not measured yet** | 20.2 → 24.5 min |
| Android aarch64 | 109.9 → 29.7 MB | 109.9 → 89.2 MB | no phone here | 14.9 → 16.4 min |
| Android x86_64 | 113.7 → 32.3 MB | 112.7 → 102.1 MB | 2.62 → 2.64 s | 10.0 → 10.4 min |
| Web | 11.3 → 10.0 MB (zip) | 30.3 → 27.6 MB | 0.37 → 0.37 s | 106 → 133 s |

- Cold start is the median time to the welcome screen with the disk cache
  dropped: 12 starts per Linux build under Xvfb, 18 per APK on an API 34
  emulator, 3 first visits over 10 Mbit/s for the web. Differences of about
  0.2 s are within the spread. An emulator is not a phone.
- The Android rows are two builds with the final compiler settings and
  packaging, stripped by the compiler. Installed is the APK plus the library
  Android unpacks; the aarch64 figure is computed.
- Build times are without a cache, one build each. The nightly is slower still,
  because it also writes line tables: its build step took 24 minutes on Linux
  and 39 on Windows, against 9 and 22 for the cached nightly before.
- The Windows installed size is without the web trims below.

## Still to verify

- **Windows cold start.** The first probes took a blank window for the app, and
  later ones often never saw the welcome screen, with the old build as with the
  new. No number from them is used here.
- **The nightly's Android packages.** Test runs packed the library with its
  symbols (84.7 MB) and the size limit stopped them. The fix in
  `scripts/android_packaging.sh` has not been through a build.

## What was chosen

**Compiler settings.** Fat link-time optimization, one codegen unit, no
symbols; `opt-level` and unwinding panics are unchanged. The Linux program is
76.4 MB with thin and 68.8 MB with fat optimization, at the same build time.
The WebAssembly files are byte for byte the same.

**APK library, compressed.** aarch64:

| | Download | Installed | Cold start (x86_64) |
| --- | ---: | ---: | ---: |
| Before | 109.9 MB | 109.9 MB | 2.62 s |
| Uncompressed | 61.2 MB | 61.2 MB | 2.60 s |
| Compressed | 29.7 MB | 89.2 MB | 2.64 s |

Compressed halves the download at the same start, and still takes less room
than before.

**AppImage.** 378 MB of files when unpacked: the program, WebKitGTK (95 MB),
its JavaScript engine (33 MB), ICU data (31 MB) and GTK. The app needs these.
Only `girepository-1.0` (2.6 MB) went: it describes the libraries to Python and
JavaScript programs, and nothing in the package can read it. Image loaders,
input methods and TLS modules stay, because GTK loads them by name at run time.
Repacking the same AppImage (108.6 MB) with zstd 22:

| Block | Size | Cold start |
| --- | ---: | ---: |
| 128K | 107.1 MB | 2.10 s |
| 256K (chosen) | 103.9 MB | 2.00 s |
| 1M | 98.5 MB | 2.38 s |

**Dependencies.** Nothing was removed. Most duplicate versions come from
upstream crates (tract, iroh, tauri). The duplicate cryptography crates and the
second TLS library (aws-lc, 1.3 MB of code, used by server sync) are a security
change, not a size change. The largest crate is tract, 9.9 MB of code, which
runs the local search model.

**Web.** `packages/ui/build/trim-assets.ts` leaves out Excalidraw's
translations (the app sets no language, so it always shows English), the code grammars the app never offers
and the old font formats next to `woff2`. The offline copy starts after the
first screen instead of competing with it: 11.8 → 10.6 MB in total. Creating
the first notebook over 10 Mbit/s took 2.65 s before and 2.32 s after. An
offline copy cut off half-way is now finished on the next visit; before, its
empty cache counted as done.
