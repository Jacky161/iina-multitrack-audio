const { core, mpv, sidebar, menu, event, preferences, file, console } = iina;

// ─── State ──────────────────────────────────────────────────────────────────

const MAX_TRACK_VOLUME = 3;

const state = {
  tracks: [],
  trackIds: [],      // Audio track ids selected for playback
  volumes: {},       // Track id -> volume multiplier (0..3)
  enabled: false,
  savedAid: null,    // Track to restore when mixing is turned off
  reloading: false,
  loadedByHook: false,
  pendingSeek: null,
  pendingPause: false,
};

// ─── Persistence ────────────────────────────────────────────────────────────

const SELECTIONS_FILE = '@data/selections.json';

function sessionSavingEnabled() {
  return preferences.get('save_sessions') !== false;
}

function loadAll() {
  try {
    return file.exists(SELECTIONS_FILE) ? JSON.parse(file.read(SELECTIONS_FILE) || '{}') : {};
  } catch (e) {
    console.log('Failed reading selections:', e);
    return {};
  }
}

function saveSelection(path, selection) {
  if (!path) return;
  const all = loadAll();
  all[path] = selection;
  try { file.write(SELECTIONS_FILE, JSON.stringify(all)); }
  catch (e) { console.log('Failed writing selections:', e); }
}

function loadSelection(path) {
  if (!path || !sessionSavingEnabled()) return null;
  return normalizeSelection(loadAll()[path] || null);
}

function clearHistory() {
  try {
    file.write(SELECTIONS_FILE, '{}');
    console.log('Cleared saved history');
    return true;
  } catch (e) {
    console.log('Failed clearing saved history:', e);
    return false;
  }
}

function clampVolume(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.min(MAX_TRACK_VOLUME, n)) : 1;
}

// Accept both the current save format and the old left/right channel format.
function normalizeSelection(saved) {
  if (!saved || typeof saved !== 'object') return null;

  const trackIds = [];
  const volumes = {};

  const addTrack = (value, volume) => {
    if (value === null || value === undefined || value === '') return;
    const id = Number(value);
    if (!Number.isFinite(id) || id <= 0) return;
    if (!trackIds.includes(id)) trackIds.push(id);
    if (volume !== undefined) volumes[id] = clampVolume(volume);
  };

  if (Array.isArray(saved.trackIds)) {
    saved.trackIds.forEach((id) => addTrack(id));
  } else {
    // Migrate a selection saved by the old bilingual (left/right) version.
    addTrack(saved.leftId, saved.vol1);
    addTrack(saved.rightId, saved.vol2);
  }

  if (saved.volumes && typeof saved.volumes === 'object') {
    Object.keys(saved.volumes).forEach((key) => {
      const id = Number(key);
      if (Number.isFinite(id) && id > 0) volumes[id] = clampVolume(saved.volumes[key]);
    });
  }

  const enabled = !!saved.enabled && trackIds.length > 0;

  return {
    enabled,
    trackIds,
    volumes,
    savedAid: enabled && saved.savedAid !== undefined ? saved.savedAid : null,
  };
}

function persistCurrent() {
  if (!sessionSavingEnabled()) return;

  saveSelection(mpv.getString('path'), {
    enabled: state.enabled,
    trackIds: state.trackIds.slice(),
    volumes: state.volumes,
    savedAid: state.savedAid,
  });
}

// ─── Filter ─────────────────────────────────────────────────────────────────

function inputChain(id, label, volume) {
  return '[aid' + id + ']aformat=channel_layouts=stereo,volume=' +
    clampVolume(volume).toFixed(4) + '[' + label + ']';
}

// Mix every selected track together into a single stereo output. Unlike the
// old bilingual graph, tracks keep their stereo layout and are summed with
// amix instead of being split into separate channels.
function buildFilter(trackIds, volumes) {
  if (trackIds.length === 0) return '';
  if (trackIds.length === 1) {
    return inputChain(trackIds[0], 'ao', volumes[trackIds[0]]);
  }

  const chains = trackIds.map((id, i) => inputChain(id, 'mix' + i, volumes[id]));
  const inputs = trackIds.map((_, i) => '[mix' + i + ']').join('');
  return chains.join(';') + ';' + inputs +
    'amix=inputs=' + trackIds.length +
    ':duration=longest:dropout_transition=0:normalize=0[ao]';
}

function applyFilter() {
  if (state.trackIds.length === 0) return;
  mpv.set('lavfi-complex', buildFilter(state.trackIds, state.volumes));
  mpv.set('aid', 'no');
}

function clearFilter() {
  mpv.set('lavfi-complex', '');

  if (state.savedAid !== null && state.savedAid !== undefined) {
    const saved = String(state.savedAid);
    const valid = saved === 'auto' ||
      state.tracks.some((t) => String(t.id) === saved);
    mpv.set('aid', valid ? saved : 'auto');
  } else if (mpv.getString('aid') === 'no') {
    mpv.set('aid', 'auto');
  }
  state.savedAid = null;
}

// ─── Mixing on/off ──────────────────────────────────────────────────────────

function sanitizeTrackIds(ids) {
  const available = new Set(state.tracks.map((t) => Number(t.id)));
  const selected = new Set();

  (Array.isArray(ids) ? ids : []).forEach((value) => {
    const id = Number(value);
    if (Number.isFinite(id) && available.has(id)) selected.add(id);
  });

  // Keep the track order shown in the sidebar / menu.
  return state.tracks.map((t) => Number(t.id)).filter((id) => selected.has(id));
}

function sanitizeVolumes(volumes) {
  const result = {};
  if (!volumes || typeof volumes !== 'object') return result;

  Object.keys(volumes).forEach((key) => {
    const id = Number(key);
    if (Number.isFinite(id) && id > 0) result[id] = clampVolume(volumes[key]);
  });
  return result;
}

function defaultTrackIds() {
  if (state.tracks.length === 0) return [];

  const active = Number(mpv.getString('aid'));
  if (Number.isFinite(active) && state.tracks.some((t) => Number(t.id) === active)) {
    return [active];
  }
  return [Number(state.tracks[0].id)];
}

function activateMix(trackIds, volumes) {
  const ids = sanitizeTrackIds(trackIds);
  if (ids.length === 0) {
    deactivateMix();
    return;
  }

  if (state.savedAid === null) {
    const aid = mpv.getString('aid');
    state.savedAid = aid && aid !== 'no' ? aid : null;
  }

  state.trackIds = ids;
  state.volumes = sanitizeVolumes(volumes);
  state.enabled = true;

  // Persist first: the reload below reads this file from the on_load hook.
  persistCurrent();

  // Mid-playback: reload so the filter is in place before audio starts,
  // avoiding the decoder resync jump caused by changing lavfi-complex.
  const pos = mpv.getNumber('time-pos');
  const path = mpv.getString('path');
  if (Number.isFinite(pos) && pos > 0 && path && !state.reloading) {
    console.log('Mid-playback reload for audio mix at pos=' + pos);
    state.reloading = true;
    state.pendingSeek = pos;
    state.pendingPause = !!mpv.getFlag('pause');
    mpv.command('loadfile', [path, 'replace']);
  } else {
    applyFilter();
  }

  refreshMenu();
}

function deactivateMix() {
  console.log('Disable audio mixing');
  clearFilter();
  state.enabled = false;
  persistCurrent();
  refreshMenu();
}

function toggleMix() {
  if (state.tracks.length === 0) return;

  if (state.enabled) {
    deactivateMix();
  } else {
    const ids = state.trackIds.length > 0 ? state.trackIds : defaultTrackIds();
    if (ids.length === 0) return;
    activateMix(ids, state.volumes);
  }
  notifySidebar();
}

function toggleTrackSelection(id) {
  const numericId = Number(id);
  if (!Number.isFinite(numericId)) return;

  const ids = state.trackIds.slice();
  const index = ids.indexOf(numericId);
  if (index >= 0) {
    ids.splice(index, 1);
  } else {
    ids.push(numericId);
  }

  state.trackIds = sanitizeTrackIds(ids);

  if (state.enabled) {
    if (state.trackIds.length === 0) {
      deactivateMix();
    } else {
      activateMix(state.trackIds, state.volumes);
    }
  } else {
    persistCurrent();
    refreshMenu();
  }
  notifySidebar();
}

// Update the saved track selection while mixing stays off.
function updateMixSelection(trackIds, volumes) {
  state.trackIds = sanitizeTrackIds(trackIds);
  state.volumes = sanitizeVolumes(volumes);
  persistCurrent();
  refreshMenu();
  notifySidebar();
}

// ─── Sidebar sync ───────────────────────────────────────────────────────────

function notifySidebar() {
  sidebar.postMessage('mix-state', {
    enabled: state.enabled,
    trackIds: state.trackIds,
    volumes: state.volumes,
    saveSessions: sessionSavingEnabled(),
  });
}

// ─── Menu ───────────────────────────────────────────────────────────────────

const toggleMenu = menu.item('Toggle Audio Mixing', toggleMix, { keyBinding: 'Ctrl+Shift+B' });

function trackLabel(track, index) {
  const title = track.title || track.lang || ('Track ' + (index + 1));
  const details = [];
  if (track.title && track.lang && track.lang !== 'und') details.push(track.lang);
  if (track.codec) details.push(String(track.codec).toUpperCase());
  return details.length > 0 ? title + ' (' + details.join(', ') + ')' : title;
}

function buildMenu() {
  menu.removeAllItems();
  menu.addItem(toggleMenu);
  menu.addItem(menu.item('Show Multi-Track Audio', () => sidebar.show()));

  const tracksMenu = menu.item('Audio Tracks', null, { enabled: state.tracks.length > 0 });
  state.tracks.forEach((t, index) => {
    const id = Number(t.id);
    tracksMenu.addSubMenuItem(menu.item(trackLabel(t, index), () => {
      toggleTrackSelection(id);
    }, { selected: state.trackIds.includes(id) }));
  });

  menu.addItem(tracksMenu);
  menu.forceUpdate();
}

function refreshMenu() {
  toggleMenu.selected = state.enabled;
  toggleMenu.enabled = state.tracks.length > 0;
  buildMenu();
}

// ─── Track detection ────────────────────────────────────────────────────────

function getAudioTracks() {
  let tracks = core.audio?.tracks || [];
  if (tracks.length === 0) {
    const trackList = mpv.getNative('track-list');
    if (trackList) tracks = trackList.filter(t => t.type === 'audio');
  }
  return tracks;
}

// ─── Hooks & events ─────────────────────────────────────────────────────────

// Restore the saved selection for a path and apply the filter if it was on.
// Used by on_load (before playback starts) and by the file-loaded fallback.
function restoreSavedState(path) {
  const saved = loadSelection(path);
  console.log('Restore saved state: ' + (saved ? 'saved=' + JSON.stringify(saved) : 'no saved state'));

  const wasEnabled = state.enabled;

  if (saved) {
    state.trackIds = saved.trackIds;
    state.volumes = saved.volumes;
    state.savedAid = saved.savedAid;
    state.enabled = saved.enabled;

    if (state.enabled) {
      applyFilter();
      console.log('Audio mixing enabled from saved state');
    } else if (wasEnabled) {
      mpv.set('lavfi-complex', '');
      mpv.set('aid', 'auto');
    }
  } else {
    state.trackIds = [];
    state.volumes = {};
    state.savedAid = null;
    state.enabled = false;
    if (wasEnabled) {
      mpv.set('lavfi-complex', '');
      mpv.set('aid', 'auto');
    }
  }

  return saved;
}

// Apply a saved mix before playback starts (no silence gap / resync jump).
mpv.addHook('on_load', 50, (next) => {
  try {
    restoreSavedState(mpv.getString('path'));
    state.loadedByHook = true;
  } catch (e) {
    console.log('on_load hook error:', e);
    state.enabled = false;
    state.loadedByHook = false;
  }
  state.reloading = false;
  next();
});

event.on('mpv.file-loaded', () => {
  console.log('File loaded');
  state.reloading = false;

  // The on_load hook normally restores state before playback starts. If it
  // did not run (for example during plugin startup), restore it here instead.
  if (!state.loadedByHook) {
    console.log('on_load hook did not run; restoring saved state from file-loaded');
    try {
      restoreSavedState(mpv.getString('path'));
    } catch (e) {
      console.log('file-loaded restore error:', e);
    }
  }
  state.loadedByHook = false;

  if (state.pendingSeek !== null) {
    const seekTo = state.pendingSeek;
    const shouldPause = state.pendingPause;
    state.pendingSeek = null;
    state.pendingPause = false;
    try { mpv.command('seek', [String(seekTo), 'absolute', 'exact']); } catch {}
    if (shouldPause) {
      try { mpv.set('pause', true); } catch {}
    }
  }

  state.tracks = getAudioTracks();
  console.log('Audio tracks: ' + state.tracks.length);

  const available = new Set(state.tracks.map((t) => Number(t.id)));
  const validIds = state.trackIds.map(Number).filter((id) => available.has(id));
  const selectionChanged = validIds.length !== state.trackIds.length;

  if (state.enabled && validIds.length === 0) {
    console.log('Selected audio tracks are no longer available, disabling mix');
    clearFilter();
    state.enabled = false;
  } else if (state.enabled && selectionChanged) {
    state.trackIds = validIds;
    applyFilter();
  }

  if (selectionChanged) {
    state.trackIds = validIds;
    persistCurrent();
  }

  if (state.trackIds.length === 0 && state.tracks.length > 0) {
    state.trackIds = defaultTrackIds();
  }

  sidebar.postMessage('tracks-loaded', { tracks: state.tracks });
  notifySidebar();
  if (state.tracks.length > 1 && preferences.get('auto_show')) sidebar.show();
  refreshMenu();
});

event.on('iina.window-loaded', () => {
  console.log('Window loaded');
  sidebar.loadFile('sidebar.html');

  sidebar.onMessage('apply-mix', (data) => {
    try {
      if (data && data.enabled) {
        let ids = sanitizeTrackIds(data.trackIds);
        if (ids.length === 0) ids = defaultTrackIds();
        if (ids.length === 0) throw new Error('No audio track selected');

        activateMix(ids, data.volumes);
        notifySidebar();
        sidebar.postMessage('mix-result', { success: true, message: 'Audio mixing on' });
      } else {
        const ids = sanitizeTrackIds(data ? data.trackIds : []);
        const volumes = data ? data.volumes : {};

        if (state.enabled) {
          state.trackIds = ids;
          state.volumes = sanitizeVolumes(volumes);
          deactivateMix();
          notifySidebar();
        } else {
          updateMixSelection(ids, volumes);
        }
        sidebar.postMessage('mix-result', { success: true, message: 'Audio mixing off' });
      }
    } catch (e) {
      console.log('apply-mix error:', e);
      sidebar.postMessage('mix-result', { success: false, message: 'Error: ' + e });
    }
  });

  sidebar.onMessage('clear-history', () => {
    const success = clearHistory();
    sidebar.postMessage('history-cleared', { success });
  });

  sidebar.onMessage('sidebar-ready', () => {
    sidebar.postMessage('tracks-loaded', { tracks: state.tracks });
    notifySidebar();
  });
});
