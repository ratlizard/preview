/* Cross-references, the script view, concept search, the linked view and the tab tree.

   One of the fourteen js/page-*.js files that were index.html's inline
   script until 16 September 2026, cut at the section banners it had and
   nowhere else, so every function is where it was in the one file. The
   page's furniture is in this tier: js/mac-*.js have nothing of Cythera in
   them, js/delv-*.js cover the formats but not the page, and these cover
   both. They are classic scripts, never modules, because the page has to
   work from a file:// origin, and they share one global scope, so a name
   declared in any of them is reachable from all. The order matters only to
   a statement that runs at load time, which sees what loaded before it; the
   one such statement that needed a later file, the brand line, stayed in
   the page after the last of these. File 8 of 14. */

// --- Cross-references ------------------------------------------------------
// Knowing a resource's bytes is not the same as knowing what it is for. The
// other half of the answer is who loads it: a resource referenced from six
// item classes is a shared method, and a resource nothing references is dead
// weight left in the file. That question was previously unanswerable in this
// tool, so resources like 0x0301 sat as anonymous hex.
//
// Naive byte-scanning for a resource id does not work -- it drowns in false
// positives, because Delver bytecode is full of byte pairs that look like
// atoms. (Scanning the whole archive for 0x0301 this way turns up 50 "hits",
// every one of them a coincidence inside sound samples and portraits.) So
// references are read only from positions where the container format puts an
// atom: array elements, table values, and the operands of `word` (0x43) and
// `call_resource` (0x9F) inside disassembled code.
const XREF_SKIP_SUBN = new Set([127, 128, 131, 135, 137, 141, 142, 143, 144, 239]);

// Whole-archive index, built once and cached. Media subindexes are skipped:
// they are pixels and PCM, so any "atom" found in them is noise.
DERIVED.XREF_INDEX = null;
function buildXrefIndex() {
  if (DERIVED.XREF_INDEX) return DERIVED.XREF_INDEX;
  const outbound = {}, inbound = {};
  if (ARCHIVE) {
    for (let subn = 0; subn < 256; subn++) {
      const mi = ARCHIVE.index[subn];
      if (!mi || !mi[0] || XREF_SKIP_SUBN.has(subn)) continue;
      const count = subindexCount(ARCHIVE, subn);
      for (let ri = 0; ri < count; ri++) {
        const resid = ((subn + 1) << 8) | ri;
        let raw;
        try { raw = getResourceBytes(ARCHIVE, resid); } catch (e) { raw = null; }
        if (!raw || !raw.length) continue;
        let data;
        try { data = smartDecrypt(raw, resid).data; } catch (e) { continue; }
        let refs;
        try { refs = dvmOutboundRefs(data, resid); } catch (e) { refs = []; }
        // Collapse repeats: what matters is that A references B, and how many
        // times, not each byte offset.
        const seen = {};
        for (const r of refs) {
          const k = r.target + '|' + r.via;
          if (!seen[k]) seen[k] = { target: r.target, via: r.via, kind: r.kind, detail: r.detail, count: 0, first: r.off };
          seen[k].count++;
        }
        const list = Object.keys(seen).map(k => seen[k]);
        if (list.length) outbound[resid] = list;
        for (const e of list) {
          // `at` is where in `from` the first of them is, so Referenced by can
          // open that script ringed at the line rather than at its head.
          (inbound[e.target] = inbound[e.target] || []).push({ from: resid, via: e.via, kind: e.kind, detail: e.detail, count: e.count, at: e.first });
        }
      }
    }
  }
  return (DERIVED.XREF_INDEX = { outbound, inbound });
}

// --- Script view -----------------------------------------------------------
// A resource once came as one undifferentiated wall of text: class header,
// cross-references, disassembly, extracted strings and a hex dump, all in the
// same <pre>. It was impossible to see what had been read from the file, what
// had been inferred, and what any of it was for. Everything below exists to
// separate those: what this resource IS, how it was read, who uses it, and
// only then the code.
//
// Descriptions are the wiki's words where it has any, and say plainly when
// it has none. An invented purpose would be worse than admitting none.
const SUBINDEX_PURPOSE = {
  0:   ['Symbol table', 'One resource (0x0101) that names numbered things. The names are the developers’ and do not always match the released game.'],
  1:   ['Data lists and the game’s writing', 'Lists of things: character names and the global values the symbol table in subindex 0 names. It also has Cythera’s in-game writing such as the bookshelf histories, the bestiaries, the prophecies, the scrolls, the letters, the signs, the gravestones, and the ring inscriptions. Each passage is one entry in a list. A thing in the world picks its entry with the number in its Data1. The Mechanics page covers them under The Game’s Writing.'],
  2:   ['Global store', '0x301 has the quality of each inn (four values that any script can read and write). 0x33F is four bytes that nothing uses.'],
  3:   ['AI combat scripts', 'Named behaviors: Attack Nearest, Defend, Beserk [sic], and Healer. The file stores each unencrypted as a name followed by a body that is not script code like the rest of the file.'],
  4:   ['Archetypes', '0x501 is the nine characters a new game offers. Their names are in 0x203 (Explorer, Fighter, Swordsman, Beserker [sic], Mage, Wizard, Mystic, Storyteller, and Rogue) and their descriptions in 0x204 in that order. Each has body, reflex, and mind. The skills it starts with follow. Each is the skill’s number plus 1,024 for each level. A level of 0 means an aptitude for the skill rather than the skill itself. The dialog that creates a character reads this table. 0x500 and 0x540 contain only zeros.'],
  7:   ['Group dialogue', 'Dialogue shared by a faction or a place rather than spoken by one character.'],
  8:   ['Combat AI tests and actions', 'The half of the combat AI’s vocabulary that lives in this file (six tests at 0x901 and thirteen actions at 0x981). They are in the order of the program’s lists (STR# 9307 and 9308). This page shows those lists’ names when the game is open. The compiled AI rules that come with the game call them. Four dialogues call two of them directly.'],
  9:   ['Effect scripts', 'Eight scripts (0xA00 to 0xA07) with no text in them. On the wiki they are eating and potion effects.'],
  10:  ['Stub', 'One function seven bytes long that answers 0. Nothing in the file or the program calls it.'],
  11:  ['Task helpers', 'Scripts that give a character something to do such as the innkeeper’s service lines (0xC80), opening and closing doors (0xC81 to 0xC83), the tavern barks (0xC84 and 0xC85), the blacksmith’s work (0xC86), and the spell-cast announcements (0xC4B and 0xC4C).'],
  12:  ['Party and inventory helpers', 'Scripts that go through the party’s possessions. They total the party’s goods and their weight, count money (0xD04), react to theft (0xD06), and spill coins when a purse is too heavy (0xD09).'],
  13:  ['Rule helpers', 'The scripts the page reads the rules from, for lock picking (0xE43), combat (0xE84 to 0xE89), experience and levels (0xE86 and 0xE8B), spells (0xEA1), shops (0xEA5), training (0xEB1), and damage (0xEB8).'],
  14:  ['Character helpers', 'Twenty-two scripts of one function each. Every one acts on a single character. They set, clear, and test a flag (0xF00 to 0xF02). Hundreds of lines of dialogue call those three. They handle behavior, health, poison, attributes, experience, level, and karma. Two of them make a character.'],
  15:  ['Item classes', 'The name of each kind of item and what happens when the hero uses it.'],
  16:  ['Object classes', 'Objects with data and scripts and the text in them that the hero can read.'],
  19:  ['Zone entry scripts', 'One for each map. It runs as the hero enters the zone and has the zone names that the game shows.'],
  20:  ['Sub-zone scripts', 'For maps that hold several zones in one 0x80xx resource and show one part at a time.'],
  23:  ['Character dialogue', 'A named character’s lines when the hero talks to them.'],
  24:  ['Monster classes', 'What each kind of monster is. The script that sets one up receives the monster and the thing that represents it. Entry 0x1D sets what happens when it dies.'],
  25:  ['Skill & spell classes', 'Descriptions and scripts for spells, skills, and actions. Each is usually several small functions. One gives the name and another the description.'],
  26:  ['Room scripts', 'One for each room at id 0x1B00 plus the room number. Each has the description the game shows the first time the hero enters. Some have an Enter that does more. A room is a rectangle that an egg marks on the map. An egg is a trigger with nothing to see.'],
  27:  ['Room scripts', 'Rooms 256 to 511 are here in the same form as 0x1Bxx. The file has rooms 301 to 454.'],
  29:  ['Room scripts', 'Room 800 is the one room numbered past 511. Entering it changes zone.'],
  47:  ['Character actions', 'Scripts with the lines for stealing, a bite, a burn, sleep, combat cries, hunger, and the reminder to register.'],
  127: ['Maps', 'The grid of tiles that makes up a map with its size and its four exits (one to each point of the compass).'],
  128: ['Prop lists', 'One for each map with a 16-byte record placing every object, door, and container on it.'],
  131: ['Landscapes', 'Backdrop artwork: 18 images the maps share.'],
  135: ['Portraits', 'Character portrait graphics.'],
  137: ['Graphics', 'One 32 by 16 icon for each skill and spell. Icon n is for 0x1A00 plus n.'],
  141: ['Tile sheets', 'The terrain and object tiles that make up the maps.'],
  142: ['Graphics', 'Sprite and animation frames.'],
  143: ['Music', 'The music as QuickTime Music tunes.'],
  144: ['Sounds', 'Sound effects.'],
  239: ['Data tables', 'Tile names, tile attributes, schedules, monster statistics, zoneports, and the other tables of fixed data.']
};

function svEsc(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// Navigate to another resource by id, across subindexes, so a cross-reference
// is something you can follow rather than a number to write down.
function jumpToResource(resid) {
  // The Tombstone slab is filed under the tile sheets and shown with the
  // sized images; see onCategoryChangeImpl.
  const subn = resid === 0x8EFF ? 142 : Math.floor(resid / 0x100) - 1;
  const cat = document.getElementById('categorySelect');
  if (!cat) return false;
  window.LISTING_AT = null;   // a ring is jumpToScriptAt's, set after this returns
  window.FORK_AT = null;      // and the Data Fork sheet's is jumpToForkEntry's
  let value = null;
  for (const o of cat.options) if (parseInt(o.value) === subn) { value = o.value; break; }
  if (value === null) return false;
  window.PENDING_SINGLE = resid;   // see the end of onCategoryChangeImpl
  try {
    if (!showCategory(value)) return false;
    if (!openResource(resid)) { renderContactSheet(); return false; }
  } finally { window.PENDING_SINGLE = null; }
  syncDeepLink();   // the one entry for this jump, now that the switch is silent
  window.scrollTo(0, 0);
  return true;
}

/* A link from one thing to a related thing, everywhere the site draws one.

   These were once monospace chips with the hex id first -- "0x8801
   Portrait" -- which read as code rather than as a way to the thing. A
   relation chip reads the other way round: the icon of the tab the target
   lives under, then what it is called, then what it is, and the hex id as
   a quiet tail for the reader who wants it. The icon is the same game tile
   the tab bar draws, so a chip to a portrait wears the mirror and a chip to
   a map wears the town, and a reader learns where a click will land before
   making it. Data URLs, cached per tile, so a strip of thirty chips costs
   one small draw per distinct icon and not thirty canvases. */
const _relIconURLs = derivedMap('_relIconURLs');
function relIconURL(spec) {
  const key = spec && spec.tile !== undefined ? 't' + spec.tile : spec && spec.icon !== undefined ? 'p' + spec.icon : '';
  if (!key) return '';
  if (_relIconURLs.has(key)) return _relIconURLs.get(key);
  let url = '';
  try { const c = navIconCanvas(spec, 16); url = c.width ? c.toDataURL('image/png') : ''; } catch (e) { url = ''; }
  _relIconURLs.set(key, url);
  return url;
}
function relChip(o) {
  const hex = o.resid !== undefined ? '0x' + o.resid.toString(16).toUpperCase().padStart(4, '0') : '';
  const onclick = o.js || ('jumpToResource(' + o.resid + ')');
  // A chip shows the thing's picture when the caller has one (a sprite, a
  // face); the icon of the tab it leads to went on 2 October 2026, at the
  // maintainer's word, as one more picture beside every link that meant nothing.
  const icon = o.icon || '';
  return '<button class="relChip" onclick="' + onclick + '"' +
    (o.title ? ' title="' + svEsc(o.title) + '"' : '') + '>' +
    (icon ? '<img class="relIcon' + (o.face ? ' relFace' : '') + '" src="' + icon + '" alt="" width="16" height="16">' : '') +
    '<span class="relText"><span class="relMain">' + svEsc(o.main) + '</span>' +
    (o.sub ? '<span class="relSub">' + svEsc(o.sub) + '</span>' : '') + '</span>' +
    (hex && o.main !== hex ? '<span class="relHex">' + hex + '</span>' : '') +
    (o.note ? '<span class="relNote">' + svEsc(o.note) + '</span>' : '') +
    '</button>';
}

// What a resource is, in a word or two, for the second line of a chip:
// "portrait", "zone script", "tile sheet". The gallery names are plural
// and long; these are the same things worded the way a caption words them.
const RESOURCE_KIND = { 0: 'symbols', 1: 'text', 2: 'store', 3: 'combat AI', 4: 'archetype table',
  7: 'group dialogue', 8: 'AI hook', 9: 'effect', 10: 'stub', 11: 'helper', 12: 'helper', 13: 'helper',
  14: 'helper', 15: 'object text', 16: 'object script', 19: 'zone script', 20: 'sub-zone script',
  23: 'dialogue', 24: 'monster class', 25: 'skill', 26: 'room script', 27: 'room script',
  29: 'room script', 47: 'action script', 127: 'map', 128: 'prop list', 131: 'landscape',
  135: 'portrait', 137: 'skill icon', 141: 'tile sheet', 142: 'graphic', 143: 'music', 144: 'sound',
  239: 'table' };
function resourceKindName(resid) {
  const subn = Math.floor(resid / 0x100) - 1;
  return RESOURCE_KIND[subn] || (CATEGORY_NAMES[subn] ? CATEGORY_NAMES[subn].toLowerCase() : '');
}
// A resource named by what it is called, with what it is under that.
// `js` replaces the plain jump, for a chip that should land somewhere in the
// resource rather than at its head (renderUsage's Referenced by).
function svChip(resid, note, js) {
  const lbl = labelFor(resid);
  let what = '';
  try { what = refDescription(resid) || ''; } catch (e) { what = ''; }
  const hex = '0x' + resid.toString(16).toUpperCase().padStart(4, '0');
  const kind = resourceKindName(resid);
  const main = lbl || (what && what !== hex ? what : hex);
  return relChip({ resid, main, sub: kind && kind !== main.toLowerCase() ? kind : '', note, title: trailForResid(resid), js });
}

/* The head of a script's page: what it is, in two lines above the one row of
   views, and what it is joined to, in #scriptRefs below the code.

   Until 22 September 2026 this was a five-part essay -- the id large, the
   subindex's purpose, a grid of facts, "How this was read" in five steps and
   "How to read the decoded view" -- and none of it was ever on a screen:
   the stylesheet had `#scriptView { display:none }` and this function set
   the inline display to '', which hands the element back to that rule. The
   stub-driven checks saw it built, since the stub reads no stylesheet. The
   purpose line repeated the gallery's caption just above it, the steps
   described the loader rather than this resource, and the legend named
   mnemonics (push_byte, call_method) the listing does not print; so what
   came back is the part that shows something about this one resource. */
function buildScriptView(o) {
  const host = document.getElementById('scriptView');
  if (!host) return;
  const { resid, subn, byteLength, readNote, resData } = o;
  const purpose = SUBINDEX_PURPOSE[subn];
  const lbl = labelFor(resid);
  const hex = '0x' + resid.toString(16).toUpperCase().padStart(4, '0');
  let shape = '';
  try { shape = dvmShapeSummary(resData, resid); } catch (e) { quiet(e); }
  let h = '<div class="sv-head"><span class="sv-id">' + hex + '</span>' +
          (lbl ? ' <span class="sv-lbl">' + svEsc(lbl) + '</span>' : '') +
          '<div class="sv-kind">' + [purpose ? purpose[0] : 'subindex ' + subn, shape,
            byteLength + ' bytes', readNote].filter(Boolean).map(svEsc).join(' · ') + '</div></div>';

  host.innerHTML = h;
  host.style.display = '';
  /* What the script is part of and what refers to it -- the page-wide usage
     panel's rows, "Script of", "Rules on", "Referenced by" -- and what it
     names, all below the code rather than above it (the maintainer, 23
     September 2026): the code is what the page is for, and a helper named by
     a hundred scripts pushed it a screen down on a phone. updateUsagePanel
     leaves #artUsage empty for a script so the rows are not shown twice. */
  const refs = document.getElementById('scriptRefs');
  if (!refs) return;
  let outs = [];
  try { outs = buildXrefIndex().outbound[resid] || []; } catch (e) { quiet(e); }
  const shown = outs.slice(0, 24);
  h = '';
  try { h = renderUsage(resid, subn); } catch (e) { quiet(e); }
  if (outs.length)
    // partsStrip escapes its note, so the "more" that opens the whole list
    // goes in as the last element of the strip.
    h += partsStrip('Names', shown.map(e => svChip(e.target, e.kind)).concat(outs.length > shown.length
      ? ['<span class="partsNote">and ' + countLink((outs.length - shown.length) + ' more', 'The ' + outs.length + ' things 0x' + resid.toString(16).toUpperCase() + ' names', outs.map(e => svChip(e.target, e.kind))) + '</span>'] : []));
  refs.innerHTML = linksFold(h);
  refs.style.display = '';
}

// --- Concept search --------------------------------------------------------
// Cross-references answer "who loads resource X", which is the right question
// only when one resource actually names another. It is not how Cythera links
// most behaviour together. Checked against this archive: all eight eating and
// potion effect scripts in subindex 9 have ZERO inbound references -- nothing
// anywhere has their ids. Yet 0x0A06 plainly runs an effect ("You feel
// cooler.") and calls StatusEffect. The engine reaches these by method
// dispatch, not by id.
//
// So the link between an effect and the objects it is part of is SEMANTIC, not
// structural: shared syscalls (StatusEffect), shared methods (TakeDamage,
// ResistDamage, Eat), shared fields (health), and shared words in the text the
// player sees. Searching the decoded scripts for that shared vocabulary is
// what answers questions of the form "under what circumstances can one take
// fire damage" -- the answer is the set of resources that talk about fire and
// about damage, which is something no reference graph will show.
DERIVED.SCRIPT_TEXT = null;

function buildScriptTextIndex() {
  if (DERIVED.SCRIPT_TEXT) return DERIVED.SCRIPT_TEXT;
  const map = [];
  if (ARCHIVE) {
    for (let subn = 0; subn < 256; subn++) {
      const mi = ARCHIVE.index[subn];
      if (!mi || !mi[0] || XREF_SKIP_SUBN.has(subn)) continue;
      const count = subindexCount(ARCHIVE, subn);
      for (let ri = 0; ri < count; ri++) {
        const resid = ((subn + 1) << 8) | ri;
        let raw;
        try { raw = getResourceBytes(ARCHIVE, resid); } catch (e) { raw = null; }
        if (!raw || !raw.length) continue;
        let text = '';
        try {
          const d = smartDecrypt(raw, resid).data;
          text = dvmRender(ARCHIVE, d, resid) || '';
        } catch (e) { continue; }
        if (text) map.push({ resid, subn, text });
      }
    }
  }
  return (DERIVED.SCRIPT_TEXT = map);
}

// --- Linked view -----------------------------------------------------------
// The disassembly is honest but unreadable as a description of behaviour:
// `call_resource 0x1806` gives an address, not that the script is starting
// Hector's conversation. Every piece needed to say so is already loaded --
// labels, the character table, the cross-reference index -- it was just never
// joined up at the point where a reference is printed.
//
// This does NOT rewrite the code or invent structure. It annotates references
// that resolve to something real, and leaves everything it cannot prove
// exactly as the raw view shows it. Numeric constants stay numeric constants:
// a byte pushed before `sys PlaySound` is usually computed at runtime, so
// inventing a sound name for it would be fiction.
window.LAST_DECODED = null;

function refDescription(rid) {
  const subn = Math.floor(rid / 0x100) - 1;
  const lbl = labelFor(rid);
  const purpose = SUBINDEX_PURPOSE[subn];
  if (subn === 23 && lbl) return lbl + '\u2019s dialogue';
  if (subn === 25 && lbl) return 'the ' + lbl + ' spell';
  if (subn === 144 && lbl) return 'the ' + lbl + ' sound';
  if (subn === 127 || subn === 19) return lbl ? 'the ' + lbl + ' zone' : 'a zone';
  if (lbl) return lbl;
  // Unnamed library routines are the most-called things in the archive, and
  // how heavily they are shared shows more than any name would.
  try {
    const ins = (buildXrefIndex().inbound[rid] || []).length;
    if (ins > 3) return (purpose ? purpose[0].toLowerCase() : 'routine') +
                        ' shared by ' + ins + ' resources';
  } catch (e) { quiet(e); }
  return purpose ? purpose[0].toLowerCase() : null;
}

function refExists(rid) {
  try { const r = getResourceBytes(ARCHIVE, rid); return !!(r && r.length); } catch (e) { return false; }
}

function refLink(rid) {
  const hex = '0x' + rid.toString(16).toUpperCase().padStart(4, '0');
  if (!refExists(rid)) return '<span class="refdead">' + hex + ' (no such resource)</span>';
  const d = refDescription(rid);
  return '<a class="reflink" onclick="jumpToResource(' + rid + ')">' + hex + '</a>' +
         (d ? '<span class="refnote"> \u2192 ' + svEsc(d) + '</span>' : '');
}

// Only hex in positions the disassembler guarantees is a resource reference is
// touched. Bare 0x#### elsewhere is a jump target or a byte offset, and those
// collide with real resource ids (a jump to 0x0301 is not resource 0x0301).
//
// The folded and structured listings spell a call as `CastSpell(...)` or
// `0x904(...)` -- the name or the id, never both -- so for those the names are
// learned from the raw listing of the same resource, where every call is
// `call_resource Name (0xNNNN)`, and only a name this resource is seen to call
// is linked. A bare `0xNNN(` is always a resource call in those two views:
// nothing else in them is printed as hex followed by a bracket.
function renderLinked(text, resid, raw) {
  let h = svEsc(text);
  if (raw) {
    const ids = new Map();
    for (const m of raw.matchAll(/\bcall_(?:resource|index) ([A-Za-z_]\w*) \(0x([0-9A-Fa-f]{1,4})\)/g))
      ids.set(m[1], parseInt(m[2], 16));
    // A call the raw listing leaves as an id and the folded one names
    // (dvmFoldResourceName), and the function that is the whole resource,
    // which is not a link to where the reader already is.
    for (const m of raw.matchAll(/\bcall_resource 0x([0-9A-Fa-f]{1,4})\b/g)) {
      const rid = parseInt(m[1], 16), nm = dvmFoldResourceName(rid);
      if (/^[A-Za-z_]\w*$/.test(nm)) ids.set(nm, rid);
    }
    ids.delete(dvmFoldResourceName(resid));
    h = h.replace(/(^|[^\w.])([A-Za-z_]\w*)(?=[\[(])/gm, (m, pre, nm) =>
      ids.has(nm) && refExists(ids.get(nm))
        ? pre + '<a class="reflink" title="' + svEsc(refTitle(ids.get(nm))) + '" onclick="jumpToResource(' + ids.get(nm) + ')">' + nm + '</a>'
        : m);
    h = h.replace(/(^|[^\w.])0x([0-9A-Fa-f]{3,4})(?=[\[(])/gm, (m, pre, hx) => {
      const rid = parseInt(hx, 16);
      return rid !== resid && refExists(rid)
        ? pre + '<a class="reflink" title="' + svEsc(refTitle(rid)) + '" onclick="jumpToResource(' + rid + ')">0x' + hx + '</a>'
        : m;
    });
    // A syscall is a link to its handler in the program.
    const handlers = syscallHandlers();
    if (handlers.size) h = h.replace(/(^|[^\w.>])([A-Za-z_]\w*)(?=\()/gm, (m, pre, nm) =>
      handlers.has(nm) ? pre + handlerLink(nm, handlers.get(nm)) : m);
    // The code a comment points to (exeSyscallCase), a link to it.
    h = h.split('\n').map(line => {
      const c = line.indexOf('   // ');
      return c < 0 ? line : line.slice(0, c) + line.slice(c).replace(/\(0x([0-9A-F]{6})\)/g, (m, hx) =>
        '(<a class="reflink" onclick="jumpToExeAt(' + parseInt(hx, 16) + ')">0x' + hx + '</a>)');
    }).join('\n');
    // A palette color in a comment (dvmFoldArgNotes) is shown as a swatch,
    // and a moving one as the swatches of the run it moves through.
    const swatch = c => '<span title="' + c + ', #' + PALETTE[c] + '" style="display:inline-block;width:0.9em;height:0.9em;vertical-align:middle;border:1px solid #f0ede4;background:#' + PALETTE[c] + '"></span>';
    h = h.replace(/palette color (\d+)(?:, moving through (\d+) to (\d+))?/g, (m, c, a, b) => {
      const run = [];
      if (a !== undefined) for (let k = +a; k <= +b; k++) run.push(k);
      return m + ' ' + (run.length ? run : [+c]).map(swatch).join('');
    });
    // A Slideshow picture opens the Screens view, which has Cythera Data's PICTs.
    h = h.replace(/picture PICT (\d+) of Cythera Data/g, (m, id) =>
      'picture <a class="reflink" onclick="showCategory(\'SCREENS\')">PICT ' + id + '</a> of Cythera Data');
    // A routine of the program a comment names (MissileFX's bits name
    // TGameViewer::DoMissile), a link to its listing and note. First of the
    // comment's links, so no title another link puts in the line is matched.
    h = h.split('\n').map(line => {
      const c = line.indexOf('   // ');
      return c < 0 ? line : line.slice(0, c) + line.slice(c).replace(/\b(T[A-Za-z]+::[A-Za-z]\w*)(?![\w:])/g, (m, nm) => {
        const r = exeRoutineNamed(nm);
        return r ? '<a class="reflink" onclick="jumpToExeAt(' + r.offset + ')">' + nm + '</a>' : m;
      });
    }).join('\n');
    // What answers a signal (EmitSignal's comment): each square opens the
    // map there, and each script whose GetMessage tests it opens the script.
    h = h.replace(/ at (\d+),(\d+) in zone (\d+)/g, (m, x, y, z) =>
      ' <a class="reflink" title="' + svEsc(zoneDisplayName(+z)) + '" onclick="atlasOpenSquare(' + (0x8000 + +z) + ',' + x + ',' + y + ')">at ' + x + ',' + y + ' in zone ' + z + '</a>');
    h = h.replace(/(GetMessage of |tested in )((?:0x[0-9A-F]{4}(?:, )?)+)/g, (m, pre, list) =>
      pre + list.replace(/0x([0-9A-F]{4})/g, (mm, hx) => {
        const rid = parseInt(hx, 16);
        return refExists(rid) ? '<a class="reflink" title="' + svEsc(refTitle(rid)) + '" onclick="jumpToResource(' + rid + ')">0x' + hx + '</a>' : mm;
      }));
    // The scripts a behavior with no case runs (dvmBehaviorNote).
    h = h.replace(/(by default script |which calls script )0x([0-9A-F]{4})\b/g, (m, pre, hx) => {
      const rid = parseInt(hx, 16);
      return refExists(rid) ? pre + '<a class="reflink" title="' + svEsc(refTitle(rid)) + '" onclick="jumpToResource(' + rid + ')">0x' + hx + '</a>' : m;
    });
    // A sound, tune, landscape strip or tile a line's comment names
    // (dvmFoldNote) is a link to it.
    h = h.replace(/((?:sound \d+(?:: [^;<]*?)?|tune \d+|landscape strip \d+(?:, no sky)?|(?:tile|skill) \d+(?:: [^;<(]*?)?) \()0x((?:9[01]|84|8E|1A)[0-9A-F]{2})\)/g, (m, pre, hx) => {
      const rid = parseInt(hx, 16);
      return refExists(rid) ? pre + '<a class="reflink" title="' + svEsc(refTitle(rid)) + '" onclick="jumpToResource(' + rid + ')">0x' + hx + '</a>)' : m;
    });
    return h;
  }
  h = h.replace(/\bcall_resource ([A-Za-z_]\w*) \(0x([0-9A-Fa-f]{1,4})\)/g,
    (m, nm, hx) => 'call_resource <b class="refname">' + nm + '</b> (' + refLink(parseInt(hx, 16)) + ')');
  h = h.replace(/\bcall_resource 0x([0-9A-Fa-f]{1,4})/g,
    (m, hx) => 'call_resource ' + refLink(parseInt(hx, 16)));
  h = h.replace(/\bref 0x([0-9A-Fa-f]{4}):0x([0-9A-Fa-f]{4})/g, (m, r, off) => {
    const rid = parseInt(r, 16);
    // Most refs point back into the same resource. Linking those to where you
    // already are, and captioning them with this resource's category, was
    // pure noise -- they read as an offset instead.
    if (rid === resid) return '<span class="refself">+0x' + off + ' (here)</span>';
    return 'ref ' + refLink(rid) + ':0x' + off;
  });
  h = h.replace(/\bResource 0x([0-9A-Fa-f]{4})/g,
    (m, hx) => 'Resource ' + refLink(parseInt(hx, 16)));
  const handlers = syscallHandlers();
  if (handlers.size) h = h.replace(/\bsys ([A-Za-z_]\w*)/g, (m, nm) => handlers.has(nm) ? 'sys ' + handlerLink(nm, handlers.get(nm)) : m);
  return h;
}
/* Each syscall's handler in the program, by the name the listings show
   (dvmSyscallShown), with its entry. The handler's note describes what
   each argument does, so the call's name links to it. Empty with no
   application open. */
function syscallHandlers() {
  const out = new Map();
  try {
    const st = exeSyscallTable();
    if (st) for (const e of st.entries) {
      const n = DVM_SYM.syscall[e.op];
      if (n && e.at !== null) out.set(dvmSyscallShown(n), e.at);
    }
  } catch (e) { quiet(e, 'the syscall handlers'); }
  return out;
}
function handlerLink(name, at) {
  const r = exeRoutineAt(at);
  return '<a class="reflink" title="' + svEsc(r ? r.name : name) + '" onclick="jumpToExeAt(' + at + ')">' + name + '</a>';
}
// What a link in the folded views shows on hover, since those have no room
// for the note the raw listing prints after one.
function refTitle(rid) {
  const hex = '0x' + rid.toString(16).toUpperCase().padStart(4, '0');
  const d = refDescription(rid);
  return d ? hex + ', ' + d : hex;
}

/* Which of a script's views is showing: its words ('text'), its code
   ('code', in whichever listing SCRIPT_FOLD selects) or its bytes ('hex').

   It stays from one script to the next until the reader changes it, which is
   the maintainer's rule of 23 September 2026: before that every resource
   chose again, so reading the Hex of one AI action and pressing Next showed
   the code of the next. There are two memories, not one, because a script
   under Text is read for its words and under Functions for its code
   (scriptPaneFor): a tap of Hex among the Functions is not a reason for a
   conversation to open on its bytes. A script with no words shows its code
   when Text is remembered, and the memory stays Text for the next one. */
window.SCRIPT_PANE_FOR = { code: 'code', text: 'text' };
window.SCRIPT_PANE = 'code';
function setScriptPane(p) {
  window.SCRIPT_PANE = p;
  const cat = document.getElementById('categorySelect');
  window.SCRIPT_PANE_FOR[scriptPaneFor(cat ? cat.value : '')] = p;
  paintDecodedPane();
}

function paintDecodedPane() {
  const pane = document.getElementById('textContent');
  const d = window.LAST_DECODED;
  /* A script has one row of views, `#listingSwitch`, directly above whichever
     is showing. Until 22 September 2026 it had three: the Decoded / Strings /
     Hex bar, a Linked / Raw code switch and the Raw / Folded / Structured
     switch -- and on the many scripts that open on their words, all three
     stood over no pane at all, the listing hidden behind a separate button.
     Linking is always on now, since it only annotates, and a script's
     readable strings are its Text; so the row is words, code three ways,
     bytes. Everything else has the tab bar. */
  const ls = document.getElementById('listingSwitch');
  const tabs = document.getElementById('viewTabs');
  const dlg = document.getElementById('dlgWrap');
  if (!pane || !d) return;
  if (!d.isScript) {
    if (ls) ls.style.display = 'none';
    pane.classList.remove('scriptCode');
    pane.textContent = d.text;
    return;
  }
  const hasText = !!(dlg && dlg.innerHTML);
  let which = window.SCRIPT_PANE;
  if (which === 'read') {
    // The Read view: the functions written as sentences (dvmReadRender), worked
    // out when first requested and kept with the decode.
    if (d.read === undefined) { try { d.read = d.resData ? dvmReadRender(ARCHIVE, d.resData, d.resid) : null; } catch (e) { quiet(e, 'the Read view'); d.read = null; } }
    if (!d.read || !d.read.length) which = 'code';
  }
  if (which === 'text' && !hasText) which = 'code';
  const mode = window.SCRIPT_FOLD || 'raw';
  if (ls) ls.style.display = '';
  if (tabs) tabs.style.display = 'none';
  for (const [id, on] of [['listText', which === 'text'], ['listRaw', which === 'code' && mode === 'raw'],
                          ['listStructured', which === 'code' && mode !== 'raw'], ['listHex', which === 'hex'], ['listRead', which === 'read']]) {
    const b = document.getElementById(id);
    if (b) b.classList.toggle('active', on);
  }
  const t = document.getElementById('listText');
  if (t) t.style.display = hasText ? '' : 'none';
  if (dlg) dlg.style.display = which === 'text' ? '' : 'none';
  pane.style.display = which === 'code' || which === 'read' ? '' : 'none';
  const strs = document.getElementById('paneStrings');
  if (strs) strs.style.display = 'none';
  const hexPane = document.getElementById('paneHex');
  if (hexPane) hexPane.style.display = which === 'hex' ? '' : 'none';
  if (which === 'read') {
    pane.classList.remove('scriptCode');
    pane.classList.add('scriptRead');
    pane.innerHTML = readViewHtml(d.read, d.resid);
    return;
  }
  pane.classList.remove('scriptRead');
  pane.classList.add('scriptCode');
  // A line ringed by jumpToScriptAt.
  const at = window.LISTING_AT && window.LISTING_AT.resid === d.resid ? window.LISTING_AT.at : null;
  const body = listingJumps(renderLinked(dvmShowSyscalls(d.text, mode === 'raw'), d.resid, mode === 'raw' ? null : d.raw), mode === 'raw',
                            mode === 'structured' ? d.exits : null);
  pane.innerHTML = at === null ? body : listingRing(body, d.text, at);
}

/* A resource id in the Read view's words is a link to the resource. The
   Read view prints a resource as its id where it has no name: a helper
   called ("go to L00A7 (0xF02)"), the scripts that set a state or a word
   ("0x1401 sets state 3 to 1"), the resource a far word is in ("word 0x10
   of 0x0500"). Anything else in hex there is short (an offset, "word 0x10")
   or follows "tile"; a number of three or four digits naming no resource
   stays plain. Quoted game text is left alone. A square a signal reaches
   ("the portcullis at 15,41 in zone 25", dvmFoldArgNotes) opens the map
   there, as it does in the listings (renderLinked). */
function readLinkHex(html) {
  return html.split(/(&quot;.*?&quot;|"[^"]*")/).map((part, i) => i % 2 ? part : part.replace(/(^|[^\w.])0x([0-9A-Fa-f]{3,4})\b(?!\w)/g, (m, pre, hx, at, all) => {
    if (/\btile $/.test(all.slice(Math.max(0, at - 5), at + pre.length))) return m;
    const rid = parseInt(hx, 16);
    return refExists(rid) ? pre + '<a class="reflink" title="' + svEsc(refTitle(rid)) + '" onclick="jumpToResource(' + rid + ')">0x' + hx + '</a>' : m;
  }).replace(/ at (\d+),(\d+) in zone (\d+)/g, (m, x, y, z) =>
    ' <a class="reflink" title="' + svEsc(zoneDisplayName(+z)) + '" onclick="atlasOpenSquare(' + (0x8000 + +z) + ',' + x + ',' + y + ')">at ' + x + ',' + y + ' in zone ' + z + '</a>')).join('');
}

/* The Read view's HTML: each function's name and arguments, then its
   sentences as nested lists. A prose object is written as what it
   contains. */
function readViewHtml(fns, resid) {
  const hex4 = v => v.toString(16).toUpperCase().padStart(4, '0');
  // A prompt as the player types it and as the game stores it, as the
  // conversation view words it (convIntendedFor).
  const prompt = kw => kw === '*' ? 'When asked about anything else:' : 'When asked about ' + String(kw).split(',').map(k => {
    const w = typeof convIntendedFor === 'function' ? convIntendedFor(k, { resid, kw }) : [];
    return (w[0] || k).toUpperCase() + ' (' + k + ')';
  }).join(', ') + ':';
  /* A sentence's offset is shown only where a "go to L0042" points, as that
     label, so the place a jump goes can be found. Every other offset went
     on 8 November 2026 (the maintainer: "I don't think we need line values
     in Read view"). */
  const wanted = new Set();
  (function walk(cl) { for (const c of cl || []) { for (const m of String(c.text || '').matchAll(/\bL([0-9A-F]{4})\b/g)) wanted.add(parseInt(m[1], 16)); walk(c.kids); } })(fns.flatMap(f => f.clauses || []));
  const list = cl => '<ul class="readList">' + cl.map(c => '<li>' + (c.at !== null && c.at !== undefined && wanted.has(c.at) ? '<span class="readAt">L' + hex4(c.at) + '</span>' : '') +
    readLinkHex(svEsc(c.prompt !== undefined ? prompt(c.prompt) : c.text.charAt(0).toUpperCase() + c.text.slice(1))) + (c.kids ? list(c.kids) : '') + '</li>').join('') + '</ul>';
  return fns.map(f => {
    if (f.prose !== undefined) return '<div class="readFn"><div class="readHead">' + svEsc(f.name) + '</div><div class="readProse">' + svEsc(f.prose) + '</div></div>';
    // "AskAbout (a character, input 2) means:", the maintainer's wording of
    // 9 November 2026.
    const head = '<div class="readHead">' + svEsc(f.name) + ((f.args || []).length ? ' (' + f.args.join(', ') + ')' : '') + ' means:</div>';
    if (f.answers && !f.clauses) return '<div class="readFn">' + head + '<div class="readProse">Answers ' + f.answers + ' prompt' + (f.answers === 1 ? '' : 's') +
      '. The Text view lays them out.</div></div>';
    const sum = f.summary ? '<div class="readSum">' + svEsc(f.summary.charAt(0).toUpperCase() + f.summary.slice(1)) + '.</div>' : '';
    return '<div class="readFn">' + head + sum + (f.bad ? '<div class="readProse">The page could not decode part of this. The Raw view shows it.</div>' : '') + list(f.clauses || []) + '</div>';
  }).join('');
}

/* A branch in a listing is a link to where it goes. In the structured and
   folded listings a target is a label, `goto L0042` or a switch's
   `-> L0015, L0019`, and the label's line (`L0042:`) is left alone; in the
   raw one it is `then -> 0x0094`, `branch 0x0094` or a switch's
   `cases ( 0x0015, 0x0019 )`, and the line `0x0094:` is left alone. Both are offsets into the resource, which is
   what the ring counts in (listingLineFor), so a tap rings the statement at
   the target and scrolls to it without leaving the page.

   A `break` or `continue` in the structured listing has no label, so where
   it goes comes from the renderer (`exits`, by the offset in its gutter) and
   the word itself is the link: a break rings the statement after its loop, a
   continue the place the loop goes round. */
function listingJumps(html, raw, exits) {
  const go = hx => '<a class="reflink" onclick="ringListingAt(' + parseInt(hx, 16) + ')">';
  if (raw) return html
    .replace(/(then -&gt; |branch )0x([0-9A-F]{4})\b/g, (m, pre, hx) => pre + go(hx) + '0x' + hx + '</a>')
    .replace(/^(.*\bcases \( )(.*)( \))$/gm, (m, pre, list, post) =>
      pre + list.replace(/0x([0-9A-F]{4})\b/g, (t, hx) => go(hx) + t + '</a>') + post);
  html = html.replace(/\bL([0-9A-F]{4})\b(?!:)/g, (m, hx) => go(hx) + m + '</a>');
  if (exits && exits.size)
    html = html.replace(/^(    ([0-9A-F]{4}) .*?)\b(break|continue)$/gm, (m, pre, hx, word) => {
      const t = exits.get(parseInt(hx, 16));
      return t === undefined ? m : pre + go(t.toString(16)) + word + '</a>';
    });
  return html;
}
function ringListingAt(at) {
  const d = window.LAST_DECODED;
  if (!d) return;
  window.LISTING_AT = { resid: d.resid, at };
  paintDecodedPane();
  const hit = document.getElementById('listingHit');
  if (hit && hit.scrollIntoView) hit.scrollIntoView({ block: 'center' });
}

/* ---- The tab tree ------------------------------------------------------
   Three levels, and the split at the top is the one that matters: Entities
   is what the game assembles -- a character, a creature, a place, a rule --
   and Components is what the archive stores to assemble them from -- text,
   pictures, sound, code. Data is the files themselves, fork by fork, and
   where an edit leaves the page. The old bar mixed the two kinds in one row
   ("Characters" beside "Graphics"), so a portrait and the person wearing it
   were siblings; here the person is a tab under Entities and the portrait a
   gallery under Components > Graphics, and a detail view can point from one
   to the other.

   A leaf gives its galleries by the <select>'s values, which
   stays the single source of truth for what is open; the tabs only choose.
   A leaf with several galleries shows them as a chip row under the tabs. The
   values every gallery had before are all still here, so no deep link broke.

   `wip` fades a tab whose join to the rest is not traced yet -- nothing maps
   a sound to where it plays, nothing reads the PEF or the Combat AI files.
   They stay in the tree because the shape is worth seeing whole, and a faded
   tab still opens: Music and SFX are the raw galleries they always were.

   Icons are game tiles, one per tab, chosen by looking at the tiles rather
   than by their names (the "palette" is planks; the "statue" is a blob). The
   two fork pairs share the half disk on purpose -- 0x237 is the left half,
   0x238 the right -- because a fork is half of a file and the archive draws
   exactly that. Frame n of sheet 0x8Exx is tile ((0x8Exx & 0xFF) << 4) | n.

   Since 14 September 2026 a tab may also name the icon of the FILE it shows,
   which outranks its tile once the application is open: `finder` is a Finder
   type out of the application's bundle, `crsr` a colour cursor in its
   resource fork. The half-disk pair above still stands for Cythera Data's two
   forks; the application's two wear crsr 257 and 259, the maintainer's pick. */
// Build a Patch's icon, worn by its row on Tools now it has no tab (see the
// Tools entry below).
const BUILD_A_PATCH_ICON = { tile: 0x29A, magpie: 'DelP' };
const TAB_TREE = [
  // World is a leaf at the top level, like Tools: it is not a folder of
  // galleries but one view, the 256x256 world map with every way off it
  // live. It stands first because it is where a visit starts -- see the
  // World tab section for what it does and why it is not a gallery.
  { id: 'world', label: 'World', tile: 0x267, values: ['WORLD'] },   // the map of Cythera, the second of the two map tiles (the maintainer's pick, 9 September 2026)
  // The top row's three folders open when selected: chest, crate and book
  // each have a closed and an open frame, and `tileOpen` is the second.
  { id: 'entities', label: 'Scenario', tile: 0x285, tileOpen: 0x284, children: [      // the large chest. Scenario is Delver's word for the game's content, the SCEN the editor writes; the label was Entities, then Game, on 9 September 2026
      /* The order is the maintainer's, 20 September 2026: the places first,
         then who is in them, then what is in them -- units, the things
         carried, every prop type, and the placed scenery assembled. */
      { id: 'regions',    label: 'Zones',      tile: 0x120, values: ['127'] },         // the encampment, the maintainer's pick, 9 September 2026
      { id: 'characters', label: 'Characters', tile: 0x719, values: ['CHARACTERS'] },  // the king, standing, facing the reader
      { id: 'units',      label: 'Units',      tile: 0x7D4, values: ['MONSTERS'] },    // the small polyp (sheet 0x8E7D)
      { id: 'items',      label: 'Items',      tile: 0x225, values: ['ITEMS'] },       // the LandKing amulet
      // Scenery is what is placed and is neither a unit nor carried, and the
      // composites are the same thing assembled: the editor's stamps and
      // brushes, and the composition table's pieces of terrain. They were
      // under Components > Graphics until 20 September 2026.
      { id: 'scenery',    label: 'Scenery',    tile: 0x321, values: ['SCENERY', 'COMPOSITE', 'RSRC'] },   // the rug (prop 15) at aspect 1, the maintainer's pick, 20 September 2026; it was the fountain (0x386), which Props wears now
      { id: 'skills',     label: 'Skills',     tile: 0x2D1, values: ['SKILLS'] },   // the rolling pin, the maintainer's pick, 17 September 2026; it was a distiller (0x3DB)
      { id: 'spells',     label: 'Spells',     tile: 0x888, values: ['SPELLS'] },   // a staff (prop 343), the maintainer's pick
      /* Mechanics is not a table: the rules the code implies, read out of the
         scripts on the spot (renderMechanicsSheet).

         It was one sheet of twenty-five folding sections under six headings
         until 14 September 2026, when the maintainer asked for a tab each and
         gave the order. The headings were already MECH_GROUPS, so a group
         became a tab rather than a new idea: the group has the tab's
         value and tile beside its title, and renderMechanicsSheet shows one
         group at a time. Nothing about a section changed -- the ids are the
         link targets and are untouched, which is what lets mechLink keep
         working by looking up which tab a section is now on. */
      { id: 'mechanics',  label: 'Mechanics',  tile: 0x82F, children: [   // dice
          { id: 'mechprogress', label: 'Progress',     tile: 0x240, values: ['MECH_PROGRESS'] },   // the blue book, the maintainer's pick, 16 September 2026; it was a ladder (0x380)
          { id: 'mechstatus',   label: 'Status',       tile: 0x3CE, values: ['MECH_STATUS'] },     // a sundial, the maintainer's pick, 16 September 2026; it was the purple potion (0x22C)
          { id: 'mechinteract', label: 'Interactions', tile: 0x29D, values: ['MECH_INTERACT'] },   // a lockpick, the maintainer's pick, 16 September 2026; it was a trapdoor (0x3A0)
          { id: 'mechpuzzles',  label: 'Puzzles',      tile: 0x266, values: ['MECH_PUZZLES'] },    // the strange device, the maintainer's pick, 16 September 2026; it was a button (0x4FA)
          { id: 'mechcombat',   label: 'Combat',       tile: 0x21E, values: ['MECH_COMBAT'] },     // a full helmet, the maintainer's pick, 16 September 2026; it was an axe (0x203)
          { id: 'mecheconomy',  label: 'Economy',      tile: 0x82E, values: ['MECH_ECONOMY'] } ] },// a scale
      /* Hackery is the machinery under the scenario rather than a rule of
         play: how a record is laid out, what a use can be aimed at, what an
         egg does, what calls what, and the places the file does not add up.
         It was the seventh group on the Mechanics sheet.

         Cheats is its second value rather than a separate tab (it was under
         Data > Cythera (App) until 14 September 2026). A leaf may have
         several values and syncTabsTo draws a chip for each, which is how
         Misc has three galleries -- so the tab is one tab with one icon,
         as asked, and the #c=CHEATS deep link still lands. */
      { id: 'hackery', label: 'Hackery', tile: 0x207, values: ['HACKERY', 'CHEATS'] } ] },   // the hatchet, the picture no class owns, the maintainer's pick, 16 September 2026; it was the strange device (0x266), which Puzzles wears now
  { id: 'components', label: 'Components', tile: 0x301, tileOpen: 0x300, children: [  // the crate
      { id: 'text', label: 'Text', tile: 0x4D5, children: [                                   // graffiti, the maintainer's pick, 16 September 2026; it was the tombstone's second frame (0x3AE)
          { id: 'labels',   label: 'Labels',   tile: 0x4B0, values: ['STRINGS'] },                          // a poster; the forks' string lists
          // The dialogue box's frame tile, which is what the program's
          // FrameBox draws around every bordered window -- so the tab wears the
          // thing a conversation is actually presented in, rather than a
          // picture of somebody talking (the maintainer, 13 September 2026;
          // it was the beggar 0x66B, and the fountain 0x389 before that).
          { id: 'dialogue', label: 'Dialogue', tile: 0x19D, values: ['23', '7'] },
          // Writings is the game's writing, which is subindex 1: the
          // bookshelf histories and bestiaries, the prophecies, the scrolls
          // and letters, the signs, the gravestones and the ring
          // inscriptions, each an array a prop indexes with its Data1. It
          // held the room scripts until 13 September 2026, which was simply
          // the wrong content under the right name (the maintainer); those
          // are scripts and have gone to Functions > Places beside the zone
          // entry scripts.
          { id: 'writings', label: 'Writings', tile: 0x260, values: ['1'] },                               // the maintainer's pick, 22 September 2026; it was the scroll (0x263)
          // The faces the text is set in: Argos A Nouveau and the Seldane
          // script, out of the resource fork, and the styles that assign them.
          { id: 'fonts',    label: 'Fonts',    tile: 0x264, values: ['FONTS'] },                              // the inkwell, the maintainer's pick, 27 September 2026; it was 0x180
          // The short lines a character says over their head, read out of
          // every script that sets one (buildBarkCatalog).
          { id: 'barks',    label: 'Barks',    tile: 0x185, values: ['BARKS'] } ] },                          // the maintainer's pick, 8 September; it was the bell (0x488)
      // A schedule is something a character is MADE OF -- where they are at
      // each hour -- rather than a separate thing in the scenario, so it
      // goes here beside the other components a dossier chips into
      // (the maintainer, 13 September 2026). It was under Scenario.
      // A post's behavior is what the character does there, so the list of
      // behaviors is a second view beside the schedules (the maintainer,
      // 9 December 2026: "Expose the behaviors on grimoire").
      { id: 'schedules', label: 'Schedules', tile: 0x803, values: ['SCHEDULES', 'BEHAVIORS'] },              // the hourglass
      /* The tables a scenario is assembled from -- a unit's statistics, a
         character's record, the prop-tile table, every zone's prop list --
         are components in the same way a sprite sheet or a script is: the
         thing the fact is about, where the fork is the file the bytes are
         in. A figure on a Scenario page lands here on its
         record and the record links on to the fork (the maintainer,
         20 September 2026). */
      // EDITOR is what the map editor left in the forks beyond its stamps
      // and brushes: its saved game states, its tile names, the color
      // cycles and the ResEdit templates (FORK_VIEWS).
      { id: 'records', label: 'Records', tile: 0x265, values: ['RECORDS', 'EDITOR'] },                       // the magic map, the maintainer's pick, 27 September 2026; it was the tome (0x227)
      /* The program's menus, dialogs and windows, cursors and icons, a
         chip each, the home outside Data the maintainer asked every kind of
         the forks to have (29 November 2026, grimoire/fork-homes-b2vtjc). */
      { id: 'interface', label: 'Interface', tile: 0x1AE, values: ['MENUS', 'DIALOGS', 'CURSORS', 'ICONS'] },   // the maintainer's pick, 8 December 2026
      { id: 'graphics', label: 'Graphics', tile: 0x861, children: [                           // the easel, with its painting
          { id: 'portraits',  label: 'Portraits',  tile: 0x33F, values: ['135'] },                      // the mirror
          { id: 'landscapes', label: 'Landscapes', tile: 0x890, values: ['131'] },                      // the landscape painting
          // Sprites by prop type are the same tiles viewed by what wears them:
          // the components of what Scenario > Scenery shows whole, which is
          // why they are here and not there (the maintainer, 20 September
          // 2026, after a day with a separate Props tab).
          { id: 'tilesets',   label: 'Tilesets',   tile: 0x0D5, values: ['141', 'PROPS'] },    // the quartered blue floor
          // Misc is the archive's general graphics and, since 8 September
          // 2026, the whole screens in the resource fork beside them (the
          // title, the main menu and its parts, the DELVER stone, the paper
          // doll), which had a separate tab until then.
          // 137 is the icons a skill or a spell wears, one 32x16 per class in
          // subindex 25. It was the one gallery in the archive that no tab
          // claimed (13 September 2026), so a chip pointing at a skill's icon
          // opened a gallery with no tab lit. It sits here rather than in a
          // separate leaf because naming and tiling a new tab is the
          // maintainer's call; an Icons leaf beside Portraits is the
          // alternative if this reads wrongly.
          { id: 'misc',       label: 'Misc',       tile: 0x2F1, values: ['142', '137', 'SCREENS'] } ] },  // the urn, second frame
      { id: 'audio', label: 'Audio', tile: 0x215, children: [                                 // the strange rod
          { id: 'music', label: 'Music', tile: 0x2BD, values: ['143'] },                                // a lute
          { id: 'sfx',   label: 'SFX',   tile: 0x1B2, values: ['144', 'APPSND'] } ] },                  // the explosion, sheet 0x8E1B; the application's sounds beside the file's
      { id: 'functions', label: 'Functions', tile: 0x3CB, children: [                         // a lever: pull it and something happens (prop 187)
          { id: 'actors',  label: 'Actions', tile: 0x572, values: ['47', '24', '3', '8', '25'] },   // the skill and spell classes (25) are here too, so a link to one has a tab                  // the fighter mid-swing: something that acts (prop 116)
          { id: 'objects', label: 'Objects', tile: 0x28B, values: ['16', '15'] },                             // a key: a thing that is used (prop 66)
          // The zone entry scripts, the sub-zone scripts, and the room
          // scripts that used to sit under Writings: 0x1Bxx and 0x1Cxx are
          // rooms 1 to 511 and 0x1Exx is room 800, all of them a place's
          // script, which is what this tab is for.
          { id: 'places',  label: 'Places',  tile: 0x4A0, values: ['19', '20', '26', '27', '29'] },   // a signpost
          { id: 'effects', label: 'Effects', tile: 0x183, values: ['9'] },                              // the distiller's flasks: eating and potion effects (prop 233)
          // The program's PowerPC routines, the sheet of Data > Cythera
          // (App) > Data Fork under a second value (PEF_VALUES), and ENGINE,
          // the program's resources about itself (the light cones, the help
          // pages, the preference defaults, the version records, the 68K
          // code), the home outside Data the maintainer asked for every kind
          // of the forks (grimoire/fork-homes-b2vtjc, FORK_VIEWS). Engine
          // was a chip of Hackery for a day, and the maintainer ruled that
          // Hackery is not its place (8 December 2026).
          { id: 'program', label: 'Program', tile: 0x16E, values: ['ROUTINES', 'ENGINE'] },   // the maintainer's pick, 8 December 2026
          { id: 'shared',  label: 'Shared',  tile: 0x3B8, values: ['0', '14', '2', '10', '11', '12', '13'] } ] } ] },// the well, the maintainer's pick, 9 September 2026
  // Data opens on Cythera Data (`last`), whatever comes first in the row:
  // the installer is first because it is where the rest came from, not the
  // thing most visits are for.
  { id: 'data', label: 'Data', tile: 0x262, tileOpen: 0x263, last: 'cytheradata', children: [   // paper, and paper written on when open: the maintainer's pick, 16 September 2026; it was the red book (0x242, 0x243)
      /* The Data tabs wear the icons of the files themselves where the file
         has one (the maintainer, 14 September 2026). `finder` is the Finder
         type whose icon is in the application's bundle, `crsr` a colour
         cursor id in its resource fork; the tile beside each stays as the
         fallback, because the row is drawn long before any application is
         open and most visits never open one.

         Two took their icons from the installer instead, on 16 September
         2026, because the Delver bundle has nothing for either: the Combat AI
         files are TEXT, which the bundle gives no icon at all -- the smoke
         pins that -- and the installer is a container rather than a Delver
         file type. Neither is a dead end once the installer is the thing
         asked: it is a Macintosh application with a VIS3 bundle,
         and the folders inside it have `Icon\r` files. */
      // The VISE mark, out of the installer's bundle; the DELVER stone,
      // the engine's badge, is what stands there before a file is open.
      { id: 'installer', label: 'Installer', tile: 0x80F, installed: 'vise', values: ['INSTALLER'] },
      { id: 'cytheradata', label: 'Cythera Data', tile: 0x282, finder: 'DelS', children: [    // a sack
          // The tables as tables: the master index, the prop lists, the
          // 0xF0xx game data (monster stats among them) and the creation stats.
          { id: 'datafork', label: 'Data Fork',     tile: 0x237, values: ['DATAFORK', '128', '239', '4'] },
          { id: 'rsrcfork', label: 'Resource Fork', tile: 0x238, values: ['MACRSRC'] } ] },
      { id: 'cythera', label: 'Cythera (App)', tile: 0x231, finder: 'APPL', children: [       // the lit torch
          { id: 'apppef',  label: 'Data Fork',     tile: 0x237, crsr: 257, wip: true, values: ['APPPEF'] },
          // The same fork read as what it is for: the menus, the dialogs and
          // windows, the cursors that are the game's verbs, the icons. The tab
          // that was Interface until 10 September 2026 is this one.
          //
          // Cheats was a third tab here until 14 September 2026 and is a value
          // of Hackery now, at the maintainer's word. It had to be removed
          // rather than merely added there: TAB_LEAF_FOR records the FIRST leaf
          // to claim a value, so leaving both would have bound CHEATS to
          // whichever came first in the tree and lit the wrong branch.
          { id: 'apprsrc', label: 'Resource Fork', tile: 0x238, crsr: 259, values: ['APPRSRC'] } ] },
      // The sheet of paper was chosen from 0xF004's name table rather than by
      // looking at a sheet of candidates, which is how every other icon here
      // was picked -- so it was the one to check on a screen. With the
      // application open the tab shows the Finder's icon for a saved game
      // instead, and the tile is only what stands in before that.
      { id: 'savegame', label: 'Saved Game', tile: 0x263, finder: 'DelP', values: ['SAVEGAME'] },
      // The game's settings file, a separate tab since 27 September 2026
      // (it was a section of Tools). Its type is `pref`, and the bundle has
      // no icon for that: the Finder drew its generic preferences icon out of
      // the System. It wore the scratch file's `Temp` icon for an hour, and
      // wears tile 0x1AC now, four round grey knobs, the maintainer's pick
      // (0xF004 names it "pyramid").
      { id: 'prefs', label: 'Preferences', tile: 0x1AC, values: ['PREFS'] },
      // The registration file, beside the settings file it sits beside on a
      // Mac (the maintainer's list of 6 October 2026: a stub, with a link to
      // Decoder Ring). Its type and creator are Ambrosia's, `Alic` and
      // `Areg`, so Cythera's bundle has no icon for it. It wears Register
      // Cythera's icon, out of the installer, the program that makes one
      // (the maintainer, 17 October 2026), and the ring, prop 307, before
      // an installer is open.
      { id: 'license', label: 'License', tile: 0x221, installed: 'app:Register Cythera', values: ['LICENSE'] },
      // The folder's icon, a folder with an axe across it, drawn in 1999
      // for these files and no others; the rolling pin stands in before a
      // file is open.
      { id: 'combatai', label: 'Combat AI', tile: 0x2D1, installed: 'CombatAI', wip: true, children: [
          { id: 'aiscripts', label: 'Scripts', tile: 0x8FC, wip: true, values: ['AISCRIPTS'] },  // the seven arrows, the maintainer's pick, 16 September 2026
          { id: 'airules',   label: 'Rules',   tile: 0x811, wip: true, values: ['AIRULES'] } ] } ] },  // the hay target
  // Every tool on the site by name, each a link to where it is, and the
  // sister pages, which are not part of the archive.
  // Build a Patch was a tab under Data from 27 September 2026, and is
  // reached from a row of Tools since 17 October 2026, at the maintainer's
  // word ("move out completely"): its value lights Tools, as does CHANGES,
  // the Changes tab that became its Patch Generator the same day. Since
  // 19 October 2026 the page is named Patch Generator and CHANGES opens its
  // Patch in Progress. Its icon, worn by
  // that row (BUILD_A_PATCH_ICON), is Magpie's DelP when a Magpie archive has been opened on this
  // device (magpieIcon) and the fishing pole (0x29A) otherwise.
  { id: 'tools', label: 'Tools', tile: 0x2A9, tileOpen: 0x2AD, values: ['TOOLS', 'PATCHES', 'CHANGES'] }       // a wheelbarrow, another frame of it when selected: the maintainer's pick, 16 September 2026; it was the anvil (0x2E0)
];

// What the faded tabs with nothing behind them say when opened.
const PLACEHOLDER_TABS = {
  APPPEF: 'The program’s data fork is the PowerPC executable (a PEF container). Once the program is open ' +
    'this shows its sections, the shared libraries it uses, and the routines it names. ' +
    'The 68K CODE resources are in its resource fork under Resource Fork.',
  AISCRIPTS: 'The Combat AI scripts come with the game as separate .ai text files outside ' +
    'Cythera Data. The game runs the compiled ' +
    'versions in subindex 3 (AI Combat Scripts) under Components › Functions › Actions.',
  AIRULES: 'The rules for writing those scripts (the AI Scripting Document) ' +
    'come with the game as a separate text file outside Cythera Data.',
};
// Components > Functions > Program is the same sheet as APPPEF (PEF_VALUES).
PLACEHOLDER_TABS.ROUTINES = PLACEHOLDER_TABS.APPPEF;

// Added to a placeholder when the file it describes would have come with the
// installer and the page was opened from something smaller.
const NO_INSTALLER_HINT = ' Open the game from its installer (Cythera.bin under Settings) to see it here.';

// The Combat AI tabs are faded until the files they show are actually in the
// page, which is whenever the archive came in through the installer.
function syncInstallerTabs() {
  const on = !!window.INSTALLER;
  for (const id of ['combatai', 'aiscripts', 'airules']) {
    const n = TAB_BY_ID.get(id);
    // Rules has half its content -- the vocabulary -- in the application's
    // fork, so it is unfaded as soon as that fork is here from anywhere.
    if (n) n.wip = !(on || (id === 'airules' && window.APP_RSRC));
  }
  // The application's data fork is read (renderAppPefSheet) once it is here,
  // from the installer or with the fork.
  const pef = TAB_BY_ID.get('apppef');
  if (pef) pef.wip = !window.APP_DATA;
  // A bare Cythera Data file fills the rest of the site; what needs the
  // installer or the application's fork is faded until one is here.
  const inst = TAB_BY_ID.get('installer');
  if (inst) inst.wip = !on;
  /* `cheats` left this list on 14 September 2026 with the tab itself. It is a
     value of Hackery now, and Hackery must NOT fade: its other five sections
     are read off the archive and stand up with no application open, where the
     Cheats view's figures are the program's. Fading the tab would grey out
     five readings that work. The id is simply gone, rather than repointed. */
  for (const id of ['apprsrc', 'interface']) { const n = TAB_BY_ID.get(id); if (n) n.wip = !window.APP_RSRC; }
}

/* Which tabs have something to show for the open file. A saved game has 8
   of the scenario's 34 subindexes and no world map, and a Magpie patch
   opened alone has a handful of resources, so without this most of the
   tree opens onto "This subindex has no indexed resources in this file" or
   a sheet of noughts. A tab whose views all have nothing is a disabled
   button (renderTabRow), and a branch whose tabs all have nothing is one
   too.

   A numbered view is a subindex, and it has data when the master index
   gives it an offset, the test the gallery itself makes
   (onCategoryChangeImpl). A named view is tested by the resource or the
   reader its sheet starts from:

   - the world map, the character table (0xF009), the unit table (0xF008)
     and the composition table (0xF013) by the resource;
   - the prop sheets by the prop table (0xF000) and the tiles they are
     drawn from (subindex 141), since a save has the first and not the
     second, and its prop sheets are empty;
   - Spells by the casting script (0xEA1), which spellRules reads first;
   - Skills, Schedules and Barks by their readers, which are cached on
     DERIVED and so cost nothing when the tab is opened afterwards;
   - the rules sheets by any script at all, since each reads rules out of
     whatever scripts the file has;
   - the resource fork's views by the fork, and the installer's by the
     installer.

   A view not named here is a tool or a form (Saved Game's Save File
   Generator, Preferences, Tools) or reads the program, which loads when
   the tab is opened, and it is always on.

   The archive's half is worked out once per file, after the page has drawn
   it (scheduleTabData), because Skills and Barks read every script, some
   120 ms on a desktop; until then every tab is on. The installer's and the
   fork's are read each time, since the program's fork can load later. */
const SCRIPT_SUBINDEXES = [0, 1, 2, 3, 4, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 19, 20, 23, 24, 25, 26, 27, 29, 47];
function subindexHasData(n) {
  const m = ARCHIVE && ARCHIVE.index && ARCHIVE.index[n];
  return !!(m && m[0]);
}
const propsDrawn = () => subindexHasData(141) && refExists(0xF000);
const anyScripts = () => SCRIPT_SUBINDEXES.some(subindexHasData);
const VIEW_DATA_FROM_ARCHIVE = {
  WORLD: () => refExists(WORLD_MAP_RESID),
  CHEATS: () => subindexHasData(127),
  CHARACTERS: () => refExists(0xF009),
  MONSTERS: () => refExists(0xF008),
  ITEMS: propsDrawn, PROPS: propsDrawn, SCENERY: propsDrawn,
  COMPOSITE: () => subindexHasData(141) && refExists(0xF013),
  RSRC: () => subindexHasData(141) && refExists(0xF013),
  SPELLS: () => refExists(0xEA1),
  SKILLS: () => skillCatalog().length > 0,
  SCHEDULES: () => loadSchedules().length > 0,
  BEHAVIORS: () => refExists(0xF009),
  BARKS: () => buildBarkCatalog().length > 0,
  RECORDS: () => refExists(0xF000) || refExists(0xF004) || refExists(0xF008) || refExists(0xF009) || refExists(0xF011) || refExists(0xF012),
  MECHANICS: anyScripts, HACKERY: anyScripts,
  MECH_PROGRESS: anyScripts, MECH_STATUS: anyScripts, MECH_INTERACT: anyScripts,
  MECH_PUZZLES: anyScripts, MECH_COMBAT: anyScripts, MECH_ECONOMY: anyScripts
};
const VIEW_DATA_FROM_PAGE = {
  STRINGS: () => !!window.CYTHERA_RSRC, FONTS: () => !!window.CYTHERA_RSRC,
  SCREENS: () => !!window.CYTHERA_RSRC, MACRSRC: () => !!window.CYTHERA_RSRC,
  INSTALLER: () => !!window.INSTALLER, AISCRIPTS: () => !!window.INSTALLER,
  AIRULES: () => !!(window.INSTALLER || window.APP_RSRC)
};
function viewHasData(v) {
  const table = DERIVED.TAB_DATA;
  const live = VIEW_DATA_FROM_PAGE[v];
  try {
    if (live) return !!live();
    // Every tab is on until the archive's half has been worked out.
    if (!table) return true;
    return table.get(v) !== false;
  } catch (e) { quiet(e, 'whether the ' + v + ' view has data'); return true; }
}
function workOutTabData() {
  const table = new Map();
  for (const v of TAB_LEAF_FOR.keys()) {
    let has = true;
    try {
      if (/^\d+$/.test(v)) has = subindexHasData(+v);
      else if (VIEW_DATA_FROM_ARCHIVE[v]) has = !!VIEW_DATA_FROM_ARCHIVE[v]();
    } catch (e) { quiet(e, 'whether the ' + v + ' view has data'); }
    table.set(v, has);
  }
  DERIVED.TAB_DATA = table;
}
function tabHasData(node) {
  if (node.children) return node.children.some(tabHasData);
  return (node.values || []).some(viewHasData);
}
// After the page has drawn the file, so the first view is not held up.
function scheduleTabData() {
  const arc = ARCHIVE;
  setTimeout(() => {
    if (ARCHIVE !== arc) return;
    workOutTabData();
    try { syncTabsTo(document.getElementById('categorySelect').value); } catch (e) { quiet(e); }
  }, 0);
}

// Every node learns its parent and depth, and every category value learns
// which leaf it is in. A value in two leaves would make the tabs ambiguous,
// so the first is used and the tree is written not to do that.
const TAB_BY_ID = new Map();
const TAB_LEAF_FOR = new Map();
(function indexTabTree(nodes, parent) {
  for (const n of nodes) {
    n.parent = parent;
    n.depth = parent ? parent.depth + 1 : 1;
    TAB_BY_ID.set(n.id, n);
    if (n.children) indexTabTree(n.children, n);
    else for (const v of (n.values || [])) if (!TAB_LEAF_FOR.has(v)) TAB_LEAF_FOR.set(v, n);
  }
})(TAB_TREE, null);

// "Components › Text › Labels" -- where a category lives, for the
// Data Fork table and for status text.
function tabTrail(node) {
  const parts = [];
  for (let n = node; n; n = n.parent) parts.unshift(n.label);
  return parts.join(' › ');
}

// `spec` is either {tile} -- an exact tile id -- or {icon} -- a prop type,
// whose fullest early frame is used.
/* The application's art for a tab: the Finder icon its bundle gives a file
   type, or a colour cursor out of its resource fork. Null until the
   application is open, which is most of the time -- the tab row is drawn at
   startup and the fork loads later, if at all -- so every caller falls back
   to the game tile named beside it. loadApplicationFork calls syncTabsTo once
   APP_RSRC is set, and that is what redraws the row with the real icons.

   Both go through rsrcArtifacts rather than the decoders directly, so a tab
   icon and the same resource in the fork gallery can never differ. */
function navIconFromFork(spec) {
  if (!spec || typeof spec !== 'object') return null;
  // The installer's icons come from the installer, which is open before
  // the application's fork is and sometimes instead of it.
  if (spec.installed) { try { const a = installerIcon(spec.installed); if (a) return a; } catch (e) { quiet(e); } }
  // Magpie's, remembered from a Magpie archive opened here, with or without
  // the application, and only while the file open is a patch.
  if (spec.magpie && openFileIsPatch()) { try { const a = magpieIcon(spec.magpie); if (a) return a; } catch (e) { quiet(e); } }
  if (!window.APP_RSRC) return null;
  try {
    if (spec.finder) return finderIconFor(spec.finder);
    if (spec.crsr !== undefined) {
      const fork = window.APP_RSRC;
      const e = (fork.resourcesByType['crsr'] || []).find(x => x.id === spec.crsr);
      if (!e) return null;
      const pic = rsrcArtifacts(fork, 'crsr', e).find(a => a.canvas && a.canvas.width);
      return pic ? pic.canvas : null;
    }
  } catch (e) { quiet(e); }
  return null;
}

function navIconCanvas(spec, px) {
  const c = document.createElement('canvas');
  try {
    const art = navIconFromFork(spec);
    if (art && art.width) {
      c.width = art.width; c.height = art.height;
      const g = c.getContext('2d');
      if (g) g.drawImage(art, 0, 0);
      c.style.cssText = 'width:' + px + 'px;height:' + px + 'px;image-rendering:pixelated;display:block;margin:0 auto';
      return c;
    }
    let tile = null;
    if (typeof spec === 'object' && spec && spec.tile !== undefined) tile = spec.tile;
    else {
      const proptype = (typeof spec === 'object' && spec) ? spec.icon : spec;
      const base = getPropTileList()[proptype];
      if (base === undefined) return c;
      // Pick the frame with the most artwork in it, so an icon is never a blank
      // or half-drawn pose.
      const info = spriteFrameInfo(0, proptype);
      let best = info.present[0] || 0, bestN = -1;
      for (const f of info.present.slice(0, 4)) {
        let n = 0;
        try { const img = resolveTileImage(base + f); if (img) for (const v of img) if (v) n++; } catch (e) { quiet(e); }
        if (n > bestN) { bestN = n; best = f; }
      }
      tile = base + best;
    }
    if (tile !== null) drawTileToCanvas(c, tile, 32);
  } catch (e) { quiet(e); }
  c.style.cssText = 'width:' + px + 'px;height:' + px + 'px;image-rendering:pixelated;display:block;margin:0 auto';
  return c;
}

function optionLabel(v) {
  const sel = document.getElementById('categorySelect');
  for (const o of sel.options) if (o.value === v) return o.textContent;
  return v;
}

function renderTabRow(row, nodes, selectedId) {
  if (!row) return;
  row.innerHTML = '';
  // The fade at the right edge while the row has more past it; see
  // scrollHintWatch. Measured once the tabs are in, at the foot.
  const watched = () => { try { scrollHintWatch(row); } catch (e) { quiet(e); } };
  for (const n of nodes) {
    const b = document.createElement('button');
    // The tab that is open stays on even with nothing in it, which only a
    // link straight to it can reach.
    const off = n.id !== selectedId && !tabHasData(n);
    b.className = 'ftab' + (n.id === selectedId ? ' sel' : '') + (off ? ' off' : n.wip ? ' wip' : '');
    b.id = 'tab_' + n.id;
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', n.id === selectedId ? 'true' : 'false');
    if (off) { b.disabled = true; b.setAttribute('aria-disabled', 'true'); b.title = 'Nothing in the open file for this tab'; }
    else if (n.wip) b.title = 'Not yet linked to the rest. Shows the raw view where there is one';
    // The whole icon spec, not just the tile: a Data tab may give the file
    // type or the cursor its picture comes from, with the tile as the
    // fallback for before the application is open.
    b.appendChild(navIconCanvas({ tile: (n.id === selectedId && n.tileOpen) ? n.tileOpen : n.tile, finder: n.finder, crsr: n.crsr, installed: n.installed, magpie: n.magpie }, 18));
    const t = document.createElement('span');
    t.textContent = n.label;
    b.appendChild(t);
    // The count of edits, on the tab with Build a Patch's Patch
    // Generator (it was on the Changes tab).
    if (n.id === 'tools') {
      const k = document.createElement('span');
      k.className = 'tabBadge';
      k.id = 'changesBadge';
      b.appendChild(k);
    }
    // The release that is open, on the Installer tab, so it is never a
    // question which of several the page is showing.
    if (n.id === 'installer' && installerVersion()) {
      const k = document.createElement('span');
      k.className = 'tabBadge';
      k.id = 'installerVersionBadge';
      k.textContent = installerVersion();
      b.appendChild(k);
    }
    b.onclick = () => selectTab(n.id);
    row.appendChild(b);
  }
  watched();
}

// "1.0.4", from the name of the installer that is open; '' without one.
function installerVersion() {
  const inst = window.INSTALLER;
  const name = inst && (inst.picked || (inst.container && inst.container.name)) || '';
  const m = /\d+(?:\.\d+)+/.exec(name);
  return m ? m[0] : '';
}

// The count of edits on the Tools tab, when that row is showing.
function refreshChangesBadge() {
  const k = document.getElementById('changesBadge');
  if (!k) return;
  const n = (window.EDITED_RESIDS && window.EDITED_RESIDS.size) || 0;
  k.textContent = n ? String(n) : '';
  k.style.display = n ? '' : 'none';
}

function buildTabShell() {
  const shell = document.getElementById('tabShell');
  if (!shell) return;
  syncTabsTo(document.getElementById('categorySelect').value);
}

// Draw the rows and the chip row for the leaf with `v`, without
// changing what is open. pickCategory is this plus the change; parseArchiveBytes
// is this alone, because it renders the gallery itself a moment later and the
// gallery is the expensive part.
function syncTabsTo(v) {
  const shell = document.getElementById('tabShell');
  if (!shell) return;
  const leaf = TAB_LEAF_FOR.get(v);
  const path = [];
  for (let n = leaf; n; n = n.parent) path.unshift(n);
  // Each branch records the tab it was on, so coming back to Components
  // lands where you left it rather than on Text every time.
  for (let i = 0; i + 1 < path.length; i++) path[i].last = path[i + 1].id;
  if (leaf) leaf.lastValue = v;
  shell.setAttribute('data-depth', String(path.length));
  renderTabRow(document.getElementById('tabRow1'), TAB_TREE, path[0] && path[0].id);
  renderTabRow(document.getElementById('tabRow2'), (path[0] && path[0].children) || [], path[1] && path[1].id);
  renderTabRow(document.getElementById('tabRow3'), (path[1] && path[1].children) || [], path[2] && path[2].id);
  refreshChangesBadge();
  const sel = document.getElementById('categorySelect');
  const have = new Set(Array.from(sel.options).map(o => o.value));
  // CHANGES lights Tools and has no chip: it opens the Patch Generator's
  // Patch in Progress, which that page's chip reaches (19 October 2026).
  const vals = leaf ? leaf.values.filter(x => have.has(x) && x !== 'CHANGES') : [];
  const sub = document.getElementById('navSub');
  if (sub) {
    /* A chip shows the section's name and, smaller, its id range; the whole
       label is its title. "Character Action Scripts (0x30xx)" put five chips
       one to a line on a phone; the word Scripts means nothing where every
       section is scripts, and the range is for the reader who wants it
       (the maintainer, 23 September 2026). */
    const chipLabel = x => {
      const full = optionLabel(x);
      const m = /^(.*?)\s*\((0x[0-9A-Fa-f]+x*)\)\s*$/.exec(full);
      const name = (m ? m[1] : full).replace(/\s+Scripts?$/, '') || full;
      return svEsc(name) + (m ? '<span class="navHex">' + svEsc(m[2]) + '</span>' : '');
    };
    // A chip for a view with nothing in the open file is disabled, as its
    // tab would be (tabHasData).
    sub.innerHTML = vals.length > 1 ? vals.map(x =>
      '<button class="navChip' + (x === v ? ' active' : '') + (x !== v && !viewHasData(x) ? ' off" disabled="disabled' : '') + '" data-v="' + x +
      '" title="' + svEsc(optionLabel(x)) + '" onclick="pickCategory(\'' + x + '\')">' + chipLabel(x) + '</button>').join('') : '';
  }
  // One line under the sections describing what the open one contains.
  const note = document.getElementById('navSubNote');
  if (note) {
    const purpose = vals.length > 1 && SUBINDEX_PURPOSE[+v] ? SUBINDEX_PURPOSE[+v][1] : '';
    note.textContent = purpose ? purpose.replace(/\s*--\s*/g, ', ') : '';
    note.style.display = purpose ? '' : 'none';
  }
}

// A tab was clicked. A branch opens on the tab it was last on, or its first;
// a leaf opens on the gallery it was last on, or its first.
function selectTab(id) {
  let node = TAB_BY_ID.get(id);
  if (!node) return;
  while (node.children) node = (node.last && TAB_BY_ID.get(node.last)) || node.children[0];
  const sel = document.getElementById('categorySelect');
  const have = new Set(Array.from(sel.options).map(o => o.value));
  const vals = node.values.filter(x => have.has(x));
  const v = vals.indexOf(node.lastValue) >= 0 ? node.lastValue : vals[0];
  if (v !== undefined) pickCategory(v);
}

function pickCategory(v) {
  const sel = document.getElementById('categorySelect');
  sel.value = v;
  syncTabsTo(v);
  const searchWrap = document.getElementById('searchWrap');
  if (searchWrap) searchWrap.style.display = 'none';
  onCategoryChange();
}

/* A count in a sentence that opens the things it counted, when no search
   query finds exactly them ("127 characters have alignment 0"). The caller
   hands over the chips, one per thing; the link opens the search panel on
   that list, titled with the sentence's words. Kept by title and size,
   so a sheet drawn again reuses its entry rather than adding one. */
window.COUNT_LISTS = window.COUNT_LISTS || [];
function countLink(label, title, chips) {
  if (!chips || !chips.length) return svEsc(label);
  let id = COUNT_LISTS.findIndex(c => c.title === title && c.chips.length === chips.length);
  if (id < 0) id = COUNT_LISTS.push({ title, chips }) - 1;
  else COUNT_LISTS[id].chips = chips;
  return svLink(label, 'showCountList(' + id + ')');
}
// One chip per resource, named as the rest of the site names it.
function resChips(resids) {
  return [...resids].sort((a, b) => a - b).map(r => relChip({ resid: r, main: labelFor(r) || selfNameFor(r) || ('0x' + r.toString(16).toUpperCase()), title: trailForResid(r) }));
}
/* A count's list opens in a dialog (the maintainer, 28 October 2026). It
   opened in the search panel with the box emptied, which read as a search
   that had found these, when no query finds exactly them; a count one
   query does find is a searchFor link and puts the query in the box. A
   chip followed closes the dialog. Where the browser has no <dialog> (the
   harnesses' DOM), the list goes to the search panel. */
function showCountList(id) {
  const c = COUNT_LISTS[id];
  if (!c) return;
  let dlg = document.getElementById('countDialog');
  if (!dlg && document.createElement('dialog').showModal) {
    dlg = document.createElement('dialog');
    dlg.id = 'countDialog';
    dlg.onclick = ev => {
      // A click on the backdrop, or on anything that leads somewhere, closes it.
      if (ev.target === dlg || (ev.target.closest && ev.target.closest('button, a, .sv-chip, .relChip'))) dlg.close();
    };
    document.body.appendChild(dlg);
  }
  if (dlg && dlg.showModal) {
    dlg.innerHTML = '<div class="countHead"><b>' + svEsc(c.title) + '</b><button class="secondary countClose" aria-label="Close">×</button></div>' +
      '<div class="partsStrip">' + c.chips.join('') + '</div>';
    dlg.showModal();
    return;
  }
  setTimeout(() => {
    closeTopPanels();
    openSearch();
    const box = document.getElementById('searchBox');
    if (box) box.value = '';
    const host = document.getElementById('searchResults');
    if (host) host.innerHTML = '<div class="sv-note">' + svEsc(c.title) + '</div><div class="partsStrip">' + c.chips.join('') + '</div>';
    try { window.scrollTo(0, 0); } catch (e) { quiet(e); }
  }, 0);
}
