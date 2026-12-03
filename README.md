# IINA Multi-Track Audio Plugin

An [MPV version](https://github.com/Jacky161/mpv-multitrack-audio) is also available.

> [!NOTE]
> This plugin was developed using AI. It works for me, and I have made it public here in hopes it will be useful for others, as I could not really find any other plugins for this.

A plugin for [IINA](https://iina.io/) that plays one or more audio tracks together at the same time. Each selected track is mixed into the same stereo output, so you can listen to a recording's Desktop Audio and Microphone channels simultaneously instead of switching between them.

## How it works

The plugin uses mpv's [`--lavfi-complex`](https://mpv.io/manual/stable/#options-lavfi-complex) to decode every selected audio track at once and mix them with FFmpeg's [`amix`](https://ffmpeg.org/ffmpeg-filters.html#amix) filter. Each track is converted to stereo first, then a per-track `volume` filter applies the volume slider:

```
[aid1]aformat=channel_layouts=stereo,volume=1.0000[mix0];
[aid2]aformat=channel_layouts=stereo,volume=1.5000[mix1];
[mix0][mix1]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0[ao]
```

A volume value above `1.0000` amplifies the track, so the slider can boost a quiet track up to 300%. All selected tracks play together in both channels — there is no left/right channel separation. When mixing is off, the filter is cleared and normal single-track playback resumes.

Changing the selection mid-playback reloads the file at the current position so the filter is in place before audio starts, avoiding the audio decoder resync jump. Playback stays paused if it was paused before the reload.

## Installation

### Method 1: Download from releases

1. Download `MultiTrackAudio.iinaplgz` from the releases page
2. Open the `.iinaplgz` file with IINA
3. Restart IINA

### Method 2: From source

1. Clone or download this repository
2. Copy the `src` folder to the plugins directory as `MultiTrackAudio.iinaplugin`:
   ```
   cp -R src/ ~/Library/Application\ Support/com.colliderli.iina/plugins/MultiTrackAudio.iinaplugin
   ```
3. Restart IINA

## Usage

1. Open a video with one or more audio tracks in IINA
2. Open the **Multi-Track Audio** sidebar (View menu → right sidebar, or the "Show Multi-Track Audio" menu item added by the plugin)
3. Check the audio tracks you want to hear together
4. Adjust each track's volume with the slider, or type a percentage into the box next to it and press Enter or click away (0–300%); values above 100% amplify the track
5. Toggle **Mix audio tracks** on to play them together, or off to return to normal single-track playback

You can build a selection while mixing is off; it takes effect when you turn mixing on. The selection and volumes are remembered per file unless history saving is disabled in Preferences. The plugin menu also includes a checkable list of audio tracks and a `Ctrl+Shift+B` shortcut for toggling the mix.

Since selected tracks are summed and can be amplified up to 300%, loud tracks can clip when combined or boosted. Lower the volume of one or both tracks if the mix sounds distorted.

## Preferences

Access via **IINA → Preferences → Plugins → Multi-Track Audio**:

- **Auto-show sidebar for files with multiple audio tracks** — automatically reveal the Multi-Track Audio sidebar when a file with more than one audio track is opened
- **Save track selections and volumes for each file** — remember each file's selected tracks and per-track volumes. Disabling this stops both reading and writing saved history, without deleting existing entries.

## Saved history

By default, the plugin stores per-file selections and volumes in:

```
~/Library/Application Support/com.colliderli.iina/plugins/.data/com.multitrack-audio.iina-plugin/selections.json
```

The sidebar's **Clear Saved History** button removes all entries after a confirmation click. Clearing history does not change the currently playing mix.

## Development

The plugin is plain JavaScript — no build step. Edit the files in `src/` and copy or link them to the plugins directory to test:

```sh
npm run install-plugin
```

Or link the source directory for development:

```sh
/Applications/IINA.app/Contents/MacOS/iina-plugin link "$(pwd)/src"
```

Restart IINA after each change.

## Credits

- Originally built as a bilingual audio plugin by [Sergey Pashkevich](https://github.com/glechic)
- Built for [IINA](https://iina.io/) media player
- Uses mpv's [`lavfi-complex`](https://mpv.io/manual/stable/#options-lavfi-complex) and FFmpeg's [`amix`](https://ffmpeg.org/ffmpeg-filters.html#amix), [`aformat`](https://ffmpeg.org/ffmpeg-filters.html#aformat), and [`volume`](https://ffmpeg.org/ffmpeg-filters.html#volume) filters

## Related

- [IINA Plugin API Documentation](https://docs.iina.io/)
- [mpv Manual](https://mpv.io/manual/stable/)
- [FFmpeg Audio Filters](https://ffmpeg.org/ffmpeg-filters.html#Audio-Filters)
