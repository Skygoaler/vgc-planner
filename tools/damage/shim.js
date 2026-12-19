/* Minimal stand-in for the parts of jQuery and of the NCP page (ap_calc.js) that
 * the NCP damage engine expects as globals. Loaded BEFORE the files in ncp/.
 * The engine reads a few field toggles straight from the DOM ($('#evoL'),
 * "input:checkbox[id='sword-of-ruin']:checked", ...): here those reads are
 * answered from NCP_FLAGS, which adapter.js fills for every calculation. */
var NCP_FLAGS = {};

(function () {
  function isPlain(o) { return o !== null && typeof o === 'object' && Object.getPrototypeOf(o) === Object.prototype; }

  // jQuery.extend semantics, including deep copy of plain objects and arrays.
  function extend() {
    var args = Array.prototype.slice.call(arguments), deep = false;
    if (typeof args[0] === 'boolean') deep = args.shift();
    var target = args.shift() || {};
    args.forEach(function (src) {
      if (src == null) return;
      Object.keys(src).forEach(function (k) {
        var v = src[k];
        if (v === target) return;
        if (deep && v && (isPlain(v) || Array.isArray(v))) {
          var base = target[k];
          var clone = Array.isArray(v) ? (Array.isArray(base) ? base : []) : (isPlain(base) ? base : {});
          target[k] = extend(true, clone, v);
        } else if (v !== undefined) {
          target[k] = v;
        }
      });
    });
    return target;
  }

  function flagKey(sel) {
    if (typeof sel !== 'string') return '';
    var m = /id='([^']+)'/.exec(sel) || /^#([\w-]+)$/.exec(sel.trim());
    return m ? m[1] : '';
  }

  function stub(key) {
    var on = !!(key && NCP_FLAGS[key]);
    var s = {
      length: 0,
      prop: function () { return on; },
      is: function () { return on; },
      val: function () { return on ? 'on' : undefined; },
      text: function () { return s; },
      html: function () { return s; },
      find: function () { return stub(''); },
      show: function () { return s; },
      hide: function () { return s; },
      change: function () { return s; },
      click: function () { return s; }
    };
    return s;
  }

  var $ = function (sel) { return stub(flagKey(sel)); };
  $.extend = extend;
  $.isEmptyObject = function (o) { return !o || Object.keys(o).length === 0; };
  window.$ = window.jQuery = $;
})();

// Globals that the engine reads and that ap_calc.js would normally define.
var gen = 10;
var resultDisplayMode = 'SPs';
var lastHighestStat = [0, 0];
var manualProtoQuark = false;
var turnOffOverflow = false;
var transformSpecies = { p1: '', p2: '' };
var setHasTypeFunc = function () {
  for (var i = 0; i < arguments.length; i++) {
    if ([this.type1, this.type2].indexOf(arguments[i]) !== -1) return true;
  }
  return false;
};
// The engine assigns these without declaring them; declaring them keeps them off
// the window by accident and documents that they exist.
var pokedex, typeChart, moves, items, abilities, STATS, calculateAllMoves;
