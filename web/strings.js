/*
 * On-screen text in the viewer's language, from the catalogues in web/i18n/<lang>.json (English is the code itself, Italian the reference translation; packed into i18n.js by
 * linux/build.py), keyed by the English text in the code: tr('Live TV'). A key "context|Text" is "Text" where
 * a language needs another word. Text built at runtime is a pattern with named placeholders: trf('{n} min ago', {n: 12});
 * a count is plural('plural|one:{n} season|other:{n} seasons', 3); a date or time is formatDate('format|h:mm a', at).
 * tools/translate.py keeps the catalogues in step with this code.
 */
var I18N = (function () {
  'use strict';

  var CATALOGUES = window.I18N_CATALOGUES || {};
  var lang = 'en', catalogue = {}, locale = 'en-US', pluralRules = null;
  var has = Object.prototype.hasOwnProperty;

  /** The usual country for each language's dates and numbers, when the TV itself is in another language. */
  var REGIONS = {it: 'IT'};

  /** Each language in its own name, for TVs without Intl.DisplayNames. */
  var NAMES = {en: 'English', it: 'Italiano'};

  /** Digits as the language writes them: 0-9 in English and Italian. Kept for the callers. */
  function digits(s) {
    return s;
  }

  /** A name from elsewhere (an app, a service, a title, "°C") as it is. Kept for the callers. */
  function ownDirection(s) {
    return s;
  }

  /** The text for this English key in the current language (the English itself when there is none). */
  function tr(english) {
    if (has.call(catalogue, english)) return catalogue[english];
    var bar = english.indexOf('|');
    if (bar < 0) return english;
    var plain = english.substring(bar + 1);
    return has.call(catalogue, plain) ? catalogue[plain] : plain;
  }

  /** A pattern with named placeholders, filled from an object: trf('{n} min ago', {n: 12}). */
  function trf(english, values) {
    return tr(english).replace(/\{([a-zA-Z_][a-zA-Z_0-9]*)\}/g, function (all, name) {
      return values && has.call(values, name) ? (typeof values[name] === 'number' ? digits(String(values[name])) : String(values[name])) : all;
    });
  }

  /**
   * A count with its word in the right plural form: plural('plural|one:{n} season|other:{n} seasons', 3). Each catalogue
   * gives one form per plural category its language uses; a missing one falls back to "other", then to the last.
   */
  function plural(key, n) {
    var forms = tr(key).split('|'), category = pluralOf(n), chosen = null, other = null, last = '';
    for (var i = 0; i < forms.length; i++) {
      var colon = forms[i].indexOf(':'), name = colon < 0 ? '' : forms[i].substring(0, colon);
      last = colon < 0 ? forms[i] : forms[i].substring(colon + 1);
      if (name === category) chosen = last;
      if (name === 'other') other = last;
    }
    return (chosen !== null ? chosen : other !== null ? other : last).replace(/\{n\}/g, digits(String(n)));
  }

  /** Without Intl.PluralRules (Chromium before 63): English and Italian have "one" for 1 and "other" for the rest. */
  function pluralOf(n) {
    if (pluralRules) return pluralRules.select(n);
    return n === 1 ? 'one' : 'other';
  }

  // MARK: - Dates and times, from the catalogues' SimpleDateFormat patterns

  /**
   * A date or time in the catalogue's pattern for a "format|..." key, as Java's SimpleDateFormat writes it on Android:
   * formatDate('format|EEEE, MMMM d', at). Names come from the TV's own Intl; a pattern with a letter this doesn't
   * know falls back to the English one, so a catalogue can't break the clock.
   */
  function formatDate(key, at) {
    var minute = Math.floor(at / 60000), last = formatted[key];
    if (last && last.minute === minute && last.lang === lang) return last.text;   // the clocks ask every second
    var d = new Date(at), pattern = tr(key);
    // Home Settings > Clock (or clock_format in config.properties): 24 or 12 overrides the catalogue's clock patterns.
    if (clock === '24' && CLOCK24[key]) pattern = CLOCK24[key];
    else if (clock === '12' && CLOCK12[key]) pattern = CLOCK12[key];
    var out = format(pattern, d, locale);
    if (out === null) out = format(key.substring(key.indexOf('|') + 1), d, 'en-US');
    out = digits(out);
    formatted[key] = {minute: minute, lang: lang, text: out};
    return out;
  }

  var clock = 'auto';
  var CLOCK24 = {'format|h:mm': 'HH:mm', 'format|h:mm a': 'HH:mm', 'format|h a': 'HH:00'};
  var CLOCK12 = {'format|h:mm': 'h:mm', 'format|h:mm a': 'h:mm a', 'format|h a': 'h a'};

  /** The last text of each "format|..." key, by minute (the catalogues' patterns go down to minutes). */
  var formatted = {};

  function format(pattern, d, loc) {
    var out = '', i = 0;
    while (i < pattern.length) {
      var ch = pattern.charAt(i);
      if (ch === "'") {
        if (pattern.charAt(i + 1) === "'") { out += "'"; i += 2; continue; }
        // Quoted text, where '' is a quote: "h 'o''clock'".
        for (i++; i < pattern.length; i++) {
          if (pattern.charAt(i) !== "'") out += pattern.charAt(i);
          else if (pattern.charAt(i + 1) === "'") out += pattern.charAt(i++);
          else break;
        }
        if (i >= pattern.length) return null;
        i++;
        continue;
      }
      if (!/[A-Za-z]/.test(ch)) { out += ch; i++; continue; }
      var n = 1;
      while (pattern.charAt(i + n) === ch) n++;
      var field = part(ch, n, d, loc);
      if (field === null) return null;
      out += field;
      i += n;
    }
    return out;
  }

  function part(ch, n, d, loc) {
    var h = d.getHours();
    switch (ch) {
      case 'y': return n === 2 ? pad(d.getFullYear() % 100, 2) : pad(d.getFullYear(), n);
      case 'M': case 'L':
        if (n >= 4) return NO_INTL ? own('months', d.getMonth()) : month(d, loc);
        return n === 3 ? (NO_INTL ? own('shortMonths', d.getMonth()) : name(d, loc, {month: 'short'})) : pad(d.getMonth() + 1, n);
      case 'd': return pad(d.getDate(), n);
      case 'E': return NO_INTL ? own(n >= 4 ? 'weekdays' : 'shortWeekdays', d.getDay()) : name(d, loc, {weekday: n >= 4 ? 'long' : 'short'});
      case 'a': return dayPeriod(d, loc);
      case 'H': return pad(h, n);
      case 'k': return pad(h || 24, n);
      case 'K': return pad(h % 12, n);
      case 'h': return pad(h % 12 || 12, n);
      case 'm': return pad(d.getMinutes(), n);
      case 's': return pad(d.getSeconds(), n);
      default: return null;
    }
  }

  function pad(v, n) {
    var s = String(v);
    while (s.length < n) s = '0' + s;
    return s;
  }

  function name(d, loc, options) {
    try { return d.toLocaleDateString(loc, options); } catch (e) { return d.toLocaleDateString('en-US', options); }
  }

  /**
   * Without Intl (Tizen 2.3 and 2.4) toLocaleDateString ignores its options and writes the whole date ("Wednesday,
   * October 28, 2026") for a weekday or a month, so the catalogue's names (I18N.dateNames, in data.js) stand in there.
   */
  var NO_INTL = typeof Intl === 'undefined';

  function own(kind, i) {
    return I18N.dateNames ? I18N.dateNames(kind)[i] : String(i + 1);
  }

  /** The month's full name. */
  function month(d, loc) {
    return name(d, loc, {month: 'long'});
  }

  /** AM or PM in the language, where the TV's Intl can say it. */
  function dayPeriod(d, loc) {
    try {
      var parts = new Intl.DateTimeFormat(loc, {hour: 'numeric', hour12: true}).formatToParts(d);
      for (var i = 0; i < parts.length; i++) if (parts[i].type === 'dayPeriod') return parts[i].value;
    } catch (e) { /* older Chromium: no formatToParts */ }
    return d.getHours() < 12 ? 'AM' : 'PM';
  }

  // MARK: - Picking the language

  /** "en" and every language with a catalogue ("it"), sorted by code. */
  function languages() {
    var all = ['en'];
    for (var code in CATALOGUES) if (has.call(CATALOGUES, code)) all.push(code);
    return all.sort();
  }

  /** The language's own name: "English", "Italiano". */
  function languageName(code) {
    if (has.call(NAMES, code)) return NAMES[code];
    try {
      var own = new Intl.DisplayNames([code], {type: 'language'}).of(code);
      return own.charAt(0).toUpperCase() + own.substring(1);
    } catch (e) {
      return code;
    }
  }

  /** The catalogue for a setting ("auto", "it", "it-IT"…), or for the TV's language with "auto"; "en" when that is neither. */
  function resolve(setting) {
    if (setting && setting !== 'auto') {
      var code = match(setting.replace('_', '-'));
      if (code) return code;
    }
    var tv = (navigator.language || 'en').replace('_', '-');
    return match(base(tv)) || 'en';
  }

  function match(tag) {
    var all = languages(), lower = tag.toLowerCase(), first = base(lower);
    for (var i = 0; i < all.length; i++) if (all[i].toLowerCase() === lower) return all[i];
    for (var j = 0; j < all.length; j++) if (base(all[j]) === first) return all[j];
    return null;
  }

  /** The language without its country ("it" for "it-CH"). */
  function base(code) {
    return code.split('-')[0].toLowerCase();
  }

  /** The BCP 47 tag for dates and numbers: the TV's own country when it is in this language (it-CH…). */
  function localeOf(code) {
    if (code === 'en') return 'en-US';
    if (code.indexOf('-') > 0) return code;
    var tv = navigator.language || '';
    if (base(tv) === code && tv.indexOf('-') > 0) return code + tv.substring(tv.indexOf('-'));
    return REGIONS[code] ? code + '-' + REGIONS[code] : code;
  }

  return {
    /** After the language changes in Home Settings (and once at startup). */
    set: function (setting) {
      lang = resolve(setting);
      catalogue = lang === 'en' ? {} : CATALOGUES[lang] || {};
      locale = localeOf(lang);
      try { pluralRules = new Intl.PluralRules(locale); } catch (e) { pluralRules = null; }
      document.documentElement.lang = locale;
    },
    /** The catalogue in use: "en" or "it". */
    get lang() { return lang; },
    /** The language without its country, as TMDB names it. */
    get base() { return base(lang); },
    /** BCP 47 tag for dates and numbers ("en-US", "it-IT"). */
    locale: function () { return locale; },
    languages: languages,
    languageName: languageName,
    digits: digits,
    name: ownDirection,
    tr: tr,
    trf: trf,
    plural: plural,
    formatDate: formatDate,
    /** Home Settings > Clock: '24', '12' or 'auto' (the language's own). */
    setClock: function (choice) { clock = choice; formatted = {}; }
  };
})();

function tr(english) {
  return I18N.tr(english);
}

function trf(english, values) {
  return I18N.trf(english, values);
}

function plural(key, n) {
  return I18N.plural(key, n);
}

function formatDate(key, at) {
  return I18N.formatDate(key, at);
}
