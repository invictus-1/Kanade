/* @ds-bundle: {"format":4,"namespace":"Kanade","components":[{"name":"Icon"},{"name":"Button"},{"name":"IconButton"},{"name":"SegmentedControl"},{"name":"Slider"},{"name":"Toggle"},{"name":"Tag"},{"name":"SearchField"},{"name":"NavRail"},{"name":"DifficultyMeter"},{"name":"SongCard"},{"name":"SongRow"},{"name":"Keyboard"},{"name":"KeyEffects"},{"name":"NoteHighway"},{"name":"TransportBar"},{"name":"ScoreHUD"},{"name":"ThemeCard"},{"name":"InstallerPanel"},{"name":"Toast"}]} */
(function () {
  var React = window.React;
  var h = React.createElement, useState = React.useState, useEffect = React.useEffect, useRef = React.useRef;

  function cx() { var o = []; for (var i = 0; i < arguments.length; i++) if (arguments[i]) o.push(arguments[i]); return o.join(' '); }
  function omit(p, keys) { var o = {}; for (var k in p) if (keys.indexOf(k) < 0) o[k] = p[k]; return o; }
  function reduced() { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }
  function fmt(s) { s = Math.max(0, Math.round(s)); var m = Math.floor(s / 60), r = s % 60; return m + ':' + (r < 10 ? '0' : '') + r; }
  var NAMES = ['C', 'C\u266f', 'D', 'E\u266d', 'E', 'F', 'F\u266f', 'G', 'A\u266d', 'A', 'B\u266d', 'B'];
  function noteName(m, short) { return NAMES[m % 12] + (short ? '' : (Math.floor(m / 12) - 1)); }
  function hash(str) { var x = 2166136261; for (var i = 0; i < str.length; i++) { x ^= str.charCodeAt(i); x = Math.imul(x, 16777619); } return x >>> 0; }
  function rng(seed) { var s = seed || 1; return function () { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }

  /* ---------- Icon ---------- */
  var ICONS = {
    play: 'M8 5.5v13l10.5-6.5z',
    pause: 'M8.5 5v14M15.5 5v14',
    stop: 'M7 7h10v10H7z',
    'skip-back': 'M18 6l-8 6 8 6zM6 6v12',
    'skip-forward': 'M6 6l8 6-8 6zM18 6v12',
    loop: 'M17 2.5l3 3-3 3M4 11.5v-2a4 4 0 0 1 4-4h12M7 21.5l-3-3 3-3M20 12.5v2a4 4 0 0 1-4 4H4',
    metronome: 'M9.5 3h5l4 18h-13zM12 16l5-10M6.6 16h10.8',
    hourglass: 'M7 3h10M7 21h10M8 3c0 6 8 6 8 9s-8 3-8 9M16 3c0 6-8 6-8 9s8 3 8 9',
    search: 'M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14zM20 20l-4-4',
    home: 'M4 11l8-7 8 7v9h-5v-6H9v6H4z',
    library: 'M4 4h4v16H4zM10 4h4v16h-4zM15.2 5l3.4-1 3.6 15-3.4 1z',
    keys: 'M3 5h18v14H3zM12 5v14M7.5 5v8M16.5 5v8M7.5 13v6M16.5 13v6',
    headphones: 'M4 15v-3a8 8 0 0 1 16 0v3M4 15h3v5H5a1 1 0 0 1-1-1zM20 15h-3v5h2a1 1 0 0 0 1-1z',
    settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
    volume: 'M4 9h4l5-4v14l-5-4H4zM16.5 9.5a3.5 3.5 0 0 1 0 5M19 7a7 7 0 0 1 0 10',
    heart: 'M12 20s-7.5-4.6-7.5-10.2A4.2 4.2 0 0 1 12 7.4a4.2 4.2 0 0 1 7.5 2.4C19.5 15.4 12 20 12 20z',
    check: 'M5 12.5l4.5 4.5L19 7',
    x: 'M6 6l12 12M18 6L6 18',
    plus: 'M12 5v14M5 12h14',
    more: 'M5.5 12h.01M12 12h.01M18.5 12h.01',
    'chevron-right': 'M9 6l6 6-6 6',
    'chevron-down': 'M6 9l6 6 6-6',
    import: 'M12 4v11M7 10l5 5 5-5M5 20h14',
    folder: 'M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2h8.5A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z',
    music: 'M9 18V5.5l11-2V16M9 18a3 3 0 1 1-6 0a3 3 0 1 1 6 0zM20 16a3 3 0 1 1-6 0a3 3 0 1 1 6 0z',
    light: 'M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8zM12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4',
    record: 'M12 6a6 6 0 1 0 0 12a6 6 0 1 0 0-12z',
    warn: 'M12 4l9 16H3zM12 10v4M12 17h.01',
    info: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM12 11v5M12 8h.01',
    palette: 'M12 3a9 9 0 1 0 0 18c1.2 0 1.8-.8 1.8-1.7 0-1.3-1.1-1.6-1.1-2.8 0-1 .8-1.7 1.8-1.7H17a4 4 0 0 0 4-4C21 6.6 17 3 12 3zM7.5 11h.01M10 7.5h.01M15 7.5h.01'
  };
  var FILLED = { play: 1, record: 1 };
  function Icon(p) {
    var size = p.size || 20, name = p.name;
    return h('svg', {
      className: cx('kd-icon', p.className), width: size, height: size, viewBox: '0 0 24 24',
      fill: FILLED[name] ? 'currentColor' : 'none', stroke: 'currentColor', strokeWidth: p.strokeWidth || 1.5,
      strokeLinecap: 'round', strokeLinejoin: 'round', focusable: 'false',
      'aria-hidden': p.label ? undefined : true, role: p.label ? 'img' : undefined, 'aria-label': p.label
    }, h('path', { d: ICONS[name] || '' }));
  }

  /* ---------- Button ---------- */
  function Button(p) {
    var variant = p.variant || 'secondary', size = p.size || 'md';
    var rest = omit(p, ['variant', 'size', 'icon', 'iconRight', 'children', 'className']);
    return h('button', Object.assign({ type: 'button' }, rest, { className: cx('kd-btn', 'kd-btn-' + variant, 'kd-btn-' + size, p.className) }),
      p.icon ? h(Icon, { name: p.icon, size: size === 'lg' ? 20 : 18 }) : null,
      p.children != null ? h('span', null, p.children) : null,
      p.iconRight ? h(Icon, { name: p.iconRight, size: 16 }) : null);
  }

  /* ---------- IconButton ---------- */
  function IconButton(p) {
    var variant = p.variant || 'quiet', size = p.size || 'md';
    var isize = variant === 'play' ? 24 : (size === 'lg' ? 24 : size === 'sm' ? 16 : 20);
    var inner;
    if (p.altIcon) {
      inner = h('span', { className: cx('kd-morph', p.active && 'is-alt') },
        h(Icon, { name: p.icon, size: isize, className: 'kd-morph-a' }),
        h(Icon, { name: p.altIcon, size: isize, className: 'kd-morph-b' }));
    } else inner = h(Icon, { name: p.icon, size: isize });
    var pressed = (p.active == null || p.altIcon) ? undefined : !!p.active;
    return h('button', {
      type: 'button', 'aria-label': p.label, title: p.label, 'aria-pressed': pressed, onClick: p.onClick, disabled: p.disabled,
      className: cx('kd-iconbtn', 'kd-iconbtn-' + variant, 'kd-iconbtn-' + size, !p.altIcon && p.active && 'is-active', p.className)
    }, inner);
  }

  /* ---------- SegmentedControl ---------- */
  function SegmentedControl(p) {
    var opts = p.options || [];
    var st = useState(p.defaultValue != null ? p.defaultValue : (opts[0] && opts[0].value));
    var value = p.value != null ? p.value : st[0];
    var idx = Math.max(0, opts.findIndex(function (o) { return o.value === value; }));
    function pick(v) { if (p.value == null) st[1](v); if (p.onChange) p.onChange(v); }
    return h('div', { className: cx('kd-seg', p.size === 'sm' && 'kd-seg-sm', p.className), role: 'radiogroup', 'aria-label': p.label, style: { '--n': opts.length, '--i': idx } },
      h('span', { className: 'kd-seg-ind', 'aria-hidden': true }),
      opts.map(function (o) {
        var on = o.value === value;
        return h('button', { key: o.value, type: 'button', role: 'radio', 'aria-checked': on, className: cx('kd-seg-opt', on && 'is-on'), onClick: function () { pick(o.value); } },
          o.swatch ? h('span', { className: 'kd-seg-dot kd-dot-' + o.swatch, 'aria-hidden': true }) : null,
          o.icon ? h(Icon, { name: o.icon, size: 16 }) : null,
          h('span', null, o.label));
      }));
  }

  /* Between two texts side by side, for a screen reader alone: it reads them as one word else. */
  var COMMA = h('i', { className: 'kd-unseen' }, ', ');

  /* ---------- Slider ---------- */
  function Slider(p) {
    var min = p.min != null ? p.min : 0, max = p.max != null ? p.max : 100, step = p.step || 1;
    var st = useState(p.defaultValue != null ? p.defaultValue : min);
    var v = p.value != null ? p.value : st[0];
    var pct = (v - min) / (max - min) * 100;
    return h('label', { className: cx('kd-slider', p.className) },
      h('span', { className: 'kd-slider-head' },
        h('span', { className: 'kd-slider-label' }, p.label), COMMA,
        h('span', { className: 'kd-slider-value' }, p.format ? p.format(v) : (v + (p.unit || '')))),
      h('input', {
        type: 'range', min: min, max: max, step: step, value: v, style: { '--kd-fill': pct + '%' },
        onChange: function (e) { var n = Number(e.target.value); if (p.value == null) st[1](n); if (p.onChange) p.onChange(n); }
      }),
      p.marks ? h('span', { className: 'kd-slider-marks', 'aria-hidden': true }, p.marks.map(function (m) { return h('span', { key: m }, m); })) : null);
  }

  /* ---------- Toggle ---------- */
  function Toggle(p) {
    var st = useState(!!p.defaultChecked);
    var on = p.checked != null ? p.checked : st[0];
    return h('label', { className: cx('kd-toggle', p.disabled && 'is-disabled', p.className) },
      h('span', { className: 'kd-toggle-text' },
        h('span', { className: 'kd-toggle-label' }, p.label),
        p.description ? COMMA : null, p.description ? h('span', { className: 'kd-toggle-desc' }, p.description) : null),
      h('input', { type: 'checkbox', role: 'switch', checked: on, disabled: p.disabled, onChange: function (e) { if (p.checked == null) st[1](e.target.checked); if (p.onChange) p.onChange(e.target.checked); } }),
      h('span', { className: 'kd-toggle-track', 'aria-hidden': true }, h('span', { className: 'kd-toggle-thumb' })));
  }

  /* ---------- Tag ---------- */
  function Tag(p) {
    return h('span', { className: cx('kd-tag', 'kd-tag-' + (p.tone || 'neutral'), p.className) },
      p.icon ? h(Icon, { name: p.icon, size: 12, strokeWidth: 2 }) : null, p.children);
  }

  /* ---------- SearchField ---------- */
  function SearchField(p) {
    var rest = omit(p, ['className', 'shortcut', 'label']);
    return h('label', { className: cx('kd-search', p.className) },
      h(Icon, { name: 'search', size: 18, className: 'kd-search-icon' }),
      h('input', Object.assign({ type: 'search', placeholder: 'Search songs, composers, collections', 'aria-label': p.label || 'Search' }, rest)),
      p.shortcut !== false ? h('kbd', { className: 'kd-kbd' }, p.shortcut || 'Ctrl K') : null);
  }

  /* ---------- NavRail ---------- */
  var DEFAULT_NAV = [
    { id: 'home', label: 'Home', icon: 'home' }, { id: 'library', label: 'Library', icon: 'library' },
    { id: 'practice', label: 'Practice', icon: 'keys' }, { id: 'listen', label: 'Listen', icon: 'headphones' },
    { id: 'settings', label: 'Settings', icon: 'settings' }];
  function NavRail(p) {
    var items = p.items || DEFAULT_NAV;
    var st = useState(p.defaultActive || items[0].id);
    var active = p.active != null ? p.active : st[0];
    var idx = Math.max(0, items.findIndex(function (i) { return i.id === active; }));
    return h('nav', { className: cx('kd-rail', p.className), 'aria-label': 'Main' },
      h('div', { className: 'kd-rail-brand' }, h('span', { className: 'kd-rail-mark', 'aria-hidden': true }, '\u594f'), h('span', { className: 'kd-rail-name' }, 'Kanade')),
      h('div', { className: 'kd-rail-items', style: { '--i': idx } },
        h('span', { className: 'kd-rail-ind', 'aria-hidden': true }),
        items.map(function (it) {
          var on = it.id === active;
          return h('button', { key: it.id, type: 'button', className: cx('kd-rail-item', on && 'is-on'), 'aria-current': on ? 'page' : undefined, onClick: function () { if (p.active == null) st[1](it.id); if (p.onChange) p.onChange(it.id); } },
            h(Icon, { name: it.icon, size: 20 }), h('span', null, it.label),
            it.count != null ? h('span', { className: 'kd-rail-count' }, it.count) : null);
        })),
      p.footer ? h('div', { className: 'kd-rail-foot' }, p.footer) : null);
  }

  /* ---------- DifficultyMeter ---------- */
  var LEVELS = ['Beginner', 'Easy', 'Intermediate', 'Advanced', 'Virtuoso'];
  function DifficultyMeter(p) {
    var lv = Math.max(1, Math.min(5, p.level || 1));
    var bars = []; for (var i = 1; i <= 5; i++) bars.push(h('span', { key: i, className: cx('kd-diff-bar', i <= lv && 'is-on'), style: { height: (4 + i * 2) + 'px' } }));
    return h('span', { className: cx('kd-diff', p.className), role: 'img', 'aria-label': 'Difficulty: ' + LEVELS[lv - 1] },
      h('span', { className: 'kd-diff-bars' }, bars),
      p.showLabel ? h('span', { className: 'kd-diff-label' }, LEVELS[lv - 1]) : null);
  }

  /* ---------- SongArt (internal) ---------- */
  function SongArt(p) {
    var r = rng(hash(p.seed || 'kanade')), notes = [];
    for (var i = 0; i < 14; i++) {
      var left = r() < 0.5;
      notes.push(h('span', { key: i, className: cx('kd-art-note', left ? 'is-left' : 'is-right'), style: { left: (6 + i * 6.4 + r() * 2) + '%', bottom: (14 + r() * 60) + '%', height: (10 + r() * 26) + '%', opacity: (0.55 + r() * 0.45).toFixed(2) } }));
    }
    return h('div', { className: 'kd-art', 'aria-hidden': true },
      h('div', { className: 'kd-art-notes' }, notes), h('span', { className: 'kd-art-hit' }));
  }

  /* ---------- SongCard ---------- */
  function SongCard(p) {
    return h('article', { className: cx('kd-songcard', p.selected && 'is-selected', p.className), tabIndex: 0, 'aria-label': p.title + ', ' + p.composer, onClick: p.onClick },
      h('div', { className: 'kd-songcard-art' }, h(SongArt, { seed: p.title }),
        p.favorite ? h('span', { className: 'kd-songcard-fav', title: 'Favourite' }, h(Icon, { name: 'heart', size: 14 })) : null,
        h('span', { className: 'kd-songcard-play', 'aria-hidden': true }, h(Icon, { name: 'play', size: 18 }))),
      h('div', { className: 'kd-songcard-body' },
        h('h3', { className: 'kd-songcard-title' }, p.title),
        h('p', { className: 'kd-songcard-sub' }, p.composer),
        h('div', { className: 'kd-songcard-meta' }, h(DifficultyMeter, { level: p.difficulty, showLabel: true }), h('span', { className: 'kd-mono kd-muted' }, p.duration)),
        p.progress != null ? h('div', { className: 'kd-progress', role: 'progressbar', 'aria-label': 'Mastery', 'aria-valuenow': Math.round(p.progress * 100), 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('span', { style: { width: (p.progress * 100) + '%' } })) : null));
  }

  /* ---------- SongRow ---------- */
  function SongRow(p) {
    var best = p.best;
    return h('div', { className: cx('kd-songrow', p.playing && 'is-playing', p.className), role: 'row', tabIndex: 0 },
      h('span', { className: 'kd-songrow-idx' }, h('span', { className: 'kd-mono' }, p.index != null ? p.index : ''), h('span', { className: 'kd-songrow-play' }, h(Icon, { name: p.playing ? 'pause' : 'play', size: 16 }))),
      h('span', { className: 'kd-songrow-main' }, h('span', { className: 'kd-songrow-title' }, p.title), h('span', { className: 'kd-songrow-sub' }, p.composer)),
      h(DifficultyMeter, { level: p.difficulty, showLabel: true }),
      h('span', { className: cx('kd-mono', best == null ? 'kd-muted' : best >= 90 ? 'kd-good' : 'kd-ink') }, best == null ? 'Unplayed' : best.toFixed(1) + '%'),
      h('span', { className: 'kd-mono kd-muted' }, p.duration),
      h('span', { className: cx('kd-songrow-fav', p.favorite && 'is-on'), title: p.favorite ? 'Favourite' : 'Add to favourites' }, h(Icon, { name: 'heart', size: 16 })));
  }

  /* ---------- keyboard geometry ---------- */
  var BLACK = [0, 1, 0, 1, 0, 0, 1, 0, 1, 0, 1, 0];
  function layout(from, to) {
    var whites = [], map = {}, m;
    for (m = from; m <= to; m++) if (!BLACK[m % 12]) whites.push(m);
    var ww = 100 / whites.length;
    whites.forEach(function (k, i) { map[k] = { left: i * ww, width: ww, black: false }; });
    for (m = from; m <= to; m++) if (BLACK[m % 12]) { var i = whites.indexOf(m - 1); map[m] = { left: (i + 1) * ww - ww * 0.31, width: ww * 0.62, black: true }; }
    return { map: map, whites: whites };
  }

  /* ---------- Keyboard ---------- */
  /* low/high are aliases of from/to: a design canvas reserves the attribute name `from` */
  function range(p, lo, hi) { return [p.low != null ? p.low : p.from != null ? p.from : lo, p.high != null ? p.high : p.to != null ? p.to : hi]; }
  function Keyboard(p) {
    var rg = range(p, 48, 72), from = rg[0], to = rg[1];
    var L = layout(from, to), pressed = p.pressed || {}, hints = p.hints || {};
    var effect = reduced() ? 'off' : (p.effect || 'bloom'), intensity = p.intensity || 'normal';
    var fxs = useState([]), fx = fxs[0], setFx = fxs[1];
    var prev = useRef({}), seq = useRef(0);
    var sig = Object.keys(pressed).map(function (k) { return k + pressed[k]; }).join(',');
    useEffect(function () {
      var add = [];
      if (effect !== 'off') Object.keys(pressed).forEach(function (k) { if (prev.current[k] !== pressed[k] && pressed[k] !== 'miss') add.push({ id: ++seq.current, midi: +k, hand: pressed[k] }); });
      prev.current = Object.assign({}, pressed);
      if (!add.length) return;
      var ids = add.map(function (a) { return a.id; });
      setFx(function (list) { return list.concat(add).slice(-10); });
      var t = setTimeout(function () { setFx(function (list) { return list.filter(function (f) { return ids.indexOf(f.id) < 0; }); }); }, 1000);
      return function () { clearTimeout(t); };
    }, [sig, effect]);
    var labels = p.labels || 'c';
    function label(m) {
      if (labels === 'none') return null;
      if (labels === 'c' && m % 12 !== 0) return null;
      return h('span', { className: 'kd-key-label' }, noteName(m, labels === 'all' && m % 12 !== 0));
    }
    var keys = [];
    L.whites.forEach(function (m) {
      var g = L.map[m];
      keys.push(h('div', { key: m, className: cx('kd-key', 'kd-key-w', pressed[m] && 'is-' + pressed[m], hints[m] && 'is-hint-' + hints[m]), style: { left: g.left + '%', width: g.width + '%' } }, label(m)));
    });
    for (var m = from; m <= to; m++) if (BLACK[m % 12]) {
      var g = L.map[m];
      keys.push(h('div', { key: m, className: cx('kd-key', 'kd-key-b', pressed[m] && 'is-' + pressed[m], hints[m] && 'is-hint-' + hints[m]), style: { left: g.left + '%', width: g.width + '%' } }));
    }
    var fxEls = effect === 'off' ? [] : fx.map(function (f) {
      var g = L.map[f.midi]; if (!g) return null;
      return h('span', { key: f.id, className: cx('kd-fx', 'kd-fx-' + effect, 'kd-fx-' + intensity, 'is-' + f.hand), style: { left: (g.left + g.width / 2) + '%', '--kw': g.width } });
    });
    return h('div', { className: cx('kd-keyboard', p.className), style: { height: p.height || 120 }, role: 'img', 'aria-label': p.label || 'Piano keyboard' },
      h('div', { className: 'kd-fx-layer', 'aria-hidden': true }, fxEls), keys);
  }

  /* ---------- demo melody (Ode to Joy, public domain) ---------- */
  var DEMO = (function () {
    var rh = [[64, 3], [64, 3], [65, 4], [67, 5], [67, 5], [65, 4], [64, 3], [62, 2], [60, 1], [60, 1], [62, 2], [64, 3]], n = [];
    rh.forEach(function (x, i) { n.push({ midi: x[0], start: i * 0.5, dur: 0.44, hand: 'right', finger: x[1] }); });
    n.push({ midi: 64, start: 6, dur: 0.7, hand: 'right', finger: 3 }, { midi: 62, start: 6.75, dur: 0.22, hand: 'right', finger: 2 }, { midi: 62, start: 7, dur: 0.9, hand: 'right', finger: 2 });
    [[48, 0], [55, 2], [52, 4], [55, 6]].forEach(function (x) { n.push({ midi: x[0], start: x[1], dur: 1.85, hand: 'left', finger: x[0] === 48 ? 5 : 1 }); });
    n.push({ midi: 54, start: 5, dur: 0.45, hand: 'left', finger: 2 });
    return n;
  })();

  /* ---------- KeyEffects (settings card with live demo) ---------- */
  var EFFECTS = [{ value: 'bloom', label: 'Bloom' }, { value: 'ripple', label: 'Ripple' }, { value: 'rise', label: 'Rising light' }];
  var INTENSITY = [{ value: 'subtle', label: 'Subtle' }, { value: 'normal', label: 'Normal' }, { value: 'vivid', label: 'Vivid' }];
  function KeyEffects(p) {
    var on = useState(p.enabled != null ? p.enabled : true), ef = useState(p.effect || 'bloom'), it = useState(p.intensity || 'normal');
    var tick = useState(0);
    useEffect(function () { var id = setInterval(function () { tick[1](function (t) { return t + 1; }); }, 260); return function () { clearInterval(id); }; }, []);
    var seqR = [60, 64, 67, 72, 67, 64, 62, 65, 69, 71, 67, 64], seqL = [48, 48, 43 + 12, 55, 53, 53, 50, 50];
    var t = tick[0], pressed = {};
    if (t % 6 !== 5) { pressed[seqR[t % seqR.length]] = 'right'; }
    if (t % 4 === 0) { pressed[seqL[Math.floor(t / 4) % seqL.length]] = 'left'; }
    return h('section', { className: cx('kd-fxcard', p.className), 'aria-label': 'Key effects' },
      h('div', { className: 'kd-fxcard-demo' }, h('div', { className: 'kd-fxcard-lane' }),
        h(Keyboard, { from: 48, to: 76, pressed: pressed, effect: on[0] ? ef[0] : 'off', intensity: it[0], height: 84, labels: 'none' })),
      h('div', { className: 'kd-fxcard-controls' },
        h(Toggle, { label: 'Key effects', description: 'Light rises from each key you play, in that hand\u2019s colour.', checked: on[0], onChange: on[1] }),
        h('div', { className: cx('kd-fxcard-row', !on[0] && 'is-off') },
          h('span', { className: 'kd-field-label' }, 'Effect'), h(SegmentedControl, { label: 'Effect', options: EFFECTS, value: ef[0], onChange: ef[1] })),
        h('div', { className: cx('kd-fxcard-row', !on[0] && 'is-off') },
          h('span', { className: 'kd-field-label' }, 'Intensity'), h(SegmentedControl, { label: 'Intensity', options: INTENSITY, value: it[0], onChange: it[1] }))));
  }

  /* ---------- NoteHighway ---------- */
  function NoteHighway(p) {
    var rg = range(p, 48, 76), from = rg[0], to = rg[1];
    var L = layout(from, to), H = p.height || 360, kh = p.keyHeight || 96, laneH = H - kh, win = p.window || 3;
    var notes = p.notes || DEMO, len = p.loopLength || 8;
    var ns = useState(p.now || 0), now = ns[0];
    useEffect(function () {
      if (!p.playing) return;
      var raf, t0 = performance.now(), base = now;
      function step(t) { ns[1]((base + (t - t0) / 1000 * (p.speed || 1)) % len); raf = requestAnimationFrame(step); }
      raf = requestAnimationFrame(step);
      return function () { cancelAnimationFrame(raf); };
    }, [p.playing]);
    var pressed = {}, els = [];
    var all = p.playing ? notes.concat(notes.map(function (n) { return Object.assign({}, n, { start: n.start + len, _w: 1 }); })) : notes;
    all.forEach(function (n, i) {
      var g = L.map[n.midi]; if (!g) return;
      var bottom = (n.start - now) / win * laneH, height = n.dur / win * laneH;
      if (n.start <= now && now < n.start + n.dur) pressed[n.midi] = n.hand;
      if (bottom > laneH || bottom + height <= 0) return;
      var vis = bottom < 0 ? height + bottom : height;
      var lab = p.labels === 'none' ? null : (p.labels === 'name' ? noteName(n.midi, true) : n.finger);
      els.push(h('div', { key: i, className: cx('kd-note', 'is-' + n.hand, g.black && 'is-black', bottom <= 0 && 'is-sounding'), style: { left: 'calc(' + g.left + '% + 1px)', width: 'calc(' + g.width + '% - 2px)', bottom: Math.max(bottom, 0) + 'px', height: vis + 'px' } },
        lab != null && vis > 16 ? h('span', { className: 'kd-note-label' }, lab) : null));
    });
    var guides = [];
    for (var m = from; m <= to; m++) if (m % 12 === 0 || m % 12 === 5) { var g2 = L.map[m]; guides.push(h('span', { key: 'g' + m, className: cx('kd-guide', m % 12 === 0 && 'is-c'), style: { left: g2.left + '%' } })); }
    return h('div', { className: cx('kd-highway', p.className), style: { height: H } },
      h('div', { className: 'kd-lane', style: { height: laneH } }, guides, els, h('div', { className: 'kd-hitline' })),
      h(Keyboard, { from: from, to: to, pressed: Object.assign({}, pressed, p.pressed), height: kh, effect: p.effect, intensity: p.intensity, labels: p.keyLabels }));
  }

  /* ---------- TransportBar ---------- */
  function TransportBar(p) {
    var pl = useState(!!p.playing), lp = useState(p.loop != null), wt = useState(!!p.wait), hd = useState(p.hand || 'both');
    var dur = p.duration || 272, pos = p.position != null ? p.position : 84, loop = p.loop || [64, 112];
    function onPlay() { pl[1](!pl[0]); if (p.onPlayChange) p.onPlayChange(!pl[0]); }
    return h('div', { className: cx('kd-transport', p.className) },
      h('div', { className: 'kd-seek', role: 'slider', 'aria-label': 'Position', 'aria-valuemin': 0, 'aria-valuemax': dur, 'aria-valuenow': pos, 'aria-valuetext': fmt(pos) + ' of ' + fmt(dur), tabIndex: 0 },
        h('div', { className: 'kd-seek-track' },
          lp[0] ? h('span', { className: 'kd-seek-loop', style: { left: loop[0] / dur * 100 + '%', width: (loop[1] - loop[0]) / dur * 100 + '%' } }, h('i', null, 'A'), h('i', null, 'B')) : null,
          h('span', { className: 'kd-seek-fill', style: { width: pos / dur * 100 + '%' } }),
          h('span', { className: 'kd-seek-thumb', style: { left: pos / dur * 100 + '%' } }))),
      h('div', { className: 'kd-transport-row' },
        h('div', { className: 'kd-transport-song' },
          h('div', { className: 'kd-transport-title' }, p.title || 'Untitled'),
          h('div', { className: 'kd-transport-sub' }, p.composer, p.composer ? ' \u00b7 ' : '', h('span', { className: 'kd-mono' }, fmt(pos) + ' / ' + fmt(dur)))),
        h('div', { className: 'kd-transport-controls' },
          h(IconButton, { icon: 'loop', label: 'Loop A\u2013B', active: lp[0], onClick: function () { lp[1](!lp[0]); } }),
          h(IconButton, { icon: 'skip-back', label: 'Back one measure' }),
          h(IconButton, { icon: 'play', altIcon: 'pause', variant: 'play', label: pl[0] ? 'Pause' : 'Play', active: pl[0], onClick: onPlay }),
          h(IconButton, { icon: 'skip-forward', label: 'Forward one measure' }),
          h(IconButton, { icon: 'hourglass', label: 'Wait for me', active: wt[0], onClick: function () { wt[1](!wt[0]); } })),
        h('div', { className: 'kd-transport-right' },
          h(SegmentedControl, { size: 'sm', label: 'Hands', value: hd[0], onChange: hd[1], options: [{ value: 'left', label: 'Left', swatch: 'left' }, { value: 'both', label: 'Both' }, { value: 'right', label: 'Right', swatch: 'right' }] }),
          h('button', { type: 'button', className: 'kd-tempo', 'aria-label': 'Tempo ' + (p.tempo || 100) + ' percent' }, h(Icon, { name: 'metronome', size: 16 }), h('span', { className: 'kd-mono' }, (p.tempo || 100) + '%')),
          h(IconButton, { icon: 'volume', label: 'Volume' }),
          h(IconButton, { icon: 'more', label: 'More' }))));
  }

  /* ---------- ScoreHUD ---------- */
  function useCountUp(target, ms) {
    var s = useState(ms ? 0 : target);
    useEffect(function () {
      if (!ms || reduced()) { s[1](target); return; }
      var raf, t0 = performance.now();
      function step(t) { var k = Math.min(1, (t - t0) / ms); s[1](target * (1 - Math.pow(1 - k, 3))); if (k < 1) raf = requestAnimationFrame(step); }
      raf = requestAnimationFrame(step);
      return function () { cancelAnimationFrame(raf); };
    }, [target, ms]);
    return s[0];
  }
  function ScoreHUD(p) {
    var acc = useCountUp(p.accuracy || 0, p.countUp ? 900 : 0), score = useCountUp(p.score || 0, p.countUp ? 900 : 0);
    var j = p.judgement, jt = j ? j.toLowerCase() : '', w = p.words || {};
    var share = w.percent || function (n) { return n.toFixed(1) + '%'; }, whole = w.number || function (n) { return n.toLocaleString('en-US'); };
    return h('div', { className: cx('kd-hud', p.className), role: 'status' },
      h('div', { className: 'kd-hud-acc' }, h('span', { className: 'kd-label' }, w.accuracy || 'Accuracy'), h('span', { className: 'kd-hud-big' }, share(acc))),
      h('div', { className: 'kd-hud-stats' },
        h('div', null, h('span', { className: 'kd-label' }, w.streak || 'Streak'), h('span', { className: 'kd-mono' }, p.streak || 0)),
        h('div', null, h('span', { className: 'kd-label' }, w.score || 'Score'), h('span', { className: 'kd-mono' }, whole(Math.round(score))))),
      j ? h('div', { key: (p.judgeKey || 0) + j, className: 'kd-hud-judge is-' + jt }, h(Icon, { name: jt === 'miss' ? 'x' : 'check', size: 16, strokeWidth: 2 }), (w.judgement && w.judgement[j]) || j) : null);
  }

  /* ---------- ThemeCard ---------- */
  function ThemeCard(p) {
    return h('button', { type: 'button', className: cx('kd-themecard', p.selected && 'is-selected', p.className), 'data-theme': p.theme, 'aria-pressed': !!p.selected, 'aria-label': p.name + ', ' + p.description, onClick: p.onClick },
      h('span', { className: 'kd-themecard-stage', 'aria-hidden': true },
        h('span', { className: 'kd-tc-note is-right', style: { left: '22%', bottom: '38%', height: '34%' } }),
        h('span', { className: 'kd-tc-note is-left', style: { left: '44%', bottom: '30%', height: '46%' } }),
        h('span', { className: 'kd-tc-note is-right', style: { left: '66%', bottom: '52%', height: '24%' } }),
        h('span', { className: 'kd-tc-hit' }),
        h('span', { className: 'kd-tc-keys' })),
      h('span', { className: 'kd-themecard-meta' },
        h('span', { className: 'kd-themecard-name' }, p.name),
        h('span', { className: 'kd-themecard-desc' }, p.description)),
      p.selected ? h('span', { className: 'kd-themecard-check', 'aria-hidden': true }, h(Icon, { name: 'check', size: 14, strokeWidth: 2.25 })) : null);
  }

  /* ---------- InstallerPanel ---------- */
  var STEPS = ['Welcome', 'Location', 'Installing', 'Ready'];
  var FILES = ['Kanade.exe', 'engine/sfizz.dll', 'sounds/SalamanderGrand/A0v8.flac', 'sounds/SalamanderGrand/C4v12.flac', 'sounds/SalamanderGrand/F#5v16.flac', 'fonts/CormorantGaramond.ttf', 'themes/noir.json', 'library/starter-songs.kpack'];
  function InstallerPanel(p) {
    var stS = useState(p.stage || 'welcome'), prS = useState(p.progress || 0), sw = useState(0);
    var stage = stS[0], prog = prS[0];
    useEffect(function () {
      if (!p.autoplay) return;
      var t, raf;
      if (stage === 'welcome') t = setTimeout(function () { stS[1]('location'); }, 2400);
      else if (stage === 'location') t = setTimeout(function () { prS[1](0); stS[1]('installing'); }, 1800);
      else if (stage === 'ready') t = setTimeout(function () { stS[1]('welcome'); }, 3600);
      else if (stage === 'installing') {
        var t0 = performance.now();
        var step = function (now) { var k = Math.min(1, (now - t0) / 5200); prS[1](k); if (k < 1) raf = requestAnimationFrame(step); else t = setTimeout(function () { stS[1]('ready'); }, 300); };
        raf = requestAnimationFrame(step);
      }
      return function () { clearTimeout(t); cancelAnimationFrame(raf); };
    }, [stage, p.autoplay]);
    useEffect(function () {
      if (stage !== 'installing' || reduced()) return;
      var id = setInterval(function () { sw[1](function (x) { return x + 1; }); }, 110);
      return function () { clearInterval(id); };
    }, [stage]);
    var si = STEPS.indexOf(stage.charAt(0).toUpperCase() + stage.slice(1));
    var sweepKeys = [60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79, 81, 83];
    var pressed = {};
    if (stage === 'installing') { var n = sw[0] % (sweepKeys.length * 2 - 2); var k = n < sweepKeys.length ? n : sweepKeys.length * 2 - 2 - n; pressed[sweepKeys[k]] = 'right'; }
    if (stage === 'ready') { pressed[60] = 'right'; pressed[64] = 'right'; pressed[67] = 'right'; pressed[72] = 'right'; }
    var body;
    if (stage === 'welcome') body = h('div', { key: 'w', className: 'kd-inst-pane' },
      h('h2', { className: 'kd-inst-title' }, 'Welcome to Kanade'),
      h('p', { className: 'kd-inst-text' }, 'Play, practise and listen to any MIDI file with a concert grand piano. Choose how Kanade should look; you can change it any time.'),
      h('div', { className: 'kd-inst-swatches', role: 'radiogroup', 'aria-label': 'Theme' }, ['noir', 'ivory', 'amethyst', 'velvet', 'rosewood'].map(function (t, i) {
        return h('span', { key: t, 'data-theme': t, className: cx('kd-inst-swatch', i === 0 && 'is-on'), role: 'radio', 'aria-checked': i === 0, 'aria-label': t }, h('i', null), h('b', null));
      })),
      h('div', { className: 'kd-inst-actions' }, h(Button, { variant: 'ghost' }, 'Options'), h(Button, { variant: 'primary', iconRight: 'chevron-right' }, 'Continue')));
    else if (stage === 'location') body = h('div', { key: 'l', className: 'kd-inst-pane' },
      h('h2', { className: 'kd-inst-title' }, 'Where should it live?'),
      h('div', { className: 'kd-inst-path' }, h(Icon, { name: 'folder', size: 18 }), h('span', { className: 'kd-mono' }, 'C:\\Program Files\\Kanade'), h(Button, { size: 'sm' }, 'Change')),
      h('p', { className: 'kd-inst-note' }, h('span', { className: 'kd-mono' }, '1.4 GB'), ' needed, including the Concert Grand sound set.'),
      h(Toggle, { label: 'Open MIDI files with Kanade', defaultChecked: true }),
      h('div', { className: 'kd-inst-actions' }, h(Button, { variant: 'ghost' }, 'Back'), h(Button, { variant: 'primary', icon: 'import' }, 'Install')));
    else if (stage === 'installing') body = h('div', { key: 'i', className: 'kd-inst-pane' },
      h('h2', { className: 'kd-inst-title' }, 'Tuning the piano\u2026'),
      h('p', { className: 'kd-inst-text' }, 'Copying the Concert Grand samples. This takes about a minute.'),
      h('div', { className: 'kd-inst-progress', role: 'progressbar', 'aria-valuenow': Math.round(prog * 100), 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('span', { style: { width: (prog * 100) + '%' } })),
      h('div', { className: 'kd-inst-file' }, h('span', { className: 'kd-mono kd-muted' }, FILES[Math.min(FILES.length - 1, Math.floor(prog * FILES.length))]), h('span', { className: 'kd-mono' }, Math.round(prog * 100) + '%')));
    else body = h('div', { key: 'r', className: 'kd-inst-pane' },
      h('span', { className: 'kd-inst-done' }, h(Icon, { name: 'check', size: 28, strokeWidth: 2 })),
      h('h2', { className: 'kd-inst-title' }, 'Ready to play'),
      h('p', { className: 'kd-inst-text' }, 'Kanade is installed. That chord was the new piano, so your sound works.'),
      h(Toggle, { label: 'Create a desktop shortcut', defaultChecked: true }),
      h('div', { className: 'kd-inst-actions' }, h(Button, { variant: 'primary', size: 'lg' }, 'Open Kanade')));
    return h('div', { className: cx('kd-installer', p.className), role: 'dialog', 'aria-label': 'Kanade setup' },
      h('div', { className: 'kd-inst-art' },
        h('div', null, h('span', { className: 'kd-inst-mark', 'aria-hidden': true }, '\u594f'), h('div', { className: 'kd-inst-name' }, 'Kanade'), h('div', { className: 'kd-inst-tag' }, 'Every note, beautifully played.')),
        h(Keyboard, { from: 60, to: 83, pressed: pressed, height: 76, labels: 'none', effect: 'bloom', intensity: 'vivid', label: 'Decorative keyboard' })),
      h('div', { className: 'kd-inst-main' },
        h('ol', { className: 'kd-steps', style: { '--done': si / (STEPS.length - 1) } }, STEPS.map(function (s, i) {
          return h('li', { key: s, className: cx(i < si && 'is-done', i === si && 'is-on') }, h('span', { className: 'kd-step-dot' }, i < si ? h(Icon, { name: 'check', size: 12, strokeWidth: 2.5 }) : null), h('span', null, s));
        })),
        body));
  }

  /* ---------- Toast ---------- */
  var TOAST_ICON = { info: 'info', good: 'check', warn: 'warn', miss: 'x' };
  function Toast(p) {
    var tone = p.tone || 'info';
    return h('div', { className: cx('kd-toast', 'kd-toast-' + tone, p.className), role: tone === 'miss' || tone === 'warn' ? 'alert' : 'status' },
      h('span', { className: 'kd-toast-icon' }, h(Icon, { name: p.icon || TOAST_ICON[tone], size: 18, strokeWidth: 1.75 })),
      h('div', { className: 'kd-toast-text' }, h('div', { className: 'kd-toast-title' }, p.title), p.message ? h('div', { className: 'kd-toast-msg' }, p.message) : null),
      p.action ? h(Button, { variant: 'ghost', size: 'sm', onClick: p.onAction }, p.action) : null,
      h(IconButton, { icon: 'x', label: p.closeLabel || 'Dismiss', size: 'sm', onClick: p.onClose }));
  }

  var api = { Icon: Icon, Button: Button, IconButton: IconButton, SegmentedControl: SegmentedControl, Slider: Slider, Toggle: Toggle, Tag: Tag, SearchField: SearchField, NavRail: NavRail, DifficultyMeter: DifficultyMeter, SongCard: SongCard, SongRow: SongRow, Keyboard: Keyboard, KeyEffects: KeyEffects, NoteHighway: NoteHighway, TransportBar: TransportBar, ScoreHUD: ScoreHUD, ThemeCard: ThemeCard, InstallerPanel: InstallerPanel, Toast: Toast, DEMO_SONG: DEMO };
  window.Kanade = Object.assign(window.Kanade || {}, api);
})();
