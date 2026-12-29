# REL-0.24.1 — Android startup crash (2026-12-29)

Tag `v0.24.1` on `cb61904e`. CI 52513765525 and release run 52515659929 green in every job.

- **Cause:** `PictureInPictureManager` in expo-libvlc-player had `private val fragmentActivity = activity as? FragmentActivity`,
  created in the module's `OnCreate`. JavaScript starts in the activity's `onCreate`, React Native sets the current activity
  in `onResume`; a faster bundle start threw `MissingActivity` before the runtime was ready, which is fatal. Known since R1.
- **Fix:** a getter (patch `expo-libvlc-player+57.0.54`). No other module reads the activity while loading.
- **Cold starts, TV emulator (API 34):** same build without the fix 7/15 and 11/15 crashes, with it 0/60. Published APK 0/50,
  installed over 0.24.0 0/5. Playback with the native player and VLC checked. Not checked on a phone or the box.
- APK versionCode 24001, 135,610,660 bytes, SHA-256 `10fda8be…`, signer `8faf77c4…`. OTA from the tag: iOS group fb654d67
  (runtime `3092b7e5…`), Android group 350318c4 (runtime `77c92502…`). IPA 0.24.1 (10) in the AltStore source.
