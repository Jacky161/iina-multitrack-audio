# IINA Multi-Track Audio Plugin — Investigation Notes

Key findings from building the plugin. Focused on what works and what doesn't.

## Plugin structure

```
src/
├── Info.json          # Plugin metadata (name, identifier, permissions, etc.)
├── main.js            # Main entry — has access to mpv/sidebar/menu/event
├── preferences.html   # Settings UI (uses data-pref-key attributes)
└── sidebar.html       # Sidebar panel
```

No `global.js` — sidebar is only available in the main entry.

## IINA Plugin API

### `mpv`

| Method | Purpose |
|---|---|
| `mpv.set(name, value)` | Set a property |
| `mpv.getString(name)` | Read as string |
| `mpv.getNumber(name)` | Read as number |
| `mpv.getFlag(name)` | Read as boolean |
| `mpv.getNative(name)` | Read as JS object (lists, dicts) |
| `mpv.command(name, [args])` | Run a command (args is an **array**) |
| `mpv.addHook(name, priority, cb)` | Register an mpv hook |

**`mpv.setProperty` / `mpv.getProperty` do not exist.** Use `mpv.set` / `mpv.getString` / `mpv.getNative`.

### `core`

- `core.audio.tracks` — can be empty on `file-loaded`; fall back to `mpv.getNative('track-list')` filtered by `type === 'audio'`
- `core.audio.id = N` — switch track

### `sidebar`

- `sidebar.loadFile('sidebar.html')`, `sidebar.show()`, `sidebar.postMessage(name, data)`, `sidebar.onMessage(name, cb)`
- Inside sidebar HTML: `iina.postMessage(name, data)` / `iina.onMessage(name, cb)`
- Register `sidebar.onMessage` handlers **once** (on `iina.window-loaded`), not on every `file-loaded`

### `event`

- `event.on('iina.window-loaded', cb)` — load sidebar, register handlers
- `event.on('mpv.file-loaded', cb)` — enumerate tracks, notify sidebar

### `preferences`

- `preferences.get('key')` — read stored preference
- Bound to HTML inputs via `data-pref-key="name"` and `data-type="bool"` for checkboxes. IINA persists automatically.

## `lavfi-complex` filter

[`--lavfi-complex`](https://mpv.io/manual/stable/#options-lavfi-complex) lets one filter graph take input from multiple audio tracks. Labels `aidN` select track N, `ao` is the audio output. Referencing `[aid1]` and `[aid2]` forces mpv to decode both simultaneously.

### What works

```
[aid1]aformat=channel_layouts=stereo,volume=1.0000[mix0];
[aid2]aformat=channel_layouts=stereo,volume=1.5000[mix1];
[mix0][mix1]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0[ao]
```

- Force each input to stereo with `aformat` so mono, stereo, and surround tracks all negotiate cleanly.
- `amix` sums every selected track into the same stereo output; there is no channel separation.
- The `volume` filter accepts values above 1.0, which amplifies a track. The plugin clamps values to `0..3` and the sidebar exposes that as a 0–300% slider.
- `normalize=0` keeps the per-track volume levels (and the volume sliders) meaningful. `amix` defaults to normalizing each input by the input count, which would make the mix quieter each time a track is added.
- `duration=longest` keeps the remaining tracks playing if one ends; `dropout_transition=0` avoids a volume ramp when that happens.
- With a single selected track, use a direct chain ending in `[ao]` instead of `amix`.
- FFmpeg auto-inserts resampling/conversion between filters, so tracks with different sample rates, layouts, and sample formats can be mixed.

### Track selection

- Setting `lavfi-complex` while a normal `aid` is active causes mpv to rewrite the graph labels. Fix: set `mpv.set('aid', 'no')` so `lavfi-complex` owns track selection.
- On disable: clear the filter with `mpv.set('lavfi-complex', '')` and restore the previously active track with `mpv.set('aid', savedAid)`. Fall back to `auto` if the saved track no longer exists.

### Mid-playback changes

Setting `lavfi-complex` mid-playback causes a 2-10s forward jump (audio decoder resync). Fix: reload the file via `mpv.command('loadfile', [path, 'replace'])` — the `on_load` hook applies the filter before audio starts, eliminating the jump. Seek back to the saved position after reload, and restore the paused state if needed.

### Per-file persistence

Selections and per-track volumes (stored as multipliers from 0 to 3) are saved to `@data/selections.json` keyed by the file path. For this plugin, `@data` resolves to `~/Library/Application Support/com.colliderli.iina/plugins/.data/com.multitrack-audio.iina-plugin/`. The graph is rebuilt from the saved state in the `on_load` hook so a remembered mix starts without a silence gap.

- The `save_sessions` preference gates both reading and writing history.
- The sidebar's **Clear Saved History** button writes an empty `{}` object to the selections file.
- History is keyed by the media file's absolute path, so renaming or moving a file starts a fresh entry.

## Sidebar styling (from opensub plugin)

- `color-scheme: light dark`, `background: none`, system font, 13px
- `@media (prefers-color-scheme: dark)` for color overrides

## Resources

- [IINA Plugin API](https://docs.iina.io/)
- [mpv — lavfi-complex](https://mpv.io/manual/stable/#options-lavfi-complex)
- [IINA opensub plugin](https://github.com/iina/plugin-opensub)
- [IINA online-media plugin](https://github.com/iina/plugin-online-media)
