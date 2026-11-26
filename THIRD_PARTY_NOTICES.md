# Third-party components

The portable package includes Python, Flask and dependencies, curl_cffi, cryptography, Waitress, pystray, Pillow, Node.js, and Playwright Core. No browser is bundled. The UI opens in the user's default browser; the activity component uses an already-installed Chrome or Edge with an isolated session.

Component license texts are preserved in `_internal/third-party-notices` and `_internal/recharge/node_modules/playwright-core/LICENSE`. Python license text is included with the runtime notices.

- Python: https://www.python.org/psf/license/
- PyInstaller (bootloader exception): https://pyinstaller.org/en/stable/license.html
- Node.js: https://github.com/nodejs/node/blob/main/LICENSE
- Playwright Core: https://github.com/microsoft/playwright/blob/main/LICENSE
- Lucide navigation icons (ISC, with Feather portions under MIT): https://github.com/lucide-icons/lucide. The bundled license is in `static/licenses/lucide.txt`.
- imageio-ffmpeg (BSD-2-Clause): https://github.com/imageio/imageio-ffmpeg. Its license is collected with the Python distribution notices. The Windows FFmpeg subprocess used for sign-in media playback is a separate Gyan essentials build, licensed under GPLv3 or later. The full license is in `static/licenses/ffmpeg-gpl-3.0.txt`; its build configuration is available through `ffmpeg -version`. Upstream source and build information: https://ffmpeg.org/download.html and https://www.gyan.dev/ffmpeg/builds/. The Android client uses the system MediaPlayer instead.

Build-time versions, download locations, and SHA-256 checksums of the bundled external runtimes are recorded in `build_tools/runtime-lock.json` in the source repository. The release archive checksum is supplied separately as `SHA256SUMS.txt`.

The Android build uses Chaquopy (MIT), OkHttp and Okio (Apache-2.0), Kotlin standard library (Apache-2.0), HTTPX and its dependencies, and Android-compatible Python wheels. It uses Android's installed System WebView rather than bundling a browser. Android component notices are included in the APK assets under `third-party-notices` and Python distribution metadata.

- Chaquopy: https://github.com/chaquo/chaquopy/blob/master/LICENSE.txt
- OkHttp: https://github.com/square/okhttp/blob/master/LICENSE.txt
- HTTPX: https://github.com/encode/httpx/blob/master/LICENSE.md
- OpenCV (Apache-2.0): https://github.com/opencv/opencv/blob/4.12.0/LICENSE. Android uses the packaged native image primitives from Python; Windows includes opencv-python and NumPy with their distribution licenses.
