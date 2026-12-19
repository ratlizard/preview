/* The atlas: the world as one continuous picture, and what the archive locates.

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
   the page after the last of these. File 7 of 14. */

/* ===========================================================================
   The Atlas: the world as one continuous picture
   ===========================================================================
   The World tab's second renderer, and the one this file is moving to. It
   exists because the first one borrowed the map panel -- a thing built, quite
   correctly, around one map at a time -- and then spent 425 lines persuading
   it to behave like a continuous world: a cross-fade, a landing calculation,
   a stack, a hold, four thresholds to cross and two to come back, a second
   copy of the world drawn behind each town, and three separate
   implementations of "keep this layer registered with the map while it
   moves". Every display bug reported against the World tab was in that layer
   rather than in the feature, which is the sign the compensation had outgrown
   the thing it was compensating for.

   What replaces it is a scene rather than a sequence of views.

   ONE COORDINATE SYSTEM. Everything is placed in world squares -- the 256x256
   grid of map 0x8001 -- and the view is three numbers: `x`, `y` and `Z`,
   where a world square is Z screen pixels and world square w lands at
   `x + w*Z`. Every node, every label, every hit test goes through that and
   nothing else.

   A TREE OF PLACED MAPS. The world is the root. Each gateway places its
   destination as a child, scaled by gatewayTransform so its built part covers
   the pictogram the world map draws there. Cademia is not somewhere you go;
   it is a node that becomes large as you approach it.

   REDRAW, DO NOT SLIDE. The whole scene is a couple of dozen drawImage calls,
   so every frame is painted fresh. There is nothing to keep registered, which
   is why the entire class of bug that produced "the labels slide when I pan"
   and "the country splits off to the left" cannot occur here: those were
   layers painted once in screen space and transformed to catch up. Here
   every layer is painted again on every frame.

   NO CROSSING. There is no moment when one map is exchanged for another, so
   there is nothing to fade, nothing to land, nothing to hold, and nothing to
   pop off a stack. Zooming in makes a town bigger; zooming out makes it
   smaller. Which place you are "in" is not state -- it is read off the view
   by whichever node fills it.

   What it deliberately does NOT do is the map panel's job. Walls, roofs,
   marks, walk-the-day, lighting, the PNG export and the prop editor stay in
   Entities > Regions, which is untouched; a square here offers to open its
   map there. This renderer navigates and identifies. That is the seam, and
   keeping it is what makes this a few hundred lines instead of a second copy
   of the panel.
=========================================================================== */

// The old renderer is still here and still works; this switches between them
// so the two can be compared on a real device, which is where every bug in
// this feature has been found. Once the atlas has earned it, the other one
// and its 425 lines of compensation go.
window.ATLAS = (() => {
  try { const v = localStorage.getItem('cythera.atlas'); if (v !== null) return v === '1'; } catch (e) { quiet(e); }
  return true;
})();

/* How many world squares a node's built part covers, and its position in the
   world.

   One function, and that is the point: the miniature's size, the country's
   scale and the landing view were three separate expressions of this same
   transform, two of them disagreed, and the disagreement was the jump on
   entering a town. There is one answer now and everything uses it.

   `s` is world squares per node square; `ox, oy` place node square (0,0) in
   world coordinates. A node point p is therefore at world `ox + p*s`. */
const atlasTransforms = new Map();
function gatewayTransform(gw) {
  if (atlasTransforms.has(gw.port)) return atlasTransforms.get(gw.port);
  let t = null;
  const e = mapRenderFor(gw.destResid, true);
  if (e && e.result) {
    const b = contentBox(gw.destResid) ||
              { x0: 0, y0: 0, x1: e.result.width - 1, y1: e.result.height - 1 };
    const s = 1 / gatewayRatio(gw);
    // The built part's middle sits on the pictogram's middle.
    const pcx = (b.x0 + b.x1 + 1) / 2, pcy = (b.y0 + b.y1 + 1) / 2;
    t = { s,
          ox: (gw.x0 + gw.x1 + 1) / 2 - pcx * s,
          oy: (gw.y0 + gw.y1 + 1) / 2 - pcy * s,
          w: e.result.width, h: e.result.height, ts: e.result.tileSize };
  }
  atlasTransforms.set(gw.port, t);
  return t;
}

/* What a map leads to: the props on it that travel somewhere else.

   propTravelsTo is the same join the world map uses; off the world map it
   reads only the types that are portals anywhere -- a cave, a stair, a
   trapdoor, an arch -- so a `large city` prop standing as a building inside
   Cademia is not mistaken for a way out of it.

   Every one of them, and that is deliberate. This used to keep one mouth per
   destination, on the reasoning that two stairs to the same cellar are one
   place below rather than two -- which is true of the place and false of the
   ground you are standing on. It hid 59 of the archive's 111 passages,
   including three of Pnyx's four stairs, and there is no way to tell from
   the drawing that a ring stands for more than the square it is on. Four
   rings side by side leading to the same map is what the file has, so it is
   what is drawn (the maintainer, 8 September 2026).

   The 44 passages whose zoneport lands on the map they are already on are
   kept for the same reason: they are ways through, the two ends are usually
   nowhere near each other, and Pnyx's five are what raised this. All 44 are
   on maps below ground -- the Iron Mine's ladders, the Volcano's holes, the
   Sewers, Pnyx upstairs -- so the surface filter in atlasMouths never meets
   one. Taking one moves within the map rather than down a level:
   atlasCrossWithin. */
/* The ways a map's eggs make, 23 September 2026. A crack, a mousehole, a
   tight or secret passage has no class that travels: the zone change is an
   egg's. TGameViewer::DrawRoutine walks the eggs, and a kind-1 egg whose
   rectangle the hero stands in sends him through its zoneport (the argument)
   with GoToLocation, a kind-4 egg calls ChangeZone with its argument, a map.
   So a hidden way is the egg, and the passage drawn on it is its picture.

   Each is { x, y, rect, dest, name, kind }: dest is where it lands (for a
   kind-4 egg the destination map's entry square is not in the egg, so
   its centre stands in), and kind is the concealed thing drawn on the
   egg's rectangle (and then `hidden` is set), or failing that whatever is
   drawn on the egg's square, or "way". Ways within the same
   map -- Pnyx's floors, the slime pits below Cademia -- are kept; the atlas
   leaves them out since they go nowhere else. */
function mapEggWays(resid) {
  const cache = DERIVED.EGG_WAYS || (DERIVED.EGG_WAYS = new Map());
  if (cache.has(resid)) return cache.get(resid);
  const out = [];
  try {
    const raw = getResourceBytes(ARCHIVE, resid + 0x100);
    const recs = raw ? parseDelverPropList(smartDecrypt(raw, resid + 0x100).data) : [];
    for (const g of recs) {
      if (g.flags !== 0x42 || (g.aspect !== 1 && g.aspect !== 4)) continue;
      let dest = null;
      if (g.aspect === 1) dest = zoneportInfo(g.proptype);
      else if (refExists(0x8000 + g.proptype)) {
        const mr = mapRenderFor(0x8000 + g.proptype, false);
        const w = mr && mr.result ? mr.result.width : 0, h = mr && mr.result ? mr.result.height : 0;
        dest = { resid: 0x8000 + g.proptype, x: w >> 1, y: h >> 1, name: labelFor(0x8000 + g.proptype) || '' };
      }
      if (!dest || !refExists(dest.resid)) continue;
      const q = eggRect(g);
      let kind = null, onSquare = null;
      for (const r of recs) {
        if (r.flags === 0x42 || r.flags === 0x44 || r.flags === 0xFF || (r.flags & 0x58)) continue;
        if (r.x < q.left || r.x > q.right || r.y < q.top || r.y > q.bottom) continue;
        if (isConcealedProp(r.proptype)) { kind = (propDisplayName(r.proptype) || '').toLowerCase(); break; }
        if (!onSquare && r.x === g.x && r.y === g.y) onSquare = (propDisplayName(r.proptype) || '').toLowerCase() || null;
      }
      out.push({ x: g.x, y: g.y, rect: q, dest, egg: g, hidden: !!kind,
                 name: zoneNameFor(dest.resid) || dest.name,
                 kind: kind || onSquare || 'way' });
    }
  } catch (e) { quiet(e); }
  cache.set(resid, out);
  return out;
}
/* The ravines a travelling prop stands on the edge of. The Harpy Abyss is a
   line of cracks with no class and no egg; the way down is the rock
   outcropping on its edge, whose Use -- once the rope's UseOn has tied the
   rope to it, setting its aspect to 1 -- calls ChangeZone through its Data3.
   So every square of a run of cracks (eight-connected) that touches such a
   prop leads to it. Returns { x, y, kind, name, dest } or null. */
function ravineWayAt(resid, tx, ty) {
  const cache = DERIVED.RAVINES || (DERIVED.RAVINES = new Map());
  if (!cache.has(resid)) {
    const by = new Map();
    try {
      const raw = getResourceBytes(ARCHIVE, resid + 0x100);
      const recs = raw ? parseDelverPropList(smartDecrypt(raw, resid + 0x100).data) : [];
      const cracks = new Set();
      for (const r of recs) if (r.flags !== 0x42 && r.flags !== 0x44 && r.flags !== 0xFF && /(^|\s)crack$/.test((propDisplayName(r.proptype) || '').toLowerCase())) cracks.add(r.x + ',' + r.y);
      const ways = mapDescents(resid).filter(d => !d.egg);
      const seen = new Set();
      for (const start of cracks) {
        if (seen.has(start)) continue;
        const comp = [], stack = [start]; seen.add(start);
        while (stack.length) {
          const k = stack.pop(); comp.push(k);
          const [x, y] = k.split(',').map(Number);
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const n = (x + dx) + ',' + (y + dy);
            if (cracks.has(n) && !seen.has(n)) { seen.add(n); stack.push(n); }
          }
        }
        const way = ways.find(d => comp.some(k => { const [x, y] = k.split(',').map(Number); return Math.abs(x - d.x) <= 1 && Math.abs(y - d.y) <= 1; }));
        if (way) for (const k of comp) by.set(k, { x: way.x, y: way.y, kind: way.kind, name: way.name, dest: way.dest });
      }
    } catch (e) { quiet(e); }
    cache.set(resid, by);
  }
  return cache.get(resid).get(tx + ',' + ty) || null;
}
function mapDescents(resid) {
  const out = [];
  // The eggs' ways to another map first, so a prop that travels to the same
  // place from the same square (Land King Hall's arch) is not listed twice.
  for (const w of mapEggWays(resid)) if (w.dest.resid !== resid) out.push({ dest: w.dest, x: w.x, y: w.y, name: w.name, kind: w.kind, egg: true });
  try {
    const raw = getResourceBytes(ARCHIVE, resid + 0x100);
    if (!raw) return out;
    for (const r of parseDelverPropList(smartDecrypt(raw, resid + 0x100).data)) {
      if (!r.onMap || r.flags === 0xFF || (r.flags & 0x58)) continue;
      if (r.flags === 0x42 || r.flags === 0x44) continue;
      const dest = propTravelsTo(r, resid);
      if (!dest || !refExists(dest.resid)) continue;
      if (out.some(d => d.egg && d.dest.resid === dest.resid && Math.abs(d.x - r.x) <= 1 && Math.abs(d.y - r.y) <= 1)) continue;
      out.push({ dest, x: r.x, y: r.y,
                 name: zoneNameFor(dest.resid) || dest.name,
                 kind: (propDisplayName(r.proptype) || 'way down').toLowerCase() });
    }
  } catch (e) { quiet(e); }
  return out;
}

/* ---------------------------------------------------------------------------
   What the archive locates, and what it does not
   ---------------------------------------------------------------------------
   A map header's four edge fields say where walking off each side puts you.
   Where one of them lands on the world map, the archive is making a spatial
   statement -- *this map is contiguous with the world at that square* -- and
   that is what makes it placeable. 23 of the 42 maps say it: every town,
   farm, vineyard, ruin and stronghold, the Sitia bridge, and a couple whose
   names are misleading (the Underground under Catamarca and Pnyx upstairs
   both have edges to the world).

   The other 17 say nothing of the kind. Land King Hall, the Sewers, the Iron
   Mine, the Volcano, the Tomb, the Caves, Below Cademia, the Dungeon, the
   Cove: what the archive gives for each is a doorway, not an extent. A stair
   shows where you go in, not where the place reaches, and the Sewers do not
   lie under any particular nine squares of Cademia.

   So the atlas places what the archive locates and no more. The rest is
   reached through it rather than drawn in it -- see atlasDescend. An earlier
   version put all 37 into the scene at an invented scale, and the invented
   part was visible: it is the difference between a map and a graph, and
   drawing a graph as a map is a claim the file does not support.
--------------------------------------------------------------------------- */
const locatedCache = new Map();
function mapWorldAnchor(resid) {
  if (locatedCache.has(resid)) return locatedCache.get(resid);
  let anchor = null;
  try {
    const raw = getResourceBytes(ARCHIVE, resid);
    if (raw) {
      let { data, wasDecrypted } = smartDecrypt(raw, resid);
      let m = parseDelverMap(data);
      if (!m) { const alt = wasDecrypted ? raw : decryptResource(raw, resid); m = parseDelverMap(alt); }
      if (m) {
        for (const idx of [m.exitZoneportNorth, m.exitZoneportEast,
                           m.exitZoneportSouth, m.exitZoneportWest]) {
          if (!idx) continue;
          const z = zoneportInfo(idx);
          if (z && z.resid === WORLD_MAP_RESID) { anchor = { x: z.x, y: z.y }; break; }
        }
      }
    }
  } catch (e) { quiet(e); }
  locatedCache.set(resid, anchor);
  return anchor;
}
function mapIsLocated(resid) { return !!mapWorldAnchor(resid); }

/* Located is not the same as on the surface, and the difference was
   visible: Scylla Temple, whose edge exit does land on the world, was drawn
   spread over the ground beside its cave mouth, and the Sitia bridge, which
   nothing on the world map draws, was placed at the square its edge names
   and looked off-centre because that square is not its middle.

   Three things in the archive settle it, and a map must have all three
   to be drawn on the world. Its edge leads to the world (located). Its
   entry script sets a landscape strip rather than one of the engine's
   backdrops -- a horizon is what the player sees from an outdoor place,
   and the Temple's script sets -16, a backdrop, which is the file marking it
   "inside". And the world map draws it, with a pictogram that is a place
   rather than a way in: a town, a ruin, a farm; not a cave mouth or a hole,
   which the world draws where something is entered, not where it lies.

   Everything else is reached through a mouth, the bridge included: a ring
   on the square the archive does give, and a step. That is what the
   maintainer asked for on 5 September 2026 -- treat it like a tunnel rather
   than mask the data -- and it is how the file reads. 17 maps make the
   surface; 6 others that are located are kept off it: the Temple, Harpy Abyss, the bridge,
   Pnyx upstairs, Tavara without its fortress, and the underground under
   Catamarca. The mouths are named from the editor's list where it has a
   name (editorZoneName), since the scripts call Tavara without its
   fortress "Cythera" and the Harpy Abyss "Mountains". */
// A mineshaft is not here: the Mining Camp is an outdoor camp around one,
// with a horizon in its script, and the shaft is how the world draws it.
// Land King Hall is drawn by an arch, and it is an interior by the file's
// other two tests as well: its entry script sets a backdrop (-1), and its
// header's exits do not land on the world. So it is a mouth, named from
// its script "Land King Hall", and its hall is entered through it.
const ENTRANCE_PICTOGRAMS = /cave|hole|stair|trapdoor|door|arch|ladder/;
const surfaceCache = new Map();
function mapIsSurface(resid) {
  if (surfaceCache.has(resid)) return surfaceCache.get(resid);
  let on = false;
  try {
    if (mapIsLocated(resid)) {
      const gw = worldGateways().find(g => g.destResid === resid);
      const land = zoneLandscapeArg(resid & 0xFF);
      on = !!gw && !ENTRANCE_PICTOGRAMS.test(gw.kind) && (land === null || land === undefined || land >= 0);
    }
  } catch (e) { on = false; }
  surfaceCache.set(resid, on);
  return on;
}

/* A map that is another state of a place the world draws (28 September 2026).

   Tavara's island is two maps. The world's pictogram leads to the
   fortress, zone 36, which its script titles Stronghold; zone 37 is the
   island without it, located at the same square by its edge exits and led
   to by nothing on the world. What joins them is the fortress's Enter
   (0x1424): without the hero's flag 28 it prints "As you approach the
   building, it shimmers and then fades." and sends him to zone 37 instead
   (the portal's Use, 0x1001, does the same on the way in). By the rule
   above zone 37 was a mouth on its edge square, a ring like a tunnel's,
   which the maintainer queried the same day; his call was to draw the
   fortress, as the world's pictogram does, and offer the island without it
   from the island's card, drawn in the fortress's place.

   So it is read, not listed: a surface place's zone script whose
   ChangeZone sends the hero to a map located at the place's world
   square, behind a test of one of the hero's flags, makes that map the
   place's other state. The flag's number is read with where it was read,
   so the card links it to its line; the game's line about it is the
   string between the test and the move. */
function mapStates() {
  if (DERIVED.MAP_STATES) return DERIVED.MAP_STATES;
  const out = new Map();                    // either map -> the pair
  try {
    const sc = surfaceScene();
    for (const node of (sc ? sc.nodes : [])) {
      if (!node.depth) continue;
      const here = mapWorldAnchor(node.resid);
      const entry = typeof dvmScriptEntry === 'function' ? dvmScriptEntry(0x1400 + (node.resid & 0xFF)) : null;
      if (!here || !entry) continue;
      const ops = dvmOpsOf(entry);
      for (let i = 0; i + 2 < ops.length; i++) {
        if (ops[i].text !== 'sys ChangeZone') continue;
        const zp = dvmNum(ops[i + 2]);
        const z = zp === null ? null : zoneportInfo(zp);
        if (!z || z.resid === node.resid || !refExists(z.resid) || mapIsSurface(z.resid)) continue;
        const there = mapWorldAnchor(z.resid);
        if (!there || there.x !== here.x || there.y !== here.y) continue;
        // The flag test before it, in the same function.
        let flag = null, without = false, message = '';
        for (let j = i - 1; j >= 0 && ops[j].obj === ops[i].obj; j--) {
          const str = /^string(?:\(implicit\))? "([\s\S]*)"$/.exec(ops[j].text);
          if (str && !message) message = str[1].replace(/\\n/g, ' ').trim();
          if (ops[j].text === 'sys TestFlag' && ops[j + 1] && /^global PlayerCharacter\b/.test(ops[j + 1].text)) {
            flag = dvmVal(entry.resid, ops[j + 2]);
            without = !!(ops[j + 3] && ops[j + 3].text === 'end' && ops[j + 4] && ops[j + 4].text === 'not');
            break;
          }
        }
        if (!flag) continue;
        const pair = { place: node.resid, other: z.resid, flag, without, message, at: { resid: entry.resid, at: ops[i].at } };
        out.set(node.resid, pair);
        out.set(z.resid, pair);
        break;
      }
    }
  } catch (e) { quiet(e, 'the maps that are another state of a place'); }
  return (DERIVED.MAP_STATES = out);
}
/* What gives the hero a flag while worn: the classes whose Wear sets it,
   by number or from the item's Data2, and for the second kind the
   placed items with that number. Names of the item types, for the
   card; none found adds nothing to it. */
function flagGivenByWearing(flag) {
  const cache = DERIVED.WORN_FLAGS || (DERIVED.WORN_FLAGS = new Map());
  if (cache.has(flag)) return cache.get(flag);
  const types = new Set();
  try {
    const fromData2 = [];
    for (let pt = 1; pt < 1024; pt++) {
      const entry = dvmScriptEntry(0x1000 + pt);
      if (!entry) continue;
      const raw = getResourceBytes(ARCHIVE, 0x1000 + pt);
      const names = raw ? dvmSlotNames(smartDecrypt(raw, 0x1000 + pt).data, 0x1000 + pt) : new Map();
      let wear = null;
      for (const [off, n] of names) if (n === 'Wear') wear = off;
      if (wear === null) continue;
      const ops = dvmOpsOf(entry).filter(o => o.obj === wear);
      if (dvmSeqFirst(ops, [/^sys SetFlag$/, /^arg Arg01$/, /^arg Arg00$/, /^get_field data2\b/])) fromData2.push(pt);
      const lit = dvmSeqFirst(ops, [/^sys SetFlag$/, /^arg Arg01$/, DVM_NUM]);
      if (lit && dvmNum(lit[2]) === flag) types.add(pt);
    }
    if (fromData2.length) {
      const data2Types = new Set(fromData2);
      for (let n = 1; n < 0x100; n++) {
        const raw = getResourceBytes(ARCHIVE, 0x8100 + n);
        if (!raw) continue;
        for (const r of parseDelverPropList(smartDecrypt(raw, 0x8100 + n).data))
          if (data2Types.has(r.proptype) && r.d2 === flag) types.add(r.proptype);
      }
    }
  } catch (e) { quiet(e, 'what gives flag ' + flag + ' while worn'); }
  const out = Array.from(types).map(pt => propDisplayName(pt)).filter(Boolean);
  cache.set(flag, out);
  return out;
}
/* Draw a place in its other state, or back. The scene has one node per
   place; it is swapped for a copy that draws the other map through the
   same transform (the two are the same size, or the pair is not offered),
   so every cache keyed by map sees a different map and nothing else has
   to change. */
function atlasShowState(resid) {
  const pair = mapStates().get(resid);
  const sc = DERIVED.ATLAS_SCENE;
  if (!pair || !sc) return;
  const i = sc.nodes.findIndex(n => n.resid === pair.place || n.resid === pair.other);
  if (i < 0) return;
  const cur = sc.nodes[i];
  const to = cur.resid === pair.place ? pair.other : pair.place;
  const base = cur.base || cur;
  let node = base;
  if (to !== base.resid) {
    const e = mapRenderFor(to, true);
    if (!e || !e.result || e.result.width !== base.w || e.result.height !== base.h) return;
    node = Object.assign({}, base, { resid: to, gw: Object.assign({}, base.gw, { destResid: to }),
                                     name: atlasMapName(to) || base.name, ts: e.result.tileSize,
                                     key: base.key + ':' + to, base, _mouths: undefined });
    buildThumbsFor(node.gw, [THUMB_LEVELS[0]]);
  }
  sc.nodes[i] = node;
  window.ATLAS_SEL = null;
  paintAtlas();
}
// The card's line for a place with another state, or ''.
function atlasStateCard(resid) {
  const pair = mapStates().get(resid);
  if (!pair) return '';
  const showing = resid === pair.other, to = showing ? pair.place : pair.other;
  const toName = atlasMapName(to) || ('map 0x' + to.toString(16));
  const fname = dvmFlagName(pair.flag.v);
  const flag = 'flag ' + srcNum(pair.flag) + (fname ? ' (' + svEsc(fname) + ')' : '');
  const worn = flagGivenByWearing(pair.flag.v);
  const give = worn.length ? ' ' + svEsc('A ' + worn.join(' or a ') + ' gives the flag while worn.') : '';
  const has = pair.without ? 'without' : 'with';
  const text = showing
    ? 'The game shows this place ' + has + ' ' + flag + ' in place of ' + svEsc(atlasMapName(pair.place) || '') + '.'
    : (pair.without ? 'Without ' : 'With ') + flag + ' the game puts the hero in ' + svEsc(toName) + ' instead' +
      (pair.message ? ': ' + svEsc('“' + pair.message + '”') : '.');
  return '<div class="inspCard"><span class="inspDim">' + text + give + '</span>' +
         '<div class="inspActs">' + svLink('Show ' + toName, 'atlasShowState(' + resid + ')') + '</div></div>';
}

/* The surface: the world, and the maps the archive puts on it.

   A gateway's pictogram gives both a position and an extent, and those are
   preferred. A located map with no pictogram -- the bridge, Pnyx upstairs --
   is placed at the world square its edge exit gives, at the measured
   median scale, because the archive gives where it is even though nothing
   on the world map draws it. */
function surfaceScene() {
  if (DERIVED.ATLAS_SCENE) return DERIVED.ATLAS_SCENE;
  const nodes = [];
  const world = mapRenderFor(WORLD_MAP_RESID, true);
  if (!world || !world.result) return null;
  const root = { resid: WORLD_MAP_RESID, gw: null, s: 1, ox: 0, oy: 0,
                 w: world.result.width, h: world.result.height,
                 ts: world.result.tileSize, name: 'Cythera', depth: 0, key: 'w' };
  nodes.push(root);
  const placed = new Set([WORLD_MAP_RESID]);
  for (const gw of worldGateways()) {
    if (!mapIsSurface(gw.destResid) || placed.has(gw.destResid)) continue;
    const t = gatewayTransform(gw);
    if (!t) continue;
    placed.add(gw.destResid);
    nodes.push({ resid: gw.destResid, gw, s: t.s, ox: t.ox, oy: t.oy,
                 w: t.w, h: t.h, ts: t.ts, name: atlasMapName(gw.destResid) || gw.name, depth: 1,
                 key: 'g' + gw.port });
  }
  // A located map with no pictogram was once placed here at the square
  // its edge names, at the median scale. It is a mouth now (atlasMouths):
  // the square is the file's, the extent was ours.
  nodes.sort((a, b) => a.depth - b.depth);
  return (DERIVED.ATLAS_SCENE = { root, nodes, surface: true });
}

/* A place the archive does not locate, shown alone.

   One node, at its native scale, filling the view -- because there is no honest
   answer to where it sits and the right thing is not to imply one. How you
   got here is written in the strip rather than drawn on the ground. */
const belowScenes = new Map();
function belowScene(resid) {
  if (belowScenes.has(resid)) return belowScenes.get(resid);
  const e = mapRenderFor(resid, true);
  let sc = null;
  if (e && e.result) {
    const root = { resid, gw: null, s: 1, ox: 0, oy: 0,
                   w: e.result.width, h: e.result.height, ts: e.result.tileSize,
                   name: atlasMapName(resid),
                   depth: 0, key: 'b' + resid };
    sc = { root, nodes: [root], surface: false };
  }
  belowScenes.set(resid, sc);
  return sc;
}

/* Where you are: the surface, or somewhere reached through it.

   A stack, because the underworld is a graph and going two mouths deep is an
   ordinary thing to do. It is state, but it is the only state in this
   renderer -- and it is honest state, because "which unlocated map am I
   looking at" genuinely is not derivable from a position on the world. */
DERIVED.ATLAS_BELOW = [];
function atlasBelowTop() {
  const st = DERIVED.ATLAS_BELOW;
  return (st && st.length) ? st[st.length - 1] : null;
}
function atlasScene() {
  const b = atlasBelowTop();
  return b ? belowScene(b.resid) : surfaceScene();
}

/* What the atlas calls a map: the name the game shows the player, read off
   the map's entry script (zoneNameFor), and only where that name is shared
   by more than one map in the archive -- two "Ruins", two "Caves" -- the
   editor's more specific name after it, so "Caves · Harpy Cave". The
   editor's list is the file's too, but it is not what the player sees:
   its "LKH" is the game's "Land King Hall". */
let atlasNameCounts = null;
function atlasMapName(resid) {
  const own = zoneNameFor(resid) || null;
  if (!own) return editorZoneName(resid) || labelFor(resid) || ('0x' + resid.toString(16));
  if (!atlasNameCounts) {
    atlasNameCounts = new Map();
    for (let n = 0; n < 0x100; n++) {
      const r = 0x8000 | n;
      let nm = null;
      try { if (refExists(r)) nm = zoneNameFor(r); } catch (e) { quiet(e); }
      if (nm) atlasNameCounts.set(nm, (atlasNameCounts.get(nm) || 0) + 1);
    }
  }
  // A shared name is never doubled up. With the outside names on (the
  // default) the editor's one stands in for it; off, the game's name stands,
  // twice on the map if that is what the game has.
  if ((atlasNameCounts.get(own) || 0) > 1 && window.SHOW_BUILTIN_LABELS) {
    const ez = editorZoneName(resid);
    if (ez && ez.toLowerCase() !== own.toLowerCase()) return ez;
    const lb = labelFor(resid);
    if (lb && lb.toLowerCase() !== own.toLowerCase()) return lb;
  }
  return own;
}

/* The mouths on a node: the ways from it into somewhere the archive does not
   locate. Drawn as a ring and a name where the node is big enough to see
   them, and that is the whole of the affordance -- a mouth is a connection,
   so it has a mark rather than a place. */
function atlasMouths(node) {
  if (node._mouths) return node._mouths;
  // On the surface a place's exits to the world are the edge of the place,
  // not rings. Below ground every way out is a ring: down into somewhere
  // deeper, or up -- to the world, to a surface place, or back to the map
  // you came through -- and the ring shows which.
  const onSurface = !!(DERIVED.ATLAS_SCENE && DERIVED.ATLAS_SCENE.nodes.includes(node));
  const from = atlasBelowTop();
  const out = mapDescents(node.resid)
    .filter(d => onSurface ? (!mapIsSurface(d.dest.resid) && d.dest.resid !== WORLD_MAP_RESID) : true)
    .map(d => Object.assign({}, d, {
      // A ring that lands on the map you are already standing on is named by
      // the square it lands on: repeating the map's name beside every one
      // of them adds nothing, and the square is the fact the file gives.
      name: d.dest.resid === node.resid ? (d.dest.x + ', ' + d.dest.y)
                                        : (atlasMapName(d.dest.resid) || d.name),
      within: d.dest.resid === node.resid,
      up: !onSurface && d.dest.resid !== node.resid &&
          (d.dest.resid === WORLD_MAP_RESID || mapIsSurface(d.dest.resid) || (from && d.dest.resid === from.fromResid))
    }));
  // On the world, the maps whose edge leads here but which the world draws
  // nothing for -- the bridge, Pnyx upstairs -- are mouths at that square:
  // the one thing the file gives about where they are.
  // This branch renders every below-ground map with a world anchor, to find
  // the square a ring should land on, and the answer is memoised on the node
  // with nothing anywhere to invalidate it. So it is all or nothing: built
  // while the view is moving it would cache a SHORT list of rings for the
  // rest of the session. While busy, hand back what is already built and
  // store nothing.
  if (node.resid === WORLD_MAP_RESID && atlasInMotion()) return node._mouths || [];
  if (node.resid === WORLD_MAP_RESID) {
    const have = new Set(out.map(d => d.dest.resid));
    // A map some surface place already leads down into -- the springs under
    // Catamarca, the upstairs of Pnyx -- is that place's ring, not a ring
    // out on the world at the square its edge exit happens to give.
    try {
      const sc = DERIVED.ATLAS_SCENE;
      if (sc) for (const n of sc.nodes) if (n.depth) for (const d of mapDescents(n.resid)) have.add(d.dest.resid);
    } catch (e) { quiet(e); }
    for (let n = 0; n < 0x100; n++) {
      const resid = 0x8000 | n;
      if (resid === WORLD_MAP_RESID || have.has(resid) || !refExists(resid)) continue;
      if (mapIsSurface(resid)) continue;
      // Another state of a place drawn here is shown from its card instead.
      if (mapStates().has(resid)) continue;
      const a = mapWorldAnchor(resid);
      if (!a) continue;
      const e = mapRenderFor(resid, true);
      if (!e || !e.result) continue;
      out.push({ x: a.x, y: a.y,
                 dest: { resid, x: Math.floor(e.result.width / 2), y: Math.floor(e.result.height / 2) },
                 name: atlasMapName(resid),
                 kind: 'map’s edge' });
    }
  }
  // A ring is named for where it goes and nothing further. It used to add
  // the ways on from there -- "Harpy Abyss, then Harpy Cave" (19 September
  // 2026) -- which read as two places at one hole, and on 22 September the
  // maintainer asked for the place alone.
  for (const m of out) m.label = m.name;
  return (node._mouths = out);
}

// Where a node lands on screen
// Where a node lands on screen, in pixels, at the current view.
function atlasRect(node, view) {
  return { x: view.x + node.ox * view.Z, y: view.y + node.oy * view.Z,
           w: node.w * node.s * view.Z, h: node.h * node.s * view.Z };
}

// Screen pixels per square of this node's map -- what sets the
// resolution it is worth drawing at, and whether it is worth drawing at all.
function atlasNodePpt(node, view) { return node.s * view.Z; }

/* The view. Three numbers, and every other position on screen is derived. */
const atlasView = { x: 0, y: 0, Z: 2, dragging: false, lastX: 0, lastY: 0, touching: false };

// The whole world in the panel, which is where a visit starts: the island
// rather than the square map it sits in, so the sea around it is cropped
// (atlasLandBounds). A map below ground is fitted whole.
function atlasFit() {
  const vp = document.getElementById('atlasViewport');
  const sc = atlasScene();
  if (!vp || !sc || vp.clientWidth < 40) return;
  const vw = vp.clientWidth, vh = vp.clientHeight;
  const b = (sc.surface && atlasLandBounds()) || { x0: 0, y0: 0, x1: sc.root.w, y1: sc.root.h };
  const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
  atlasView.Z = Math.min(vw / bw, vh / bh);
  atlasView.x = (vw - bw * atlasView.Z) / 2 - b.x0 * atlasView.Z;
  atlasView.y = (vh - bh * atlasView.Z) / 2 - b.y0 * atlasView.Z;
}
/* The island's extent on the world map, in squares, with a margin of sea.
   The sea is whatever the map's outermost ring is drawn with, and the land
   every square drawn with anything else; the world is 256 squares a side
   and the island a narrow thing in the middle of it, so fitting the square
   put two thirds of a phone's picture in water (the maintainer, 22
   September 2026: the world did not use the height of the screen). Null
   when the ring is not all one kind of thing or nothing else is found. */
function atlasLandBounds() {
  if (DERIVED.ATLAS_LAND !== undefined) return DERIVED.ATLAS_LAND;
  let out = null;
  try {
    const m = mapRenderFor(WORLD_MAP_RESID, true).result.m;
    const W = m.width, H = m.height, sea = new Set();
    for (let x = 0; x < W; x++) { sea.add(mapTileAt(m, x, 0)); sea.add(mapTileAt(m, x, H - 1)); }
    for (let y = 0; y < H; y++) { sea.add(mapTileAt(m, 0, y)); sea.add(mapTileAt(m, W - 1, y)); }
    let x0 = W, y0 = H, x1 = -1, y1 = -1;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (sea.has(mapTileAt(m, x, y))) continue;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    const pad = 4;
    if (x1 >= 0 && sea.size <= 8) out = { x0: Math.max(0, x0 - pad), y0: Math.max(0, y0 - pad), x1: Math.min(W, x1 + 1 + pad), y1: Math.min(H, y1 + 1 + pad) };
  } catch (e) { quiet(e); }
  return (DERIVED.ATLAS_LAND = out);
}

/* The most a node is worth magnifying: its art is 32 pixels a square, so
   past twice that there is nothing further in the file to show. The zoom
   stops where the deepest thing under the middle of the view runs out.

   atlasMaxZ is the ceiling anywhere in the scene, the deepest place's;
   the animations into a town use it. atlasMaxZAt is the ceiling at one
   point of the screen, the deepest node whose map covers it, and is what
   a pinch, the wheel and the slider stop at. Until 16 October 2026 they
   stopped at atlasMaxZ, which the comment above never meant: a town is
   put into the world at a twentieth to a thirtieth of a square, so the
   scene's ceiling was some 1,700 px a world square, and the zoom went on
   over open country long after the world's art ran out, through a screen
   of a mountain's red fringe into a wash of magnified grass (the
   maintainer, on his phone, past about 95 px a square). */
function atlasMaxZ() {
  const sc = atlasScene();
  if (!sc) return 64;
  const cap = window.ATLAS_TUNE.maxPpt;
  let best = cap;                                 // the world itself
  for (const n of sc.nodes) if (n.depth) best = Math.max(best, cap / n.s);
  return best;
}
function atlasMaxZAt(px, py) {
  const sc = atlasScene();
  if (!sc) return 64;
  const cap = window.ATLAS_TUNE.maxPpt;
  let best = cap;
  for (const n of sc.nodes) {
    if (!n.depth) continue;
    const r = atlasRect(n, atlasView);
    if (px >= r.x && px < r.x + r.w && py >= r.y && py < r.y + r.h) best = Math.max(best, cap / n.s);
  }
  return best;
}
/* How far the view is past the world's art, 0 to 1: 0 up to maxPpt (64 px
   a world square), 1 from a quarter past it (80). The zoom goes past 64
   only over a place (atlasMaxZAt), and there the world would be drawn
   past its art: its one square for the place, blown up to fill the
   screen around it, which on a phone was a field of dark red, and, while
   the render was still on its way, the mountains beside it (the
   maintainer, 16 October 2026, at Inner Brotherhood Hall at 133 px a
   square). So as this rises the world fades out (paintAtlas), and the
   place is drawn whole, from its render with its unbuilt margin and its
   border, whatever its size on screen (drawAtlasNode, drawWithMargin,
   atlasBorderAlpha): the place's ground, the game's repeat of its edge
   past that, and black where a place has neither.

   Over 64 to 128, eased at both ends: from 64 to 80 at first, which the
   maintainer found jarring the same night. And not at all while the view
   goes through a hole (atlasHoleAnimateTo): the fall into a cave's mouth
   and the rise out of one zoom far past the world's art on purpose, into
   the mouth's sprite, and with the world faded they turned grey well
   before it. */
function atlasPastArt() {
  if (window._atlasHole) return 0;
  const cap = window.ATLAS_TUNE.maxPpt;
  const t = Math.max(0, Math.min(1, (atlasView.Z - cap) / cap));
  return t * t * (3 - 2 * t);
}
// The slider's top: the ceiling at the middle of the view, or the zoom
// already reached when that is higher, so the thumb never stands past
// its end.
function atlasSliderMaxZ() {
  const vp = document.getElementById('atlasViewport');
  const at = vp && vp.clientWidth > 40 ? atlasMaxZAt(vp.clientWidth / 2, vp.clientHeight / 2) : atlasMaxZ();
  return Math.max(at, atlasView.Z);
}

/* Draw the scene.

   Every frame, from scratch, in one pass. A node is drawn from the smallest
   picture that is at least as big as it needs to be -- the two thumbnail
   levels, then its whole render, then its native art a window at a time -- and
   fades in over the pictogram it stands on as it becomes large enough to read.
   That fade is the only threshold left in the renderer. */
/* The numbers that set how the atlas behaves.

   TEMPORARY in this form: they are constants in spirit and are written here
   as defaults, but every one of them is a "does this feel right on a real
   screen" question, so while they are being settled they live in an object
   were moved on a real screen before they were settled. */
const ATLAS_TUNE_DEFAULTS = {
  nodeFadeFrom: 8,       // px across: a place begins to replace its pictogram
  nodeFadeTo: 90,        // px across: and has fully replaced it
  mouthAt: 7,            // px per square before a place's mouths are ringed
  animMs: 1000,          // ms: the fall into a mouth, and the rise out of it
  peopleAt: 6,           // px per square before the inhabitants are drawn
  maxPpt: 64             // px per square: the most magnification worth having
};
// Settled by the maintainer on a real screen, 9 September 2026 (8, 90, 7,
// 1000, 6, 64), and the strip that moved them is gone. They stay in one
// object because the smoke test moves nodeFadeFrom to prove the fade.
window.ATLAS_TUNE = Object.assign({}, ATLAS_TUNE_DEFAULTS);
function paintAtlas() {
  const vp = document.getElementById('atlasViewport');
  const cv = ensureAtlasCanvas();
  const sc = atlasScene();
  if (!vp || !cv || !sc) return;
  const vw = vp.clientWidth, vh = vp.clientHeight;
  if (vw < 40 || vh < 40) return;
  // Two device pixels per CSS pixel at rest, one while a finger is down: a
  // phone's screen is three, and painting the scene four times over per
  // frame is what it could not keep up with. The moment the finger lifts
  // the scene is painted sharp again (setupAtlasInteraction).
  const dpr = atlasView.touching ? 1 : Math.min((typeof devicePixelRatio !== 'undefined' && devicePixelRatio) || 1, 2);
  atlasDpr = dpr;
  if (cv.width !== Math.round(vw * dpr) || cv.height !== Math.round(vh * dpr)) {
    cv.width = Math.round(vw * dpr); cv.height = Math.round(vh * dpr);
    cv.style.width = vw + 'px'; cv.style.height = vh + 'px';
  }
  const ctx = cv.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  paintAtlasGround(ctx, vw, vh);

  // The tiles of native art this paint draws, and the ones it lists to be
  // made (paintAtlasTiles).
  atlasTileSerial++;
  atlasTileQueue = [];
  const drawn = [], items = [];
  for (const node of sc.nodes) {
    const r = atlasRect(node, atlasView);
    const ppt = atlasNodePpt(node, atlasView);
    // Below a couple of pixels a square there is nothing to see and the
    // pictogram the parent draws is the better picture.
    if (node.depth && r.w < window.ATLAS_TUNE.nodeFadeFrom) continue;
    // Past the world's art the world fades out, and then is not drawn.
    if (!node.depth && atlasPastArt() >= 1) continue;
    const alpha = !node.depth ? 1 - atlasPastArt()
      : Math.max(0, Math.min(1, (r.w - window.ATLAS_TUNE.nodeFadeFrom) /
                (window.ATLAS_TUNE.nodeFadeTo - window.ATLAS_TUNE.nodeFadeFrom)));
    // A town's border reaches the screen's edge, so it is needed while the
    // town itself is off screen; only the drawing of the town is culled.
    const border = atlasBorderAlpha(node, r, ppt, alpha);
    const seen = !(r.x + r.w < -40 || r.y + r.h < -40 || r.x > vw + 40 || r.y > vh + 40);
    if (seen || border) items.push({ node, r, ppt, alpha, border, seen });
  }
  // The borders under every place, so one town's ground never covers
  // another town; the darkening over them all, cut around the other towns.
  let bordered = false;
  for (const it of items) {
    if (it.node.depth && !bordered) {
      bordered = true;
      // Each band reaches the screen's edge, so a town far off screen
      // lays its band over the whole view. The farthest are drawn first
      // and the town nearest the middle of the screen last, on top: before
      // 5 December 2026 Cademia's red ground was covered by the green
      // band of a town 16,000 px away.
      const off = b => {
        const dx = Math.max(b.r.x - vw / 2, 0, vw / 2 - (b.r.x + b.r.w));
        const dy = Math.max(b.r.y - vh / 2, 0, vh / 2 - (b.r.y + b.r.h));
        return dx * dx + dy * dy;
      };
      const bands = items.filter(b => b.border).sort((a, b) => off(b) - off(a));
      for (const b of bands) drawAtlasBorder(ctx, b.node, b.r, b.ppt, b.border, vw, vh);
    }
    if (it.seen && drawAtlasNode(ctx, it.node, it.r, it.ppt, it.alpha, vw, vh)) drawn.push({ node: it.node, r: it.r, ppt: it.ppt, alpha: it.alpha });
  }
  for (const it of items) if (it.border) dimAtlasBorder(ctx, it.node, it.r, it.border, vw, vh, items);
  const mouths = atlasPaintMouths(ctx, drawn, vw, vh);
  const rings = atlasPaintTowns(ctx, drawn, vw, vh);
  if ((rings || mouths.some(q => q.x >= 0 && q.y >= 0 && q.x <= vw && q.y <= vh)) && !_atlasEnterShown) atlasEnterHintShow();
  atlasPaintSelection(ctx, drawn);
  atlasLabels(ctx, drawn, vw, vh);
  window.ATLAS_DRAWN = drawn;
  window.ATLAS_MOUTHS = mouths;
  atlasPaintFolk();
  if (atlasIsFull()) atlasUpdateFullOverlay(drawn);
  if (atlasTileQueue.length) atlasTileSchedule();
}

/* The people are on a separate canvas, over the scene's.

   A walking day moves them thirty times a second, and repainting the whole
   scene that often is what made the zoom choppy before (the handoff's
   caution when this was asked for, 22 September 2026). So a tick of the
   clock repaints this layer alone, from the nodes the last scene paint
   placed (ATLAS_DRAWN); and every scene paint repaints it too, from the same
   list, so the two never differ about where a node is. Nothing on it is
   painted once and moved, which is the rule the scene follows.

   It sits over the rings and the names, where the people were once under
   them; they are drawn inside a node and the names below it, so the two
   rarely meet. A node drawn over its parent hides the parent's people, as
   it did when both were on one canvas: its rectangle is cut out of this
   layer, at the node's opacity, before its people go on. */
// The device pixels a CSS pixel the scene was last painted at, which the
// people's layer has to match.
let atlasDpr = 1;
function ensureAtlasFolkCanvas() {
  const vp = document.getElementById('atlasViewport');
  if (!vp) return null;
  let cv = document.getElementById('atlasFolkCanvas');
  if (!cv) {
    cv = document.createElement('canvas');
    cv.id = 'atlasFolkCanvas';
    cv.style.cssText = 'position:absolute; top:0; left:0; z-index:3; pointer-events:none; ' +
                       'max-width:none; max-height:none;';
    vp.appendChild(cv);
  }
  return cv;
}
function atlasPaintFolk() {
  const scene = document.getElementById('atlasCanvas');
  const cv = ensureAtlasFolkCanvas();
  if (!cv || !scene) return;
  cv.style.display = scene.style.display;
  if (cv.width !== scene.width || cv.height !== scene.height) {
    cv.width = scene.width; cv.height = scene.height;
  }
  cv.style.width = scene.style.width; cv.style.height = scene.style.height;
  const ctx = cv.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, cv.width, cv.height);
  ctx.setTransform(atlasDpr, 0, 0, atlasDpr, 0, 0);
  for (const { node, r, ppt, alpha } of (window.ATLAS_DRAWN || [])) {
    if (node.depth) {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.globalAlpha = alpha;
      ctx.fillRect(r.x, r.y, r.w, r.h);
      ctx.globalCompositeOperation = 'source-over';
    }
    ctx.globalAlpha = alpha;
    atlasPeople(ctx, node, r, ppt);
  }
  ctx.globalAlpha = 1;
}

/* One node, at the best resolution it has.

   The ladder is the same one the old renderer used and it is kept: two
   thumbnail levels, then the whole render, then -- when even that is being
   magnified -- the node's native art, in tiles made while the view is still
   (paintAtlasTiles). That last step is what the detail lens was, with the
   difference that it is drawn straight into the scene rather than being a
   second canvas kept in step with a first. */
/* Where native art starts, as a multiple of a node's render's tile
   size, counted in device pixels a square: at 1, the moment the render
   would be magnified at all. It was off from 25 to 28 September 2026
   (Infinity), because the one window it was painted into then was the
   World tab's jerk (paintAtlasTiles explains how); `?nativeAt=100` still puts
   the tab back to the renders alone for a comparison. */
window.ATLAS_NATIVE_AT = (function () {
  try { const m = /[?&]nativeAt=([0-9.]+)/.exec(location.search || ''); const v = m ? parseFloat(m[1]) : NaN; return v > 0 ? v : 1; }
  catch (e) { quiet(e); return 1; }
})();
/* And no native art below the art's native size, in device pixels a square
   (29 September 2026). Tiles made at the size the screen needs from the
   moment a render was magnified at all meant some thirty small tiles near
   the screen at a middle zoom, made again after every pause; the
   maintainer found `?nativeAt=100`, no tiles at all, smooth on his phone
   where the tiles jerked, and asked for them only to make the closest
   zoom sharp everywhere. From 32 a square, the art's native size, a tile is the
   32 px art and covers four times the screen area it did at the old
   first level, so there are a few of them; below it the render is drawn,
   softer, as with no tiles. `?tileFrom=` moves the floor, for a
   comparison. */
window.ATLAS_TILE_FROM = (function () {
  try { const m = /[?&]tileFrom=([0-9.]+)/.exec(location.search || ''); const v = m ? parseFloat(m[1]) : NaN; return v > 0 ? v : 32; }
  catch (e) { quiet(e); return 32; }
})();
function drawAtlasNode(ctx, node, r, ppt, alpha, vw, vh) {
  ctx.globalAlpha = alpha;
  ctx.imageSmoothingEnabled = true;
  let ok = false;
  // Native art, when the node is being magnified past its render.
  const tileTS = atlasTileTS(node, ppt);
  if (tileTS) ok = paintAtlasTiles(ctx, node, r, ppt, tileTS, vw, vh);
  // The roofs come off as the node grows: a town at a distance is roofs,
  // and close up they are the thing in the way. They used to vanish at the
  // step from the miniature to the render, at 448 screen pixels across,
  // which the maintainer found the right distance and the wrong manner; so
  // they fade over a band centred on it (atlasRoofT), and a town drawn from
  // its render or its native art has its roofed miniature laid over at what
  // is left of them.
  const roofT = atlasRoofT(r.w);
  let viaTown = false;
  if (!ok) {
    // A town under 448 px across is drawn from its miniature and its render
    // is not requested. It once was: mapRenderFor was called for every
    // node on screen before the miniature was looked at, and the cache
    // has room for four maps, so with the whole island in view every frame
    // rendered a dozen towns and threw them away again. That was the
    // judder below 5 px a square, the first thing a visitor sees (the
    // maintainer, 9 September 2026). A town with no miniature yet is
    // left to the world's pictogram until the builder makes one.
    const thumb = node.gw && worldThumbs.get(thumbKey(node.resid, THUMB_LEVELS[0], true));
    const past = atlasPastArt() > 0;
    // Nearing the world's art, the render of the place under the middle
    // of the view is made ahead, so the place is drawn whole from the
    // start of the fade rather than the miniature first.
    if (!past && atlasView.Z > window.ATLAS_TUNE.maxPpt * 0.6 && node.gw &&
        vw / 2 >= r.x && vw / 2 < r.x + r.w && vh / 2 >= r.y && vh / 2 < r.y + r.h) mapRenderIfCheap(node.resid);
    if (r.w < 448 && thumb && !past) {
      ok = drawTown(ctx, node.gw, atlasCropRect(node, r), alpha, roofT);
      viaTown = true;
    } else if (r.w >= 448 || !node.gw || past) {
      // The same judder, one zoom band up (the maintainer, 12 September 2026).
      // The 448 guard above stopped every node on screen being rendered while
      // the island was in view, but this branch still requested a full render
      // per node per frame once nodes grew past it, and the cache has room for
      // two on iOS and four elsewhere. Three big towns in view at an
      // intermediate zoom therefore evicted each other every frame and
      // re-rendered every frame. So while the view is moving take a render
      // only if it is already cached, and otherwise draw the miniature:
      // setTouching(false) and the animation's done() both repaint, so the
      // sharp version appears the instant the gesture ends, which is the
      // contract the device-pixel-ratio drop above already relies on.
      const e = mapRenderIfCheap(node.resid);
      if (e && e.result) { atlasAnimateRender(e.result, r, vw, vh); drawRenderWithMargin(ctx, node, r, e.result.canvas, alpha, roofT); ok = true; }
      else if (thumb) { ok = drawTown(ctx, node.gw, atlasCropRect(node, r), alpha, roofT); viaTown = true; }
    }
  }
  if (ok && !viaTown && node.gw && roofT > 0.02) {
    const roofed = worldThumbs.get(thumbKey(node.resid, THUMB_LEVELS[1], true)) ||
                   worldThumbs.get(thumbKey(node.resid, THUMB_LEVELS[0], true));
    if (roofed) {
      const cr = atlasCropRect(node, r);
      ctx.globalAlpha = alpha * roofT;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(roofed.canvas, cr.x, cr.y, cr.w, cr.h);
    }
  }
  ctx.globalAlpha = 1;
  return ok;
}
// How much roof is left at a width on screen: all of it up to 360 px across,
// none from 540, and a straight fade between -- the band sits on the 448 px
// step where they used to cut.
function atlasRoofT(w) { return Math.max(0, Math.min(1, (540 - w) / (540 - 360))); }

/* The outer part of a region fades in as the roofs fade out.

   A town's map is bigger than the town: Cademia's is 128 squares and the
   built part 107, and the rest is the unbuilt margin of the grid. The
   miniature is cropped to the built part, so at the step to the render the
   margin used to appear in one step around a town that had just lost its
   roofs. Now the built part is always drawn whole and the margin at what
   the roofs have given up -- the same band, run the other way -- so the
   two changes are one change: the place resolves and its ground with it.
   Both the render and the tiles of native art go through this. */
function drawWithMargin(ctx, node, r, alpha, roofT, draw) {
  // The world itself has no built part and no roofs: it is drawn whole.
  // Clipping it to its prop box cut the top forty rows and the bottom
  // twenty of the island at the zoomed-out view, which the sea fill made
  // visible on 6 September 2026.
  const b = node.depth ? contentBox(node.resid) : null;
  // Past the world's art the margin comes in whatever the roofs say.
  roofT = Math.min(roofT, 1 - atlasPastArt());
  if (!b || roofT <= 0.02) { ctx.globalAlpha = alpha; draw(); return; }
  const per = r.w / node.w;
  if (roofT < 0.98) { ctx.globalAlpha = alpha * (1 - roofT); draw(); }
  ctx.save();
  ctx.beginPath();
  ctx.rect(r.x + b.x0 * per, r.y + b.y0 * per, (b.x1 - b.x0 + 1) * per, (b.y1 - b.y0 + 1) * per);
  ctx.clip();
  ctx.globalAlpha = alpha;
  draw();
  ctx.restore();
}
/* A render at every halving, built once and kept beside it. Drawing the
   world's 2,048 px render at 700 px across is a fresh downscale of four
   million pixels every frame, and Chrome does that in software; it was the
   judder below 5 px a square (the maintainer, 9 September 2026). From the
   level nearest above the size on screen the scale is under two and the
   draw is cheap. Keyed on the canvas itself, so a re-render starts over. */
const _atlasMips = new WeakMap();
function atlasMip(canvas, targetW) {
  if (!canvas || !canvas.width || targetW >= canvas.width / 2) return canvas;
  let levels = _atlasMips.get(canvas);
  if (!levels) { levels = [canvas]; _atlasMips.set(canvas, levels); }
  let cur = levels[levels.length - 1];
  while (cur.width / 2 >= targetW && cur.width > 64) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(cur.width / 2)); c.height = Math.max(1, Math.round(cur.height / 2));
    const g = c.getContext('2d');
    if (!g) break;
    g.imageSmoothingEnabled = true;
    g.drawImage(cur, 0, 0, c.width, c.height);
    levels.push(c); cur = c;
  }
  let best = levels[0];
  for (const l of levels) if (l.width >= targetW) best = l;
  return best;
}
/* A zone drawn from its render, brought to the palette frame.

   Only the big maps are drawn from tiles, and only tiles were animated
   (paintAtlasTiles), so a zone whose render is already at the art's size,
   which is every small interior, stood still on this tab: Land King Hall's
   pool and void did not cycle and its fountains did not turn (the
   maintainer, 6 October 2026). The render is the canvas the Zones view
   animates in place (paintMapAnimFrame), and this does the same to the
   squares on screen, under the tiles' own limits: the view still, a render
   of ATLAS_TILE_ANIM_MIN_TS or more a square drawn at half its size or
   more (below that the scene draws a mip of it, made at whatever frame
   the render was at), and no more than ATLAS_TILE_ANIM_SQUARES moving. */
/* The swirls behind a zone's void move with this tab's view as they do on
   the Zones view (paintBackdrop's parallax, at the maintainer's word of 30
   November 2026): the view is the middle of the screen in the zone's
   squares, and a change of it paints the void squares again, with the
   animation off as well, at the resting colors. The repaint waits for the
   view to settle, as the palette frames do. */
function atlasAnimateRender(res, r, vw, vh) {
  if (!res || !res.canvas || !res.m || !atlasSettled()) return;
  const swirls = !!(res.backdrop && res.backdropCells && res.backdropCells.length);
  if (!window.MAP_ANIM && !swirls) return;
  const TS = res.tileSize, frame = window.MAP_ANIM ? (mapAnimFrame || 8) : 0;
  if (!(TS >= ATLAS_TILE_ANIM_MIN_TS) || r.w < res.canvas.width / 2) return;
  if (!((res.animCells && res.animCells.length) || swirls)) return;
  const per = r.w / res.m.width;
  const x0 = Math.floor(-r.x / per) - 2, y0 = Math.floor(-r.y / per) - 2;
  const x1 = Math.ceil((vw - r.x) / per) + 2, y1 = Math.ceil((vh - r.y) / per) + 2;
  // The swirls stand still through a zoom and then glide (swirlAnchor); each
  // frame of a glide draws the scene again, which calls this again.
  const view = swirls ? swirlAnchor(res, { x: (vw / 2 - r.x) / per, y: (vh / 2 - r.y) / per }, per, () => paintAtlas()) : null;
  // The view to the nearest pixel of the art, so a still view repaints nothing.
  const win = x0 + ',' + y0 + ',' + x1 + ',' + y1 + (view ? ',' + Math.round(view.x * 32) + ',' + Math.round(view.y * 32) : '');
  if (res._atlasAnimFrame === frame && res._atlasAnimWin === win) return;
  const inWin = (tx, ty) => tx >= x0 && tx <= x1 && ty >= y0 && ty <= y1;
  let moving = 0;
  for (const c of (res.animCells || [])) if (inWin(c[0], c[1])) moving++;
  for (const c of (res.backdropCells || [])) if (inWin(c[0], c[1])) moving++;
  if (moving > ATLAS_TILE_ANIM_SQUARES) return;
  const g = res.canvas.getContext('2d');
  if (!g) return;
  try {
    paintMapAnimFrame(g, { TS, animCells: res.animCells, backdrop: res.backdrop, backdropCells: res.backdropCells, animReplay: res.animReplay }, frame, inWin, view);
  } catch (e) { quiet(e, 'a palette frame on a zone’s render'); }
  res._atlasAnimFrame = frame; res._atlasAnimWin = win;
}
function drawRenderWithMargin(ctx, node, r, canvas, alpha, roofT) {
  const src = atlasMip(canvas, r.w);
  drawWithMargin(ctx, node, r, alpha, roofT, () => ctx.drawImage(src, r.x, r.y, r.w, r.h));
}

/* The ground the game draws past a town's edge (6 October 2026).

   A town's map stops where its grid stops, and the World tab drew the world
   straight up to it: a town at its native 32 px a square beside world squares
   standing for thirty-odd of them each, which the maintainer pointed out as
   the mixed sizes. The game never shows that seam. TViewer::SetStage fills
   the view's squares that fall off the map by repeating the map's
   outermost columns and rows: a square left of column 0 uses the column
   x & (p - 1), one past the last uses ((x - width) & (p - 1)) + width - p,
   and rows likewise with q, so the band repeats the edge p columns (q rows)
   wide, aligned to the map's corners. p and q are bytes 10 and 11 of the map
   header (TGameViewer::SetViewerLocation copies them in beside the width and
   height), which parseDelverMap reads as the two edge propagations; where
   one is 0 the game puts tile 255 there instead, and nothing is drawn here.
   Only the terrain is repeated: SetStage copies the tile word alone, so a
   placed thing on an edge square stays where it is, and the strips are
   painted without the records (drawOps), the terrain's trees and rocks
   kept.

   TViewer::DimOffLevel then darkens every off-map square and the map's
   outermost row and column on each side, by taking 3 from each light cell.
   The darkening is not a blend. TViewer::ApplyLight runs a block of light
   29 through the first of sixteen shade tables TViewer::BuildFilters
   fills, which moves a palette color one place along its row of 16 and
   the last of a row to 255, black (atlasShade). On Mac OS 8.5, 5 December
   2026, every color of Cademia's repeated rows had moved one place that
   way, the band's brightness 0.849 of the lit rows', where the wash of
   3/32 this drew until then gives 0.906 everywhere. So the strips are
   painted and then put through the table (atlasShadeCanvas), which is
   exact because they are painted without smoothing, every pixel a palette
   color. The town's outermost row and column get a wash instead
   (dimAtlasBorder), drawn after the town so its edge row is darkened
   too, as deep as the table made that town's strips on average, since
   the town's render has its things on those squares and the strips have
   only the terrain.

   The band runs to the edge of the screen, as the game's repeat runs
   to the edge of its view, so the world is never seen beside a town drawn
   at its native size (the maintainer's word, 6 October 2026). It is drawn
   exactly when the town's unbuilt margin is: from the town's render or
   its tiles, not its miniature, at what the roofs have given up
   (drawWithMargin), so it appears with the rest of the town's ground.
   Every town's band is drawn before any town, so one town's band never
   covers another town, and the darkening is cut around the other towns.
   Only a town drawn over the world has one: a place with gw is an
   open-edged destination, the kind you walk out of.

   The strips are made once a render and kept, at the render's tile
   size, and again at the native art's size once tiles are in use and the
   view is still (atlasWhenStill), so the band sharpens with the town. Each
   is laid as a repeating pattern, scaled to the zoom and anchored at the
   map's edge, which is the game's x & (p - 1) alignment: one fill a
   side and a corner, however many repeats fit on the screen. */
const ATLAS_BORDER_DIM = 3 / 32;
const atlasBorders = derivedMap('atlasBorders');

// Shade table `level` of TViewer::BuildFilters, as a map from a palette
// color (r | g << 8 | b << 16, the low three bytes of a little-endian
// RGBA word) to the color it becomes. For each index: 224 and over first
// become the nearest of 16 to 207 (GetSubTable against the palette without
// its first 16 and its cycling colors, read here as the nearest by RGB); 0
// becomes 16; 255 stays; 16 to 223 move `level` places along their row of
// 16, to 255 past its end; and for what is left, 1 to 15, the HSL
// lightness is multiplied by (15 - level) / 15 and the nearest palette
// color is the result (Color2Index). Where two indices share a color the
// lower index gives the result, as canvasToIndexed has it.
const atlasShadeMaps = new Map();
function atlasShade(level) {
  if (atlasShadeMaps.has(level)) return atlasShadeMaps.get(level);
  const P = PAL_RGB;
  const nearest = (c, from, to) => {
    let best = from, bd = Infinity;
    for (let j = from; j <= to; j++) {
      const d = (P[j][0] - c[0]) ** 2 + (P[j][1] - c[1]) ** 2 + (P[j][2] - c[2]) ** 2;
      if (d < bd) { bd = d; best = j; }
    }
    return best;
  };
  const darker = (c, k) => {
    const r = c[0] / 255, g = c[1] / 255, b = c[2] / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
    if (mx === mn) { const v = Math.round(l * k * 255); return [v, v, v]; }
    const d = mx - mn, s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    const h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    const L = l * k, q = L < 0.5 ? L * (1 + s) : L + s - L * s, p = 2 * L - q;
    const t = x => { x = (x + 6) % 6; return x < 1 ? p + (q - p) * x : x < 3 ? q : x < 4 ? p + (q - p) * (4 - x) : p; };
    return [t(h + 2), t(h), t(h - 2)].map(x => Math.round(x * 255));
  };
  const key = c => c[0] | (c[1] << 8) | (c[2] << 16);
  const map = new Map();
  for (let c = 255; c >= 0; c--) {
    let v = c < 224 ? c : nearest(P[c], 16, 207);
    if (v === 0) v = 16;
    let to;
    if (v === 255) to = 255;
    else if (v >= 16 && v < 224) to = (v & 15) + level > 15 ? 255 : v + level;
    else to = nearest(darker(P[c], (15 - level) / 15), 0, 255);
    map.set(key(P[c]), key(P[to]));
  }
  atlasShadeMaps.set(level, map);
  return map;
}
// A canvas painted in palette colors, through shade table 1 in place.
// Returns the brightness kept, the darkened sum over the original, for
// the wash over the town's edge squares; null when the pixels cannot be
// read.
function atlasShadeCanvas(cv) {
  const g = cv.getContext('2d');
  let img;
  try { img = g.getImageData(0, 0, cv.width, cv.height); } catch (e) { quiet(e, 'reading a border strip'); return null; }
  if (!img || !img.data || img.data.length !== cv.width * cv.height * 4) return null;
  const map = atlasShade(1), px = new Uint32Array(img.data.buffer, img.data.byteOffset, img.data.length >> 2);
  let before = 0, after = 0, lastIn = -1, lastOut = 0;
  for (let i = 0; i < px.length; i++) {
    const w = px[i];
    if ((w >>> 24) < 128) continue;
    const c = w & 0xFFFFFF;
    let o;
    if (c === lastIn) o = lastOut;
    else {
      o = map.get(c);
      if (o === undefined) {
        // Not a palette color, which an unsmoothed paint does not make;
        // darkened by the band's measured average rather than left lit.
        const k = 0.85;
        o = Math.round((c & 255) * k) | (Math.round(((c >> 8) & 255) * k) << 8) | (Math.round(((c >> 16) & 255) * k) << 16);
      }
      lastIn = c; lastOut = o;
    }
    before += (c & 255) + ((c >> 8) & 255) + ((c >> 16) & 255);
    after += (o & 255) + ((o >> 8) & 255) + ((o >> 16) & 255);
    px[i] = ((w & 0xFF000000) | o) >>> 0;
  }
  g.putImageData(img, 0, 0);
  return before ? after / before : null;
}
// The opacity a town's border is drawn at, or 0 for none: its margin's,
// and only while its margin is drawn (drawAtlasNode uses the render or
// the tiles, not the miniature, once the render is kept).
function atlasBorderAlpha(node, r, ppt, alpha) {
  if (!node.gw || !node.depth || !zoneMapCache.has(node.resid)) return 0;
  const past = atlasPastArt();
  if (!(r.w >= 448 || atlasTileTS(node, ppt) || past > 0)) return 0;
  const e = zoneMapCache.get(node.resid), m = e && e.result && e.result.m;
  if (!m || !m.horizontalEdgePropagation || !m.verticalEdgePropagation) return 0;
  const a = alpha * (1 - Math.min(atlasRoofT(r.w), 1 - past));
  return a > 0.02 ? a : 0;
}
function atlasBorderStrips(node, TS) {
  const e = mapRenderIfCheap(node.resid);
  if (!e || !e.result || !e.result.m || !e.mapData) return null;
  const res = e.result, m = res.m;
  const p = m.horizontalEdgePropagation, q = m.verticalEdgePropagation;
  if (!p || !q || p > m.width || q > m.height) return null;
  const key = node.resid + ':' + TS + ':' + (window.MAP_WALLS ? 1 : 0);
  const kept = atlasBorders.get(key);
  if (kept && kept.res === res) return kept;
  const src = { m, mapData: e.mapData, props: [], drawOps: [], allProps: [],
                backdrop: res.backdrop, backdropFrame: 0, TS };
  const W = m.width, H = m.height;
  const strip = (x0, y0, x1, y1) => {
    const cv = document.createElement('canvas');
    cv.width = (x1 - x0 + 1) * TS; cv.height = (y1 - y0 + 1) * TS;
    const g = cv.getContext('2d');
    if (!g) return null;
    g.setTransform(1, 0, 0, 1, -x0 * TS, -y0 * TS);
    g.imageSmoothingEnabled = false;
    paintMapBaseRegion(g, TS, x0, y0, x1, y1, src, 0);
    const k = atlasShadeCanvas(cv);
    if (k !== null) shades.push(k);
    return cv;
  };
  const shades = [];
  let out = null;
  try {
    out = { res, p, q, W, H,
      left: strip(0, 0, p - 1, H - 1), right: strip(W - p, 0, W - 1, H - 1),
      top: strip(0, 0, W - 1, q - 1), bottom: strip(0, H - q, W - 1, H - 1),
      tl: strip(0, 0, p - 1, q - 1), tr: strip(W - p, 0, W - 1, q - 1),
      bl: strip(0, H - q, p - 1, H - 1), br: strip(W - p, H - q, W - 1, H - 1) };
    // The band's darkness is in the shaded strips' pixels, and their
    // average depth is the wash for the town's edge squares. Strips that
    // could not be read stay lit and the wash covers them, at 3/32.
    out.shaded = shades.length === 8;
    out.dim = out.shaded ? 1 - shades.reduce((t, k) => t + k, 0) / shades.length : ATLAS_BORDER_DIM;
  } catch (err) { quiet(err, 'the repeated border of 0x' + node.resid.toString(16)); return null; }
  atlasBorders.set(key, out);
  return out;
}
function drawAtlasBorder(ctx, node, r, ppt, alpha, vw, vh) {
  const Matrix = window.DOMMatrix;
  if (typeof Matrix !== 'function') return;
  const per = r.w / node.w;
  // The native art's size when the town's tiles are in use, made once the
  // view is still; until then, and below it, the render's.
  const tileTS = atlasTileTS(node, ppt);
  let s = null;
  if (tileTS) {
    const key = node.resid + ':' + tileTS + ':' + (window.MAP_WALLS ? 1 : 0);
    if (atlasBorders.has(key)) s = atlasBorderStrips(node, tileTS);
    else if (atlasSettled()) atlasWhenStill(() => { if (atlasBorderStrips(node, tileTS)) schedulePaintAtlas(); }, 500);
  }
  if (!s) s = atlasBorderStrips(node, node.ts);
  if (!s || !s.left) return;
  const { W, H } = s, TS = s.left.width / s.p;
  const dpr = atlasDpr;
  const X = sx => Math.round((r.x + sx * per) * dpr) / dpr, Y = sy => Math.round((r.y + sy * per) * dpr) / dpr;
  const xs = [0, Math.max(0, Math.min(vw, X(0))), Math.max(0, Math.min(vw, X(W))), vw];
  const ys = [0, Math.max(0, Math.min(vh, Y(0))), Math.max(0, Math.min(vh, Y(H))), vh];
  // A strip repeated over one of the eight regions around the map, its
  // first copy at map square (ox, oy).
  const lay = (cv, rep, ox, oy, i, j) => {
    const x0 = xs[i], x1 = xs[i + 1], y0 = ys[j], y1 = ys[j + 1];
    if (!cv || x1 <= x0 || y1 <= y0) return;
    const pat = ctx.createPattern(cv, rep);
    if (!pat) return;
    const k = per / TS;
    pat.setTransform(new Matrix([k, 0, 0, k, r.x + ox * per, r.y + oy * per]));
    ctx.fillStyle = pat;
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
  };
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.imageSmoothingEnabled = TS > ppt * dpr;
  lay(s.left, 'repeat-x', 0, 0, 0, 1);  lay(s.right, 'repeat-x', W, 0, 2, 1);
  lay(s.top, 'repeat-y', 0, 0, 1, 0);   lay(s.bottom, 'repeat-y', 0, H, 1, 2);
  lay(s.tl, 'repeat', 0, 0, 0, 0);      lay(s.tr, 'repeat', W, 0, 2, 0);
  lay(s.bl, 'repeat', 0, H, 0, 2);      lay(s.br, 'repeat', W, H, 2, 2);
  ctx.restore();
}
// The town's outermost ring, and with strips that could not be shaded
// everything off the map as well, to the screen's edge, cut around every
// other place on screen.
function dimAtlasBorder(ctx, node, r, alpha, vw, vh, items) {
  const per = r.w / node.w, W = node.w, H = node.h;
  const dpr = atlasDpr;
  const X = sx => Math.round((r.x + sx * per) * dpr) / dpr, Y = sy => Math.round((r.y + sy * per) * dpr) / dpr;
  // With shaded strips only the town's outermost ring is washed, and at
  // the depth the table gave its strips; otherwise everything off the map
  // as well, at 3/32.
  const s = atlasBorderStrips(node, node.ts);
  const shaded = !!(s && s.shaded);
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = 'rgba(0,0,0,' + (shaded ? s.dim : ATLAS_BORDER_DIM).toFixed(3) + ')';
  ctx.beginPath();
  if (shaded) ctx.rect(X(0), Y(0), X(W) - X(0), Y(H) - Y(0));
  else ctx.rect(-1, -1, vw + 2, vh + 2);
  ctx.rect(X(1), Y(1), X(W - 1) - X(1), Y(H - 1) - Y(1));
  // The cuts around the other places make holes only inside the
  // screen-wide rectangle. Under even-odd a place's rectangle outside the
  // ring is filled instead, which is how a town off screen darkened the
  // town on screen, so the ring alone has none.
  if (!shaded) for (const o of items) if (o.node !== node && o.node.depth && o.seen) ctx.rect(o.r.x, o.r.y, o.r.w, o.r.h);
  ctx.fill('evenodd');
  ctx.restore();
}

// Where a node's cropped thumbnail sits, given where the whole node sits.
function atlasCropRect(node, r) {
  const th = worldThumbs.get(thumbKey(node.resid, THUMB_LEVELS[0], true));
  if (!th) return r;
  const per = r.w / node.w;                 // screen px per node square
  return { x: r.x + th.x0 * per, y: r.y + th.y0 * per,
           w: (th.x1 - th.x0 + 1) * per, h: (th.y1 - th.y0 + 1) * per };
}

/* The node's native art, in tiles (28 September 2026).

   The maintainer's word that day: the world map has to be shown at full
   resolution. Its render is 8 px a square, because a 256-square map at the
   art's native 32 is 67 megapixels and no browser tried allows that as one
   canvas, and Cademia's is 16; from 25 September those renders were all the
   tab showed, scaled up to 64 px a square, because the native art before
   them was the jerk. That art was one window, six squares wider than the
   screen on every side, painted square by square inside the paint whenever
   the view left it -- every 60 px of pan at 10 px a square, millions of
   pixels each time -- and painted again whole on every palette frame, since
   the world's window always has sea.

   The art is now cut into tiles of about ATLAS_TILE_PX pixels a side, made
   at the size the screen needs and kept. Three rules make that the fix
   rather than the same jerk in pieces:

   - A paint never paints art. It draws the tiles it has, and where one is
     missing the render, with any kept tile of another size over it; the
     tiles it needs go on a list (atlasTileQueue) that atlasTileTick works
     through a few milliseconds a frame, nearest the middle of the screen
     first, once the view has been still for ATLAS_TILE_SETTLE_MS. A
     gesture's frames are the gesture's, as the render's slicing already
     has it (atlasRenderStep).
   - A tile is made at the size a square covers on the screen at rest,
     counted in device pixels and rounded up to the next of
     ATLAS_TILE_LEVELS: the art's native 32 from 24 device pixels a square up,
     and 12, 16 or 24 below that, where a 32 px tile would be shrunk to a
     third and cost nine times the pixels. So what is kept is never much
     more than twice the screen, whatever the zoom, and one set of tiles
     serves every zoom within a level.
   - A ring of tiles one wide beyond the screen is made after the screen,
     so a pan that stays inside it shows nothing coarse at all.

   Tiles are kept up to ATLAS_TILE_BUDGET device pixels, the least recently
   drawn dropped first and never one the last paint used. A tile is made
   from the render's records (drawOps, in the order the full render drew
   them), so its art is the render's at another size, and a new render, as
   the Walls setting makes, retires the tiles made from the old one. Each is
   painted with four squares of map beyond its edge on every side, the
   overhang paintMapBaseRegion allows a prop, so a tree standing just outside
   still reaches into it; the canvas clips what falls beyond. Its edges are
   put on whole device pixels, where its neighbour's are, so no line of sea
   shows between two. */
const ATLAS_TILE_LEVELS = [8, 12, 16, 24, 32];
const ATLAS_TILE_PX = 512;
const ATLAS_TILE_SETTLE_MS = 150;
const ATLAS_TILE_SLICE_MS = 6;
// 64 MB of tiles, or 24 on iOS, where renderMapVisualSteps explains why; and
// no ring there, since the screen's tiles are most of that.
const ATLAS_TILE_BUDGET = IS_IOS_WEBKIT ? 6e6 : 16e6;
const ATLAS_TILE_RING = IS_IOS_WEBKIT ? 0 : 1;
/* The water. A tile logs every blit it is painted with (drawTileAt's
   __MAP_BLIT_LOG, which the render's animation uses), and stores, for
   each of its squares that a blit of an animated tile touches, the blits
   that touch that square, in the order they were drawn. A palette frame
   draws those again at the new frame, clipped to the square, which is
   the square as a painting at that frame would leave it, pixel for pixel.
   Replaying the blits unclipped, as the render's animReplay is replayed,
   was tried first: a blit drawn again whole lands on its neighbours over
   whatever was drawn there after it, and put the mountains' edges over
   the trees below them.

   Only the squares on screen are repainted, once the view is still. Past
   ATLAS_TILE_ANIM_SQUARES of them, the world at the lower levels, mostly
   sea, the tiles hold the render's resting colours instead and the sea
   stands still, as the render's always has on this tab.

   And only tiles of ATLAS_TILE_ANIM_MIN_TS and up. A tile of 12 or 16 px
   shrinks the 32 px art to three eighths or a half, and Chrome shrinks a
   blit that a square's clip cuts with different rounding from the same
   blit drawn whole, so the edges of trees and mountains over water came
   out a pixel off where the water was repainted, and right again when a
   tile was made again (found around 173,40 on the world, 28 September
   2026, looking into a flicker the maintainer saw there). At 24 and 32
   the clipped repaint is the painting pixel for pixel, checked by the
   workbench's grimoire-world-probe.mjs (MODE=tiles) at eight places.
   Three ways round
   the clip were tried and dropped: a scratch canvas a square in size
   rounds differently again; a scratch the tile's size under its transform
   is exact, but copying out of a canvas just drawn into makes Chrome
   finish its drawing first, and even in nine batches that cost a paint at
   40 px a square some 250 ms with the processor slowed fourfold, against
   15 for the clip; and building the tile under a clip to itself changes
   nothing, a clip that cuts nothing being no clip. So those two levels,
   the island at eight px a square or less on a phone, hold the resting
   colours. */
const ATLAS_TILE_ANIM_SQUARES = 1500;
const ATLAS_TILE_ANIM_MIN_TS = 24;
const atlasTiles = new Map();
const atlasTileNone = new Set();       // tiles that could not be made, not requested again
let atlasTilePx = 0;
let atlasTileQueue = [];
let atlasTileSerial = 0;
let atlasTilePending = false, atlasTileTimer = null;

// The squares a side of a tile at a tile size.
function atlasTileSquares(TS) { return Math.max(8, Math.round(ATLAS_TILE_PX / TS)); }
// The device pixels a CSS pixel the scene is painted at when still, which is
// what a tile is made for: a finger down paints at one (paintAtlas), and the
// tiles do not change size because a finger is down.
function atlasRestDpr() { return Math.min((typeof devicePixelRatio !== 'undefined' && devicePixelRatio) || 1, 2); }
// The tile size a node needs at a zoom, or 0 when its render is enough.
function atlasTileTS(node, ppt) {
  const targetSize = ppt * atlasRestDpr();
  if (!(targetSize > node.ts * window.ATLAS_NATIVE_AT) || targetSize < window.ATLAS_TILE_FROM) return 0;
  let ts = 0;
  for (const L of ATLAS_TILE_LEVELS) if (L > node.ts) { ts = L; if (L >= targetSize) break; }
  return ts;
}
function atlasTileKey(resid, TS, cx, cy) { return resid + ':' + TS + ':' + cx + ':' + cy; }
// A kept tile, if it was made from this render under this Walls setting.
function atlasTileGet(resid, TS, cx, cy, res) {
  const t = atlasTiles.get(atlasTileKey(resid, TS, cx, cy));
  if (!t) return null;
  if (t.res !== res || t.walls !== !!window.MAP_WALLS) { atlasTileDrop(t); return null; }
  return t;
}
// A dropped tile's canvas is sized to nothing, as the map panel's layers
// are when off, so its pixels go now rather than whenever it is collected.
function atlasTileDrop(t) {
  if (atlasTiles.get(t.key) === t) { atlasTiles.delete(t.key); atlasTilePx -= t.px; }
  t.canvas.width = 0; t.canvas.height = 0;
}
function atlasTilesClear() {
  for (const t of Array.from(atlasTiles.values())) atlasTileDrop(t);
  atlasTileNone.clear();
  atlasTileQueue = [];
}
function atlasTileEvict() {
  if (atlasTilePx <= ATLAS_TILE_BUDGET) return;
  const old = Array.from(atlasTiles.values()).filter(t => t.used !== atlasTileSerial).sort((a, b) => a.used - b.used);
  for (const t of old) { if (atlasTilePx <= ATLAS_TILE_BUDGET) break; atlasTileDrop(t); }
}

/* A render's animated squares by tile, sorted once per render and tile
   size: how many squares of the water on screen would move, counted before
   any tile is made, so the answer does not change as they are made. */
function atlasTileAnimIndex(res, C) {
  const all = res._atlasTileAnim || (res._atlasTileAnim = new Map());
  let idx = all.get(C);
  if (idx) return idx;
  idx = new Map();
  for (const c of (res.animCells || [])) {
    const k = Math.floor(c[1] / C) * 4096 + Math.floor(c[0] / C);
    let l = idx.get(k);
    if (!l) idx.set(k, l = []);
    l.push(c);
  }
  all.set(C, idx);
  return idx;
}
// The squares of a tile that a palette frame changes, each with the blits
// that touch it in the order they were drawn, from the log of its painting.
// A square with no opaque blit filling it is left as painted: a
// wall the Walls setting hides is a fill, not a blit, and a square that
// shows a backdrop through its ground has the backdrop's pattern under it,
// which is not a blit either.
function atlasTileMoving(log, t) {
  const { x0, y0, x1, y1, TS } = t, W = x1 - x0 + 1, H = y1 - y0 + 1;
  const lists = new Array(W * H), own = new Uint8Array(W * H), moving = new Uint8Array(W * H);
  for (const b of log) {
    const px = b[1], py = b[2], sz = b[4];
    const sx0 = Math.max(x0, Math.floor(px / TS)), sx1 = Math.min(x1, Math.floor((px + sz - 1e-6) / TS));
    const sy0 = Math.max(y0, Math.floor(py / TS)), sy1 = Math.min(y1, Math.floor((py + sz - 1e-6) / TS));
    if (sx1 < sx0 || sy1 < sy0) continue;
    const anim = tileIsAnimated(b[0]);
    for (let sy = sy0; sy <= sy1; sy++)
      for (let sx = sx0; sx <= sx1; sx++) {
        const i = (sy - y0) * W + (sx - x0);
        (lists[i] || (lists[i] = [])).push(b);
        if (anim) moving[i] = 1;
        if (px === sx * TS && py === sy * TS && sz === TS && !b[3]) own[i] = 1;
      }
  }
  const out = [];
  for (let i = 0; i < W * H; i++) if (moving[i] && own[i]) out.push([x0 + i % W, y0 + ((i / W) | 0), lists[i]]);
  return out.length ? out : null;
}
// Whether a tile's water is behind a frame over a range of squares (null
// for the whole tile). A tile repainted only where it was on screen is at
// no one frame (-1), and records which part is at which.
function atlasTileStale(t, frame, clip) {
  if (!t.anim || t.frame === frame) return false;
  if (t.frame !== -1 || !clip || !t.part || t.part.frame !== frame) return true;
  return !(clip.x0 >= t.part.x0 && clip.x1 <= t.part.x1 && clip.y0 >= t.part.y0 && clip.y1 <= t.part.y1);
}
// A tile's water at a palette frame, or 0 for the resting colours, over the
// squares in clip or, with none, the whole tile.
function atlasTileAnimate(t, frame, clip) {
  const a = t.anim;
  if (!a) { t.frame = frame; return; }
  const g = t.canvas.getContext('2d');
  if (!g) return;
  const TS = t.TS;
  g.setTransform(1, 0, 0, 1, -t.x0 * TS, -t.y0 * TS);
  g.imageSmoothingEnabled = false;
  let whole = true;
  for (const [sx, sy, list] of a) {
    if (clip && (sx < clip.x0 || sx > clip.x1 || sy < clip.y0 || sy > clip.y1)) { whole = false; continue; }
    // Black first, as paintMapBaseRegion lays it: the ground is drawn
    // opaque and still leaves the odd pixel of some tiles uncovered.
    g.fillStyle = '#000';
    // A square nothing else touches is a single blit, which fills it exactly.
    if (list.length === 1) {
      const b = list[0];
      g.fillRect(sx * TS, sy * TS, TS, TS);
      drawTileAt(g, b[0], b[1], b[2], b[3], b[4], frame, b[5]);
      continue;
    }
    g.save();
    g.beginPath(); g.rect(sx * TS, sy * TS, TS, TS); g.clip();
    g.fillRect(sx * TS, sy * TS, TS, TS);
    for (const b of list) drawTileAt(g, b[0], b[1], b[2], b[3], b[4], frame, b[5]);
    g.restore();
  }
  t.frame = whole ? frame : -1;
  t.part = whole ? null : { frame, x0: clip.x0, y0: clip.y0, x1: clip.x1, y1: clip.y1 };
}
function atlasTileMake(w, frame) {
  const { node, TS, cx, cy, e } = w;
  const res = e.result, m = res.m, C = atlasTileSquares(TS);
  const x0 = cx * C, y0 = cy * C;
  const x1 = Math.min(node.w, x0 + C) - 1, y1 = Math.min(node.h, y0 + C) - 1;
  if (x1 < x0 || y1 < y0) return null;
  const cv = document.createElement('canvas');
  cv.width = (x1 - x0 + 1) * TS; cv.height = (y1 - y0 + 1) * TS;
  const g = cv.getContext('2d');
  if (!g) return null;
  g.setTransform(1, 0, 0, 1, -x0 * TS, -y0 * TS);
  g.imageSmoothingEnabled = false;
  const src = { m, mapData: e.mapData, props: res.props, drawOps: res.drawOps, allProps: res.allProps,
                backdrop: res.backdrop, backdropFrame: 0, TS: res.tileSize };
  const M = 4;
  // The log is the render's while a render is being made a slice at a time;
  // renderMapVisualSteps empties it at every pause, so it is ours to borrow.
  const log = [], was = window.__MAP_BLIT_LOG;
  window.__MAP_BLIT_LOG = log;
  try {
    paintMapBaseRegion(g, TS, Math.max(0, x0 - M), Math.max(0, y0 - M),
                       Math.min(m.width - 1, x1 + M), Math.min(m.height - 1, y1 + M), src, frame);
  } finally { window.__MAP_BLIT_LOG = was; }
  const t = { key: atlasTileKey(node.resid, TS, cx, cy), TS, x0, y0, x1, y1, res, walls: !!window.MAP_WALLS,
              frame, part: null, anim: null, canvas: cv, px: cv.width * cv.height, used: atlasTileSerial };
  t.anim = atlasTileMoving(log, t);
  atlasTiles.set(t.key, t);
  atlasTilePx += t.px;
  return t;
}
function atlasTileSchedule() {
  if (atlasTilePending) return;
  atlasTilePending = true;
  requestAnimationFrame(atlasTileTick);
}
function atlasTileTick() {
  atlasTilePending = false;
  if (!window.ATLAS || window.CUR_SUBN !== 'WORLD') { atlasTileQueue = []; return; }
  if (!atlasTileQueue.length) return;
  // Moving: the paint that ends the gesture collects the tiles again.
  if (atlasInMotion()) return;
  const wait = ATLAS_TILE_SETTLE_MS - (Date.now() - atlasMovedAt);
  if (wait > 0) {
    if (atlasTileTimer) clearTimeout(atlasTileTimer);
    atlasTileTimer = setTimeout(() => { atlasTileTimer = null; atlasTileSchedule(); }, wait + 4);
    return;
  }
  const t0 = performance.now();
  const sortedQueue = atlasTileQueue.sort((a, b) => a.d - b.d);
  atlasTileQueue = [];
  let done = 0;
  for (const w of sortedQueue) {
    if (done && performance.now() - t0 >= ATLAS_TILE_SLICE_MS) break;
    done++;
    const frame = w.animOn ? (mapAnimFrame || 8) : 0;
    if (w.tile) { if (atlasTiles.get(w.tile.key) === w.tile && atlasTileStale(w.tile, frame, null)) atlasTileAnimate(w.tile, frame, null); continue; }
    if (atlasTileGet(w.node.resid, w.TS, w.cx, w.cy, w.e.result)) continue;
    const key = atlasTileKey(w.node.resid, w.TS, w.cx, w.cy);
    let t = null;
    try { t = atlasTileMake(w, frame); } catch (e) { quiet(e, 'a tile of native art, ' + key); }
    if (!t) atlasTileNone.add(key);
  }
  atlasTileEvict();
  // The paint collects what is still needed, from wherever the view is now.
  paintAtlas();
}

function paintAtlasTiles(ctx, node, r, ppt, TS, vw, vh) {
  const e = mapRenderIfCheap(node.resid);
  if (!e || !e.result || !e.result.m || !e.result.canvas) return false;
  const res = e.result;
  const per = r.w / node.w;                 // screen px per node square
  const x0 = Math.max(0, Math.floor(-r.x / per)), y0 = Math.max(0, Math.floor(-r.y / per));
  const x1 = Math.min(node.w - 1, Math.floor((vw - r.x) / per)), y1 = Math.min(node.h - 1, Math.floor((vh - r.y) / per));
  if (x1 < x0 || y1 < y0) return false;
  const C = atlasTileSquares(TS);
  const cx0 = Math.floor(x0 / C), cx1 = Math.floor(x1 / C), cy0 = Math.floor(y0 / C), cy1 = Math.floor(y1 / C);
  const nx = Math.ceil(node.w / C), ny = Math.ceil(node.h / C);
  const midX = (x0 + x1 + 1) / 2, midY = (y0 + y1 + 1) / 2;
  const onScreen = { x0, y0, x1, y1 };
  const idx = atlasTileAnimIndex(res, C);
  let moving = 0;
  for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++)
    for (const c of (idx.get(cy * 4096 + cx) || []))
      if (c[0] >= x0 && c[0] <= x1 && c[1] >= y0 && c[1] <= y1) moving++;
  const animOn = !!window.MAP_ANIM && TS >= ATLAS_TILE_ANIM_MIN_TS && moving <= ATLAS_TILE_ANIM_SQUARES;
  const frame = animOn ? (mapAnimFrame || 8) : 0;
  const still = atlasSettled();
  const have = [], missing = [];
  for (let cy = Math.max(0, cy0 - ATLAS_TILE_RING); cy <= Math.min(ny - 1, cy1 + ATLAS_TILE_RING); cy++)
    for (let cx = Math.max(0, cx0 - ATLAS_TILE_RING); cx <= Math.min(nx - 1, cx1 + ATLAS_TILE_RING); cx++) {
      const on = cx >= cx0 && cx <= cx1 && cy >= cy0 && cy <= cy1;
      const d = Math.hypot((cx + 0.5) * C - midX, (cy + 0.5) * C - midY) + (on ? 0 : 1e6);
      const t = atlasTileGet(node.resid, TS, cx, cy, res);
      if (!t) {
        if (!atlasTileNone.has(atlasTileKey(node.resid, TS, cx, cy))) atlasTileQueue.push({ node, TS, cx, cy, e, animOn, d });
        if (on) missing.push(cx, cy);
        continue;
      }
      t.used = atlasTileSerial;
      if (!on) continue;
      // The water on screen, once the view is still: every tile now while
      // that is cheap, or back to the resting colours a tile at a time.
      if (still && atlasTileStale(t, frame, animOn ? onScreen : null)) {
        if (animOn) atlasTileAnimate(t, frame, onScreen);
        else atlasTileQueue.push({ tile: t, animOn, d });
      }
      have.push(t);
    }
  const dpr = atlasDpr;
  const X = s => Math.round((r.x + s * per) * dpr) / dpr, Y = s => Math.round((r.y + s * per) * dpr) / dpr;
  const blit = t => ctx.drawImage(t.canvas, X(t.x0), Y(t.y0), X(t.x1 + 1) - X(t.x0), Y(t.y1 + 1) - Y(t.y0));
  const draw = () => {
    if (missing.length) {
      // The render, and over it any tile of another size still kept, until
      // this size's are made.
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(atlasMip(res.canvas, r.w), r.x, r.y, r.w, r.h);
      for (const L of ATLAS_TILE_LEVELS) {
        if (L === TS || L <= node.ts) continue;
        const CL = atlasTileSquares(L), seen = new Set();
        ctx.imageSmoothingEnabled = L > ppt * dpr;
        for (let i = 0; i < missing.length; i += 2) {
          const sx0 = missing[i] * C, sy0 = missing[i + 1] * C;
          const sx1 = Math.min(node.w, sx0 + C) - 1, sy1 = Math.min(node.h, sy0 + C) - 1;
          for (let ly = Math.floor(sy0 / CL); ly <= Math.floor(sy1 / CL); ly++)
            for (let lx = Math.floor(sx0 / CL); lx <= Math.floor(sx1 / CL); lx++) {
              const k = ly * 4096 + lx;
              if (seen.has(k)) continue;
              seen.add(k);
              const t = atlasTileGet(node.resid, L, lx, ly, res);
              if (t) { t.used = atlasTileSerial; blit(t); }
            }
        }
      }
    }
    // Shrunk, a tile is smoothed; magnified, its squares stay squares.
    ctx.imageSmoothingEnabled = TS > ppt * dpr;
    for (const t of have) blit(t);
  };
  ctx.save();
  drawWithMargin(ctx, node, r, ctx.globalAlpha, atlasRoofT(r.w), draw);
  ctx.restore();
  return true;
}

/* The people, on whichever node they are standing on.

   charactersOnLevel reads the schedules for one level and is written against
   window.CUR_MAP -- it reads the map from it, so that walking positions can
   follow a road and sitters can find their chair. The atlas has no current
   map, so it lends it one node at a time: the node's render stands in
   while its people are worked out, and is put back afterwards. That is a
   borrow rather than a design, and it is the one place the atlas leans on the
   panel's assumptions instead of replacing them.

   Only worth doing when a square is big enough to hold a person: below that
   they are smaller than the sprite's outline and the node is a picture of
   a town rather than a place with anybody in it.

   The walls a walker routes round are borrowed the same way. buildPropBlockers
   stores one map's (DERIVED.PROP_BLOCK), which is right for the Zones view and
   wrong here: with a town and the world on screen during a walking day, each
   tick rebuilt both, a scan of every square and every prop, thirty times a
   second. So each node stores its blockers, lent in with its map and taken
   back. */
// Where everyone on a node is at this hour: worked out from the schedules
// once per node and hour rather than once per frame, since a pan does not
// move the clock. Dropped with the other derived tables.
const atlasFolkCache = new Map();
const atlasBlockers = derivedMap('atlasBlockers');
/* The hour the World tab's people stand at. The tab does not walk the day
   (28 September 2026: the maintainer took the walk and the barks off it,
   and left them to the Zones view, on its jerk), so a day walking there
   shows here at the whole hour it has reached, the people at their posts. */
function atlasHour() { return window.MAP_WALK ? Math.floor(window.MAP_TIME) : window.MAP_HOUR; }
function atlasFolk(node) {
  const hour = atlasHour();
  const key = node.resid + '@' + hour;
  if (atlasFolkCache.has(key)) return atlasFolkCache.get(key);
  // Safe to give up while the view moves because this returns before the
  // cache is written: an empty list is not remembered, so the people are
  // back the moment the gesture ends.
  const e = mapRenderIfCheap(node.resid);
  if (!e || !e.result) return [];
  const keep = window.CUR_MAP, keepBlock = DERIVED.PROP_BLOCK;
  let folk = [];
  try {
    window.CUR_MAP = { resid: node.resid, level: node.resid & 0xFF, m: e.result.m,
                       mapData: e.mapData, TS: e.result.tileSize,
                       tilesW: node.w, tilesH: node.h };
    DERIVED.PROP_BLOCK = atlasBlockers.get(node.resid) || null;
    buildPropBlockers(node.resid, e.result.m);
    folk = charactersOnLevel(node.resid & 0xFF, hour);
    deconflictPositions(folk);
    // Which doors somebody is standing in, for atlasPeople to draw open.
    folk.doors = propDoors();
    folk.W = e.result.m.width;
  } catch (err) { folk = []; quiet(err, 'the people on 0x' + node.resid.toString(16)); }
  finally {
    if (DERIVED.PROP_BLOCK) atlasBlockers.set(node.resid, DERIVED.PROP_BLOCK);
    window.CUR_MAP = keep; DERIVED.PROP_BLOCK = keepBlock;
  }
  if (atlasFolkCache.size > 64) atlasFolkCache.clear();
  atlasFolkCache.set(key, folk);
  return folk;
}
function atlasPeople(ctx, node, r, ppt) {
  if (ppt < window.ATLAS_TUNE.peopleAt) return;
  const e = mapRenderIfCheap(node.resid);
  if (!e || !e.result) return;
  const per = r.w / node.w;
  const folk = atlasFolk(node);
  if (!folk.length) return;
  const tiles = getPropTileList();
  const scale = per / 32;
  // A sprite is pixel art and is blitted as such: the node painter leaves
  // smoothing on for its scaled renders, and a person drawn through it was
  // a blur at every zoom (the maintainer, 9 September 2026).
  ctx.imageSmoothingEnabled = false;
  if (folk.doors) drawOpenDoors(ctx, per, folk, folk.doors, folk.W, r.x, r.y);
  for (const c of folk) {
    // Where the Zones view draws them: mid-stride between two squares while
    // the day walks, and nudged apart where two share a post.
    const cx = (c.fx !== undefined ? c.fx : c.x) + (c.nudgeX || 0);
    const cy = (c.fy !== undefined ? c.fy : c.y) + (c.nudgeY || 0);
    const x = cx * per, y = cy * per;
    if (r.x + x < -per || r.y + y < -per) continue;
    const base = tiles[c.proptype];
    if (base === undefined) continue;
    const [pox, poy] = propOffsetFor(c.proptype, c.aspect, 0);
    drawTileAt(ctx, base + c.aspect, r.x + x - pox * scale, r.y + y - poy * scale,
               true, per, 0, c.rotated);
  }
  drawOverPeople(ctx, per, folk, e.result.overOps, r.x, r.y);
  atlasHatchlings(ctx, node, r, per, e.result.allProps || [], tiles, scale);
  ctx.imageSmoothingEnabled = true;
}
/* What each egg hatches, drawn faded on the egg's square (the maintainer,
   9 December 2026: "show on the World map the spawned creature wherever it
   would spawn"). TActiveMonster::HatchEgg tries the egg's square first for
   the first of each record's count, if nothing stands there, and sends the
   rest on random steps from it, up to 15 squares off. The egg's square is
   therefore the one place every hatch tries, and "×n" beside it is the
   count (the record's Data2). Only the eggs that hatch (kind 0, aspect 0),
   and each record they hold, a creature or a thing (containerContents, as
   the egg's card has them). Faded, since a hatchling is not there until the
   party comes near and the egg's chance and hours allow it; the dotted ring
   and its card have those. Drawn on the people's layer at the people's
   zoom, and kept on the node once read. */
function atlasHatchlings(ctx, node, r, per, allProps, tiles, scale) {
  if (!node._hatch) {
    const out = [];
    for (const g of allProps) {
      if (g.flags !== 0x42 || g.aspect !== 0) continue;
      const held = containerContents(g, allProps);
      held.forEach((h, k) => out.push({ x: g.x, y: g.y, k, proptype: h.proptype, n: h.d2 }));
    }
    node._hatch = out;
  }
  if (!node._hatch.length) return;
  const keepAlpha = ctx.globalAlpha;
  ctx.font = canvasFace(12);
  ctx.textAlign = 'left';
  for (const h of node._hatch) {
    const base = tiles[h.proptype];
    if (base === undefined) continue;
    // A second record in one egg sits a quarter square across, so both show.
    const x = r.x + (h.x + h.k * 0.25) * per, y = r.y + (h.y - h.k * 0.25) * per;
    if (x < -per || y < -per) continue;
    const [pox, poy] = propOffsetFor(h.proptype, 0, 0);
    ctx.globalAlpha = keepAlpha * 0.55;
    drawTileAt(ctx, base, x - pox * scale, y - poy * scale, true, per, 0, false);
    if (h.n > 1) {
      ctx.globalAlpha = keepAlpha;
      const text = '×' + h.n, tw = atlasTextWidth(ctx, text);
      ctx.fillStyle = 'rgba(8,7,5,.78)';
      ctx.fillRect(x + per - tw - 6, y + per - 15, tw + 6, 15);
      ctx.fillStyle = '#e8dfc0';
      ctx.fillText(text, x + per - tw - 3, y + per - 4);
    }
  }
  ctx.globalAlpha = keepAlpha;
}

/* The ways through, marked where they are.

   A mouth is a connection rather than a place, so it has a ring on the
   square it is on and its name beside it -- not a picture of what is behind
   it, which would be putting an unlocated map on located ground. Only where
   the node is big enough for the ring to mean a square.

   One colour for every ring since 9 September 2026 (the maintainer): a
   way up, down or across is a way, and the name beside it shows where it
   leads. */
/* The width of a label, measured once per name per face.

   measureText is not free and the names do not change: at mid zoom this pass
   was measuring two dozen of them on every frame of a pan. The key includes
   the font as well as the name, because canvasFace reads FACE_STACK_NOW and
   the reader can change the face -- a cache on the name alone would keep the
   old face's widths and mis-size every box behind every label. */
const _atlasTextW = new Map();
function atlasTextWidth(ctx, s) {
  const key = ctx.font + '\u0000' + s;
  let w = _atlasTextW.get(key);
  if (w === undefined) {
    w = Math.round(ctx.measureText(s).width);
    if (_atlasTextW.size > 512) _atlasTextW.clear();
    _atlasTextW.set(key, w);
  }
  return w;
}

function atlasPaintMouths(ctx, drawn, vw, vh) {
  const out = [];
  // Canvas text is not reached by the sheet's rem scale, so these sizes and
  // the boxes behind them are held level with it by hand.
  ctx.font = canvasFace(14);
  ctx.textAlign = 'left';
  // Every passage is ringed now, so rings stand side by side and their
  // labels would lie on top of each other. The ring is the thing -- it is
  // what is tapped -- so a label whose box is already taken is dropped and
  // the ring still drawn, the way the place names handle a collision.
  const labeled = [];
  /* One path for every ring on a node, not one stroke each -- the same fix
     the eggs below got on 12 September 2026, and for the same reason. The
     mouths were left out of it then, which is why the tab was still jerky at
     mid zoom: measured on 13 September at 12 px a world square, this pass was
     121 of the frame's 125 canvas operations, some two dozen visible passages
     each doing beginPath, arc, stroke and a separate measureText. A stroke
     is the call that rasterises, so two dozen of them a frame is the cost.

     radius, width and colour are the same for every ring on a node -- they
     come from `per` -- so the state is set once outside the loop, and an arc
     is preceded by a moveTo to the arc's start or the path joins it to the one
     before with a straight line (the note in the egg loop). The labels need
     the ring already stroked under them, so they are collected here and drawn
     in a second pass after the stroke. */
  const labelQueue = [];
  for (const { node, r } of drawn) {
    const per = r.w / node.w;
    if (per < window.ATLAS_TUNE.mouthAt) continue;
    const rad = Math.max(5, per * 0.7);
    // Collected before anything is drawn, so a node whose rings are all off
    // screen costs no path and no stroke at all. Stroking unconditionally
    // per node put an empty stroke into every frame -- the world-tab pin
    // went from 13 rings in one stroke to 13 in two the moment this loop
    // was batched, which is the batching paying a toll instead of saving.
    const rings = [];
    for (const m of atlasMouths(node)) {
      const x = r.x + (m.x + 0.5) * per, y = r.y + (m.y + 0.5) * per;
      if (x < -60 || y < -20 || x > vw + 60 || y > vh + 20) continue;
      rings.push({ x, y });
      labelQueue.push({ m, x, y, rad });
      out.push({ m, node, x, y, per, rad: Math.max(rad, 11) });
    }
    if (!rings.length) continue;
    ctx.save();
    ctx.strokeStyle = 'rgba(196,164,100,.85)';
    ctx.lineWidth = Math.max(1.5, per / 12);
    ctx.beginPath();
    for (const { x, y } of rings) {
      ctx.moveTo(x + rad, y);
      ctx.arc(x, y, rad, 0, Math.PI * 2);
    }
    ctx.stroke();
    ctx.restore();
  }
  for (const { m, x, y, rad } of labelQueue) {
    const text = m.label || m.name;
    const tw = atlasTextWidth(ctx, text);
    const box = { x0: x + rad + 3, y0: y - 9, x1: x + rad + 11 + tw, y1: y + 9 };
    if (labeled.some(q => box.x0 < q.x1 && box.x1 > q.x0 && box.y0 < q.y1 && box.y1 > q.y0)) continue;
    labeled.push(box);
    ctx.fillStyle = 'rgba(8,7,5,.78)';
    ctx.fillRect(box.x0, box.y0, tw + 8, 18);
    ctx.fillStyle = '#e8dfc0';
    ctx.fillText(text, x + rad + 7, y + 4);
  }
  // The eggs: records with flags 0x42, which delvmod names EGG and which
  // are scripted triggers rather than props -- the disturbed sand on the
  // island in the lake near Kosha is one (the way down to Omen's test, by
  // the community's walkthroughs). A faint dotted ring at close zoom. The
  // file does not say what an egg does; its aspect is the kind, and what
  // each kind does is the application's -- see EGG_KIND_NAMES.
  for (const { node, r } of drawn) {
    const per = r.w / node.w;
    if (per < 12) continue;
    if (!node._eggs) {
      // Flags 0x42 is EGG and 0x44 is ROOF (delvmod delv/level.py), and the
      // two were taken together here until 11 September 2026, which ringed
      // the archive's 298 roof placements as triggers. The "prop type" bits
      // are the egg's argument, so they are not tested.
      try { const e = mapRenderFor(node.resid, true); node._eggs = ((e && e.result && e.result.allProps) || []).filter(p => p.flags === 0x42); }
      catch (e) { node._eggs = []; }
    }
    /* One path for every egg on this node, not one dashed stroke each.
       Measured on 12 September 2026 after a report that the World tab was
       still jerky at mid zoom: a single frame was 786 canvas operations and
       781 of them were here. 123 visible eggs each did save, setLineDash,
       beginPath, arc, stroke, restore, and a dashed stroke is among the
       slowest things a canvas does -- so a pan issued 123 of them a frame.
       Zoomed out the whole pass is gated off by `per`, which is exactly why
       it was smooth there and not here. The state is set once now and
       everything strokes together, which is the same picture for a fraction
       of the work and does not depend on which kinds are on the map.

       An arc begins at angle zero, so each ring needs a moveTo to the ring's
       start or the path joins it to the one before with a straight line.
       rect() opens a new subpath and needs no such thing. */
    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = 'rgba(220,220,255,.55)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (const g of node._eggs) {
      const x = r.x + (g.x + 0.5) * per, y = r.y + (g.y + 0.5) * per;
      if (x < -20 || y < -20 || x > vw + 20 || y > vh + 20) continue;
      // Rooms are NOT drawn here. A kind-8 egg covers a rectangle, and the
      // world map is a picture of an island: a score of room outlines tiling
      // a town is clutter at this scale, and the maintainer asked for them on
      // the zone view instead, where one map fills the screen and they can be
      // turned on and off (MAP_MARKS.rooms, drawMapMarks). The World tab shows
      // the triggers that act on a single square.
      if (g.aspect === 8) continue;
      const rad = per * 0.45;
      ctx.moveTo(x + rad, y);
      ctx.arc(x, y, rad, 0, Math.PI * 2);
    }
    ctx.stroke();
    ctx.restore();
  }
  ctx.textAlign = 'center';
  return out;
}

// The dotted ring is an egg: a prop record with flags 0x42, which delvmod
// names EGG, a scripted trigger on a square rather than a thing on it. The
// card shows which kind it is and what the kind's argument means, so the room
// eggs read as rooms and the zoneports as ways out.
function atlasEggAt(node, tx, ty, linked) {
  if (!node._eggs) {
    // Flags 0x44 is ROOF, not an egg; see the note in the draw loop above.
    // The whole prop list is kept beside them: what a hatching egg contains
    // is not in the egg's record but in the records that point at it as their
    // container, as with a chest's contents.
    try {
      const e = mapRenderFor(node.resid, true);
      node._allProps = (e && e.result && e.result.allProps) || [];
      node._eggs = node._allProps.filter(p => p.flags === 0x42);
    } catch (e) { node._eggs = []; node._allProps = []; }
  }
  // An egg on the square answers first, whatever its kind. Failing that, a
  // room is a rectangle rather than a square (eggRect), so a square inside
  // one is in that room even though nothing is on it -- which is most of a
  // room: the archive's room rectangles cover 6,094 squares between them.
  // Where two rooms overlap, and 39 squares do, the lowest-indexed egg is used,
  // because the application's draw loop walks the list backwards and stores
  // CurrentRoom on every match, so the first entry is what is left standing.
  const g = node._eggs.find(g => g.x === tx && g.y === ty);
  if (g) return 'a scripted trigger (an egg): ' + eggDetail(g, node._allProps, linked);
  const room = node._eggs.filter(e => e.aspect === 8 && eggCovers(e, tx, ty))
                         .sort((a, b) => a.index - b.index)[0];
  if (!room) return '';
  return 'inside a room: ' + eggDetail(room, node._allProps, linked);
}
/* The picked square, ringed the way Zones rings its selection (white over a
   dark edge, corner ticks when small), on whichever drawn node it is
   in. atlasInspect sets ATLAS_SEL; a second tap on the square clears it. */
function atlasPaintSelection(ctx, drawn) {
  const sel = window.ATLAS_SEL;
  if (!sel) return;
  const d = drawn.find(x => x.node.resid === sel.resid);
  if (!d) return;
  const per = d.r.w / d.node.w;
  if (per < 2) return;
  const x = d.r.x + sel.tx * per, y = d.r.y + sel.ty * per;
  ctx.save();
  ctx.lineWidth = Math.max(2, per / 10); ctx.strokeStyle = 'rgba(0,0,0,.75)';
  ctx.strokeRect(x + 1, y + 1, per - 2, per - 2);
  ctx.lineWidth = Math.max(1, per / 16); ctx.strokeStyle = '#ffffff';
  ctx.strokeRect(x + 1, y + 1, per - 2, per - 2);
  const t = Math.max(3, per * 0.34);
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x - 2, y + t); ctx.lineTo(x - 2, y - 2); ctx.lineTo(x + t, y - 2);
  ctx.moveTo(x + per + 2 - t, y - 2); ctx.lineTo(x + per + 2, y - 2); ctx.lineTo(x + per + 2, y + t);
  ctx.moveTo(x - 2, y + per + 2 - t); ctx.lineTo(x - 2, y + per + 2); ctx.lineTo(x + t, y + per + 2);
  ctx.moveTo(x + per + 2 - t, y + per + 2); ctx.lineTo(x + per + 2, y + per + 2); ctx.lineTo(x + per + 2, y + per + 2 - t);
  ctx.stroke();
  ctx.restore();
}
/* A ring around every town still wearing its roofs: a tap on one goes in
   (atlasZoomIntoTown), and the ring shows it the way the mouths' rings do. */
/* A town at a distance is ringed: a circle around its whole map, drawn
   while it still wears its roofs. The circle is also what a tap hits
   (atlasTownAt): until 29 September 2026 a tap went in only inside the
   map's rectangle, which left the circle's rim outside it, and most of a
   small town under a finger, doing nothing (the maintainer: tapping
   anywhere in the circle should take you there). */
function atlasTownRing(r) { return { cx: r.x + r.w / 2, cy: r.y + r.h / 2, rad: Math.hypot(r.w, r.h) / 2 + 4 }; }
// The town whose circle a tap falls in, the nearest centre where circles
// overlap, or null. A small circle is given the same 11 px a ring has.
function atlasTownAt(px, py) {
  if (atlasBelowTop()) return null;
  let hit = null, hitD = Infinity;
  for (const { node, r } of (window.ATLAS_DRAWN || [])) {
    if (!node.depth || r.w >= 540) continue;
    const c = atlasTownRing(r), d = Math.hypot(px - c.cx, py - c.cy);
    if (d <= Math.max(c.rad, 11) && d < hitD) { hit = node; hitD = d; }
  }
  return hit;
}
// Returns how many rings it drew, for the circle hint.
function atlasPaintTowns(ctx, drawn, vw, vh) {
  if (atlasBelowTop()) return 0;
  let n = 0;
  for (const { node, r } of drawn) {
    if (!node.depth || r.w >= 540) continue;
    const { cx, cy, rad } = atlasTownRing(r);
    if (cx + rad < 0 || cy + rad < 0 || cx - rad > vw || cy - rad > vh) continue;
    n++;
    ctx.strokeStyle = 'rgba(196,164,100,.85)';
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.stroke();
  }
  return n;
}

/* The names.

   Drawn last, over everything, biggest node first so a collision drops the
   smaller place; a node too small to have been drawn at all is not named. */
function atlasLabels(ctx, drawn, vw, vh) {
  ctx.font = canvasFace(15);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  const placed = [];
  const named = drawn.filter(d => d.node.depth).sort((a, b) => b.r.w - a.r.w);
  for (const { node, r } of named) {
    const tw = Math.round(ctx.measureText(node.name).width) + 10;
    const cx = Math.round(r.x + r.w / 2);
    const ty = Math.round(r.y + r.h + 16);
    if (cx < -tw || cx > vw + tw || ty < 0 || ty > vh) continue;
    const box = { x0: cx - tw / 2, y0: ty - 13, x1: cx + tw / 2, y1: ty + 5 };
    if (placed.some(q => box.x0 < q.x1 && box.x1 > q.x0 && box.y0 < q.y1 && box.y1 > q.y0)) continue;
    placed.push(box);
    ctx.fillStyle = 'rgba(8,7,5,.7)';
    ctx.fillRect(box.x0, box.y0, tw, 18);
    ctx.fillStyle = node.sealed ? '#c9bb92' : '#e8dfc0';
    ctx.fillText(node.name, cx, ty);
  }
}

/* The palette animation, which in the atlas costs nothing to arrange.

   The panel had to repaint animated squares into the base canvas and then
   again into the detail lens, because the two are separate pictures kept in
   step. The atlas redraws the whole scene every frame regardless, so the
   animation is simply a frame counter and a repaint -- there is nothing to
   keep in step with anything.

   Seven frames a second, the rate the palette has always cycled at, and only
   while the tab is the one on screen. */
/* The palette's clock, and nothing else. The tab walked the day too, from
   23 September 2026, a tick every 35 ms repainting the people's layer, and
   repainted it again whenever the barks turned over; the maintainer took
   both off the tab on 28 September, when it was jerky again, and they are
   the Zones view's (startMapAnimation) alone. Walking cost a third of a
   processor slowed fourfold at rest inside Cademia; the barks a quarter of
   a millisecond a frame. */
let atlasAnimTimer = null;
function startAtlasAnimation() {
  stopAtlasAnimation();
  atlasAnimTimer = setInterval(() => {
    if (!window.ATLAS || window.CUR_SUBN !== 'WORLD') return;
    if (!window.MAP_ANIM || atlasView.touching) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    mapAnimFrame = (mapAnimFrame + 1) % 8;
    schedulePaintAtlas();
  }, 140);
  if (atlasAnimTimer && typeof atlasAnimTimer.unref === 'function') atlasAnimTimer.unref();
}
function stopAtlasAnimation() {
  if (atlasAnimTimer) { clearInterval(atlasAnimTimer); atlasAnimTimer = null; }
}

/* What is outside the map: the folder it is lying on.

   The first version of this filled it with the world's border water --
   Cythera is an island and 434 squares of its border are tile 0x8 -- and it
   was a worse idea than it sounds. Painting sea beyond the edge of the map
   asserts that the sea goes on, which is the same class of claim as putting
   an underground on the world: the file covers what is inside the 256x256
   grid and nothing whatever outside it. The manila of the folder
   shows the honest thing, which is that the map stops here.

   So the canvas is simply cleared, and what shows through is the sheet the
   World tab is drawn on. */
/* The ground under everything: black below ground, and on the surface the
   sea. The world map is a rectangle and Cythera is an island in it, so
   outside the rectangle the view is filled with the world's water tile,
   laid on the world's grid at the current zoom, and the map's edge stops
   being an edge. The tile is whichever tile is commonest along the world's
   border, read off the rendered map, so it is the file's sea and not ours. */
let atlasWaterCache = null;
/* The colour of the sea, as one number: the average of the sea ring just
   inside the world map's black frame. Plain rather than a tile, so that
   what is outside the map is not mistaken for map. */
function atlasWaterTile() {
  if (atlasWaterCache !== null) return atlasWaterCache || null;
  atlasWaterCache = false;
  try {
    const e = mapRenderFor(WORLD_MAP_RESID, true);
    const cv = e && e.result && e.result.canvas;
    const ts = e && e.result && e.result.tileSize;
    if (!cv || !ts || !cv.getContext) return null;
    const g = cv.getContext('2d');
    const W = e.result.width, H = e.result.height;
    // The ring of squares just inside the black frame is open sea all the
    // way round; its average colour, over every non-black pixel, is the sea.
    let r = 0, gg = 0, b = 0, n = 0;
    const take = (x, y) => {
      const d = g.getImageData(x * ts, y * ts, ts, ts).data;
      for (let i = 0; i < d.length; i += 4) { if (d[i] + d[i + 1] + d[i + 2] < 24) continue; r += d[i]; gg += d[i + 1]; b += d[i + 2]; n++; }
    };
    for (let k = 2; k <= 6; k++) {
      for (let x = k; x < W - k; x += 2) { take(x, k); take(x, H - 1 - k); }
      for (let y = k; y < H - k; y += 2) { take(k, y); take(W - 1 - k, y); }
    }
    if (!n) return null;
    atlasWaterCache = { ts, rgb: [Math.round(r / n), Math.round(gg / n), Math.round(b / n)] };
  } catch (e) { atlasWaterCache = false; }
  return atlasWaterCache || null;
}
function paintAtlasGround(ctx, vw, vh) {
  ctx.fillStyle = '#000';
  const sc = atlasScene();
  const w = sc && sc.surface ? atlasWaterTile() : null;
  if (w) ctx.fillStyle = 'rgb(' + w.rgb.join(',') + ')';
  ctx.fillRect(0, 0, vw, vh);
}

function hideAtlasHover() {
  const el = document.getElementById('atlasHover');
  if (el) { el.style.display = 'none'; atlasHoverKey = ''; }
}

/* Opening the tab on the atlas.

   Two elements, and they are the whole of the handover: the sheet steps aside
   and the atlas panel moves into its place in the folder. Nothing in
   the map panel changes, so there is nothing to give back -- which is the
   point. Sharing that panel produced every regression the World tab has had:
   first CUR_MAP, then the panel's elements, then the class that unframed the
   sheet. */
function renderAtlasView() {
  stopAllViewActivity();
  try { document.body.classList.add('worldTab'); } catch (e) { quiet(e); }
  const sheet = document.getElementById('tabSheet');
  if (sheet) sheet.style.display = 'none';
  const panel = document.getElementById('atlasPanel');
  if (panel) panel.style.display = 'block';
  window.CUR_MAP = null;
  ensureAtlasCanvas();
  setupAtlasInteraction();
  renderAtlasBar();
  // The selection bar under the zoom row shows that until a square is picked.
  const insp = document.getElementById('atlasInspect');
  if (insp && !insp.innerHTML) atlasInspectShow('<span class="inspDim">Nothing selected. Tap a square to see what is on it.</span>');
  const start = () => {
    const vp = document.getElementById('atlasViewport');
    if (!vp || vp.clientWidth < 40) { setTimeout(start, 50); return; }
    atlasSizeViewport();
    atlasFit();
    atlasSyncZoomLabel();
    paintAtlas();
    buildWorldThumbs();
    startAtlasAnimation();
    atlasZoomHintShow();
    atlasEnterHintAtFit();
  };
  start();
}

function atlasFitAndPaint() { atlasFit(); atlasSyncZoomLabel(); paintAtlas(); }

/* The hint that the map zooms (the maintainer, 16 October 2026: give a
   hint that the world map zooms, when a visitor sees it). It shows each
   time the tab opens on the whole world, with the gesture for the
   visitor's screen: a pinch on a touch screen, the wheel with a mouse.
   The first zoom puts it away for the rest of the visit, and it fades
   after eight seconds anyway, so it never sits over the map for long.
   It is bare text over the map, not a chip: a bordered chip read as a
   button that did nothing (the maintainer, 16 October 2026). On a touch
   screen two arrows run outward on one line through the middle of the
   text, up-right and down-left: a right hand's thumb sits below and left
   of its forefinger, so that is the line the two part along in a pinch.
   Up-left and down-right, the first try, was the left hand's. */
const ATLAS_HINT_ARROW = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12H20M20 12l-6-6M20 12l-6 6" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
let _atlasZoomed = false, _atlasHintTimer = null;
function atlasZoomHintShow() {
  const hint = document.getElementById('atlasZoomHint');
  if (!hint || _atlasZoomed || atlasBelowTop()) return;
  let touch = false;
  try { touch = matchMedia('(hover: none) and (pointer: coarse)').matches; } catch (e) { quiet(e); }
  hint.innerHTML = touch
    ? '<span class="zhArrow zhUpRight">' + ATLAS_HINT_ARROW + '</span><span>Pinch to zoom in</span>' +
      '<span class="zhArrow zhDownLeft">' + ATLAS_HINT_ARROW + '</span>'
    : '<span>Scroll to zoom in</span>';
  hint.classList.add('shown');
  if (_atlasHintTimer) clearTimeout(_atlasHintTimer);
  _atlasHintTimer = setTimeout(atlasZoomHintHide, 8000);
}
/* The hint that a circle is a way in (the maintainer, 17 October 2026: a
   tap or click on a circle to enter, below the island, in the pinch hint's
   style). The circles are not drawn at the whole island's zoom, where a
   town is a few pixels across, so the hint waits for the first paint that
   draws one on the screen (paintAtlas), once a visit. It goes when a
   circle is taken, and after eight seconds. */
let _atlasEnterShown = false, _atlasEnterTimer = null;
function atlasEnterHintShow() {
  _atlasEnterShown = true;
  const hint = document.getElementById('atlasEnterHint');
  if (!hint) return;
  let touch = false;
  try { touch = matchMedia('(hover: none) and (pointer: coarse)').matches; } catch (e) { quiet(e); }
  hint.innerHTML = '<span class="ehRing"></span><span>' + (touch ? 'Tap' : 'Click') + ' a circle to enter</span>';
  hint.classList.add('shown');
  if (_atlasEnterTimer) clearTimeout(_atlasEnterTimer);
  _atlasEnterTimer = setTimeout(() => atlasEnterHintHide(), 8000);
}
/* On a phone the island is fitted by its width and leaves sea above and
   below it, room the maintainer wanted kept for the hints (17 October
   2026), and asked for the circle hint in the sea below the land from the
   start rather than at the first circle. So when the tab opens on the
   whole island with room under the land for a line of text, the hint is
   shown there, centred in the gap; with no such room, a landscape screen,
   it waits for a circle as above and sits at the bottom of the map. It
   stays where it was put while the map moves under it, as the pinch hint
   does, and goes after the same eight seconds. */
function atlasEnterHintAtFit() {
  const hint = document.getElementById('atlasEnterHint');
  const vp = document.getElementById('atlasViewport');
  const sc = atlasScene();
  if (!hint || !vp || !sc || !sc.surface || _atlasEnterShown) return;
  const b = atlasLandBounds();
  if (!b) return;
  const landBottom = atlasView.y + b.y1 * atlasView.Z, gap = vp.clientHeight - landBottom;
  if (!(gap >= 56)) return;
  hint.style.top = Math.round(landBottom + gap / 2) + 'px';
  hint.style.bottom = 'auto';
  hint.classList.add('inGap');
  atlasEnterHintShow();
}
// `done`: a circle was taken, so the hint is not needed this visit.
function atlasEnterHintHide(done) {
  if (done) _atlasEnterShown = true;
  if (_atlasEnterTimer) { clearTimeout(_atlasEnterTimer); _atlasEnterTimer = null; }
  const hint = document.getElementById('atlasEnterHint');
  if (hint) hint.classList.remove('shown');
}
function atlasZoomHintHide() {
  if (_atlasHintTimer) { clearTimeout(_atlasHintTimer); _atlasHintTimer = null; }
  const hint = document.getElementById('atlasZoomHint');
  if (hint) hint.classList.remove('shown');
}

/* The map and its zoom row fill the screen below the tabs, whatever the
   screen (the maintainer, 2 October 2026: the whole world and the zoom bar
   on the screen when the page opens). The sheet's 78vh, and a phone's
   100svh minus an estimate of the chrome above, either ran the zoom row off the
   bottom or left a gap, because what sits above the map differs by screen.
   So it is measured: the viewport's top in the page, the zoom row's height
   and the gap between them, taken from the window's height. Set inline,
   which the stylesheet's heights give way to; full screen is left to the
   sheet. A change of height alone is not followed, since a phone's address
   bar coming and going would make the map jump under the finger. */
let _atlasSizedFor = 0;
function atlasSizeViewport(force) {
  const vp = document.getElementById('atlasViewport');
  const row = document.getElementById('atlasZoomRow');
  if (!vp || !row || atlasIsFull()) return;
  // Listened for from the first sizing, not at load, where the harnesses'
  // window has no addEventListener.
  if (!atlasSizeViewport.listening) {
    atlasSizeViewport.listening = true;
    window.addEventListener('resize', () => {
      const p = document.getElementById('atlasPanel');
      if (p && p.style.display !== 'none' && window.innerWidth !== _atlasSizedFor) { atlasSizeViewport(true); schedulePaintAtlas(); }
    });
  }
  if (!force && _atlasSizedFor === window.innerWidth && vp.style.height) return;
  _atlasSizedFor = window.innerWidth;
  const top = vp.getBoundingClientRect().top + (window.scrollY || 0);
  const gap = parseFloat(getComputedStyle(row).marginTop) || 0;
  const h = Math.floor(window.innerHeight - top - row.offsetHeight - gap - 8);
  vp.style.height = Math.max(320, h) + 'px';
  atlasPlaceInspect();
}

/* The card for a picked square lies over the map rather than under it, so
   what is on a square and the links to it are on the screen with the map
   (the maintainer, 2 October 2026). A column at the right on a wide screen,
   a sheet over the bottom of the map on a narrow one; it scrolls inside
   itself, and with nothing picked it is not shown at all. Placed against
   the viewport, whose top moves when the bar above it shows. */
function atlasPlaceInspect() {
  const host = document.getElementById('atlasInspect');
  const vp = document.getElementById('atlasViewport');
  if (!host || !vp) return;
  const top = vp.offsetTop, h = vp.clientHeight;
  if (window.innerWidth >= 700) {
    host.style.top = (top + 8) + 'px'; host.style.bottom = '';
    host.style.maxHeight = Math.max(120, h - 16) + 'px';
  } else {
    // Hung from the map's bottom edge and no taller than two fifths of it,
    // so the square picked in the middle stays in sight above it.
    const panel = host.offsetParent || vp.parentNode;
    host.style.top = '';
    host.style.bottom = (panel.clientHeight - (top + h) + 8) + 'px';
    host.style.maxHeight = Math.max(120, Math.round(h * 0.4)) + 'px';
  }
}
function atlasInspectShow(html, picked) {
  const host = document.getElementById('atlasInspect');
  if (!host) return;
  host.innerHTML = (picked ? '<button class="secondary inspClose" aria-label="Close" onclick="atlasInspectClose()">×</button>' : '') + html;
  host.classList.toggle('inspOpen', !!picked);
  host.style.display = '';
  host.scrollTop = 0;
  atlasPlaceInspect();
}
function atlasInspectClose() {
  window.ATLAS_SEL = null;
  atlasInspectShow('<span class="inspDim">Nothing selected. Tap a square to see what is on it.</span>');
  paintAtlas();
}

/* The map the whole screen.

   Where the browser lets an element go full screen (desktop browsers, Chrome
   on Android) the page requests it for the panel; where it does not -- Safari
   and every other browser on an iPhone allow it only for video -- the panel is
   pinned over the page instead (body.atlasFull), which is as full as the OS
   permits there: the address bar stays. Either way the panel retains its zoom
   row and inspector under the viewport, and paints at the new size through the
   same resize check paintAtlas already makes. Escape leaves the pinned mode,
   as it does the real one. */
function atlasIsFull() {
  return !!(document.fullscreenElement || document.webkitFullscreenElement) ||
         document.body.classList.contains('atlasFull');
}
function atlasToggleFull() {
  const panel = document.getElementById('atlasPanel');
  if (!panel) return;
  if (atlasIsFull()) {
    try {
      if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen();
      else if (document.webkitFullscreenElement && document.webkitExitFullscreen) document.webkitExitFullscreen();
    } catch (e) { quiet(e); }
    document.body.classList.remove('atlasFull');
  } else {
    const req = panel.requestFullscreen || panel.webkitRequestFullscreen;
    let fullscreenRequested = false;
    if (req) {
      try {
        const p = req.call(panel);
        fullscreenRequested = true;
        if (p && typeof p.catch === 'function') p.catch(() => { document.body.classList.add('atlasFull'); atlasAfterFullChange(); });
      } catch (e) { fullscreenRequested = false; }
    }
    if (!fullscreenRequested) document.body.classList.add('atlasFull');
  }
  atlasAfterFullChange();                  // the pinned mode is immediate
  setTimeout(atlasAfterFullChange, 60);    // the real one comes on a separate event
}
function atlasAfterFullChange() {
  const b = document.getElementById('atlasFullBtn');
  const full = atlasIsFull();
  if (b) b.textContent = full ? 'Full screen off' : 'Full screen';
  const ov = document.getElementById('atlasFullOverlay');
  if (ov) ov.style.display = full ? 'flex' : 'none';
  if (full) atlasUpdateFullOverlay(window.ATLAS_DRAWN || []);
  if (window.CUR_SUBN === 'WORLD') schedulePaintAtlas();
}
/* The overlay's one line: where the middle of the screen is. Below ground it
   is the place you came into; on the surface it is the deepest place drawn
   under the middle of the view, else the island. */
function atlasCurrentPlaceName(drawn) {
  const b = atlasBelowTop();
  if (b) return b.name;
  const vp = document.getElementById('atlasViewport');
  if (!vp) return 'Cythera';
  const cx = vp.clientWidth / 2, cy = vp.clientHeight / 2;
  let best = null;
  for (const { node, r } of drawn || []) {
    if (!node.depth) continue;
    if (cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h && (!best || node.depth > best.node.depth)) best = { node, r };
  }
  return best ? best.node.name : 'Cythera';
}
function atlasUpdateFullOverlay(drawn) {
  const w = document.getElementById('atlasFullWhere'), up = document.getElementById('atlasFullUp');
  if (!w) return;
  const b = atlasBelowTop();
  w.textContent = atlasCurrentPlaceName(drawn);
  if (up) { up.style.display = b ? '' : 'none'; up.title = b ? 'Back up to ' + b.fromName : ''; }
}
if (typeof document !== 'undefined' && document.addEventListener) {
  document.addEventListener('fullscreenchange', atlasAfterFullChange);
  document.addEventListener('webkitfullscreenchange', atlasAfterFullChange);
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && document.body.classList.contains('atlasFull')) atlasToggleFull();
  });
}

function ensureAtlasCanvas() {
  const vp = document.getElementById('atlasViewport');
  if (!vp) return null;
  let cv = document.getElementById('atlasCanvas');
  if (!cv) {
    cv = document.createElement('canvas');
    cv.id = 'atlasCanvas';
    cv.style.cssText = 'position:absolute; top:0; left:0; z-index:2; ' +
                       'max-width:none; max-height:none;';
    vp.appendChild(cv);
  }
  // renderMapResource hides it when Regions reclaims the panel.
  cv.style.display = '';
  return cv;
}

/* What is under a point on screen: the deepest node covering it, and the
   square of that node's map.

   The deepest is used, which is the whole of "which place am I in" -- there is
   no state to consult, and no way for it to be out of step with what is drawn.
   */
function atlasAt(px, py) {
  const sc = atlasScene();
  if (!sc) return null;
  let best = null;
  for (const node of sc.nodes) {
    const r = atlasRect(node, atlasView);
    if (px < r.x || py < r.y || px > r.x + r.w || py > r.y + r.h) continue;
    if (node.depth && r.w < window.ATLAS_TUNE.nodeFadeFrom) continue;
    if (!best || node.depth >= best.node.depth) {
      const per = r.w / node.w;
      best = { node, r, tx: Math.floor((px - r.x) / per), ty: Math.floor((py - r.y) / per) };
    }
  }
  return best;
}

/* Through a mouth, and back out again.

   Going down is a step rather than a zoom, and that is the honest shape of
   it: the archive gives a doorway, so what happens when you take it is that
   you are somewhere else, not that you are closer to where you were. Coming
   back restores the view you left, so the surface is where you put it down.

   Zooming out of an unlocated map also comes back, because that is the one
   gesture worth having in both directions and it costs a line. */
function atlasDescend(m, node, arriveZ) {
  // The card and the pick are the map's being left; they stayed up over
  // the map arrived at.
  window.ATLAS_SEL = null;
  try { atlasInspectShow('<span class="inspDim">Nothing selected. Tap a square to see what is on it.</span>'); hideAtlasHover(); } catch (e) { quiet(e); }
  const b = atlasBelowTop();
  DERIVED.ATLAS_BELOW.push({
    resid: m.dest.resid,
    name: m.name,
    fromName: node.name, fromResid: node.resid, kind: m.kind,
    at: { x: m.x, y: m.y },
    arrive: { x: m.dest.x, y: m.dest.y },
    view: { x: atlasView.x, y: atlasView.y, Z: atlasView.Z },
    wasBelow: !!b
  });
  const sc = atlasScene();
  const vp = document.getElementById('atlasViewport');
  if (sc && vp && vp.clientWidth > 40) {
    // Arrive on the square the zoneport puts you on: at half the zoom you
    // fell in at, or, taken by a tap, at a zoom that shows the room around
    // it rather than the whole map -- you came through a door.
    const vw = vp.clientWidth, vh = vp.clientHeight;
    const fit = Math.min(vw / sc.root.w, vh / sc.root.h);
    const zEnd = Math.max(fit * 0.6, Math.min(atlasMaxZ(), arriveZ || sc.root.ts * 0.75));
    const ax = m.dest.x + 0.5, ay = m.dest.y + 0.5;
    // From a dot: the whole map four pixels across, its arrival square on
    // the middle of the screen, and it stays on that square as it grows.
    const zDot = Math.min(zEnd / 60, 4 / Math.max(sc.root.w, sc.root.h));
    atlasView.Z = zDot; atlasView.x = vw / 2 - ax * zDot; atlasView.y = vh / 2 - ay * zDot;
    const sx = atlasView.x, sy = atlasView.y;
    renderAtlasBar();
    const ms = arriveZ ? window.ATLAS_TUNE.animMs : 0;
    if (ms) atlasFadeTo(1);
    atlasHoleAnimateTo(e => { atlasZoomOnto(ax, ay, zDot, zEnd, e, vw, vh, sx, sy); if (ms) atlasFadeTo(1 - e); }, ms, () => { atlasFadeTo(0); atlasSyncZoomLabel(); paintAtlas(); }, 'out');
    return;
  }
  atlasSyncZoomLabel();
  renderAtlasBar();
  paintAtlas();
}

function atlasAscend() {
  const prev = DERIVED.ATLAS_BELOW.pop();
  if (!prev) return;
  if (prev.view) { atlasView.x = prev.view.x; atlasView.y = prev.view.y; atlasView.Z = prev.view.Z; }
  atlasSyncZoomLabel();
  renderAtlasBar();
  paintAtlas();
}

/* Moving about in it.

   Pan and zoom act on the three numbers and the scene is redrawn. There is no
   transform to compose, no layer to keep in step and no settle to wait for,
   which is why this is fifteen lines where the panel's equivalent is a
   hundred and fifty. */
/* Gestures.

   A pinch or a drag is one gesture from the first finger down to the last
   finger up; a run of wheel clicks, or of slider moves, is one gesture until
   a pause. For a day a zoom that ended on a hole went through it; that was
   too eager even judged at the end, so now a gesture only moves the view,
   and a ring is taken by tapping it. The bookkeeping stays because it costs
   nothing and a later idea may need it. */
const atlasGesture = { active: false, z0: null, timer: null, rise: false };
// The last moment the reader moved the world. A background render (a
// miniature, a kept place, the map beside a ring) waits until the world has
// been still for a little, so it never lands in the middle of a pan.
let atlasBusyUntil = 0, atlasMovedAt = 0;
function atlasMarkBusy() { atlasMovedAt = Date.now(); atlasBusyUntil = atlasMovedAt + 500; }
// Still for long enough to make a tile of native art in (paintAtlasTiles):
// a shorter wait than the tail above, since a tile is what the eye is on.
function atlasSettled() { return !atlasInMotion() && Date.now() - atlasMovedAt >= ATLAS_TILE_SETTLE_MS; }
function atlasIsBusy() { return !!(atlasView.touching || window._atlasAnimating || Date.now() < atlasBusyUntil); }
/* Moving *now*, which is a different question from the one above and must
   stay one. atlasIsBusy has a 500 ms tail after a gesture so that
   background work never lands in the middle of a pan; that is right for
   timing when to start work and wrong for choosing what to draw, because
   it would leave the map coarse for half a second after it had already come
   to rest -- which is exactly when the sharp paint is needed. Separated
   after the first attempt at the judder fix used atlasIsBusy for both and
   the smoke reported the world's rings and Odemia's people missing: the
   checks pan and zoom, which marks busy, and then assert inside that
   window. */
function atlasInMotion() { return !!(atlasView.touching || window._atlasAnimating); }
// A slice of background work: now if the world is still, else a little later.
function atlasWhenStill(fn, ms) {
  const run = () => { if (atlasIsBusy()) { setTimeout(run, 250); return; } fn(); };
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(run, { timeout: ms || 2000 });
  else setTimeout(run, 120);
}
function atlasGestureBegin() {
  atlasMarkBusy();
  if (atlasGesture.active) return;
  atlasGesture.active = true; atlasGesture.z0 = atlasView.Z; atlasGesture.rise = false;
}
function atlasGestureEnd() {
  if (!atlasGesture.active) return;
  atlasGesture.active = false;
  atlasGesture.z0 = null;
  // Below ground, a zoom out that began at the floor and went on out
  // rises one level, to the map the view came down from (atlasZoomAround
  // sets rise; the maintainer, 17 October 2026). A zoom in still never
  // goes through anything.
  if (atlasGesture.rise) { atlasGesture.rise = false; if (atlasBelowTop()) atlasRiseOut(); }
  // A zoom goes nowhere by itself, since 6 September 2026: the maintainer
  // found that even judged at the end, a zoom that fell through a hole
  // fell through holes he was only looking at. A ring is taken by a tap.
}
// A wheel click or a slider move: part of a gesture that ends with a pause.
function atlasGestureTouch() {
  atlasMarkBusy();
  atlasGestureBegin();
  if (atlasGesture.timer) clearTimeout(atlasGesture.timer);
  atlasGesture.timer = setTimeout(() => { atlasGesture.timer = null; atlasGestureEnd(); }, 180);
}

/* The fall into a mouth, and the rise out of it.

   Going down: the view zooms onto the hole, drawing it to the middle as it
   grows, until its black square fills the screen; then the place below opens
   from nothing, centred on the square you arrive on, and settles at half the
   magnification the hole's map had when you went in. Coming up: the place
   shrinks to nothing around the square you arrived on, and the map above
   opens out from the blank middle of the hole, settling at half the
   magnification you went in at -- so the hole is there, and smaller, and a
   zoom in would have to mean it again. animMs of nought is a cut, which is
   also what a browser without animation frames has. */
// curve: 'in' accelerates all the way (the fall, which should still be
// gathering speed as the black closes over), 'out' starts fast and settles
// (a place opening from nothing).
// An animation through a hole: atlasAnimateTo with the world drawn at any
// zoom while it runs (atlasPastArt). A fall's done starts the rise, which
// sets the flag again before its first frame.
function atlasHoleAnimateTo(fn, ms, done, curve) {
  window._atlasHole = true;
  atlasAnimateTo(fn, ms, () => { window._atlasHole = false; if (done) done(); }, curve);
}
function atlasAnimateTo(fn, ms, done, curve) {
  if (!ms || typeof requestAnimationFrame !== 'function' || window.ATLAS_NO_ANIM) {
    fn(1); paintAtlas(); if (done) done(); return;
  }
  window._atlasAnimating = true;
  const t0 = Date.now();
  const step = () => {
    const t = Math.min(1, (Date.now() - t0) / ms);
    const e = curve === 'in' ? t * t * t : curve === 'out' ? 1 - Math.pow(1 - t, 3) : (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
    fn(e); paintAtlas();
    if (t < 1) requestAnimationFrame(step);
    else { window._atlasAnimating = false; if (done) done(); }
  };
  requestAnimationFrame(step);
}
// Zoom the view from z0 to z1 while a scene point (hx,hy: px at Z=1) drifts
// from where it is to the middle of the screen.
function atlasFadeTo(op) {
  const f = document.getElementById('atlasFade');
  if (f) f.style.opacity = String(Math.max(0, Math.min(1, op)));
}
function atlasZoomOnto(hx, hy, z0, z1, e, vw, vh, x0, y0) {
  const z = z0 * Math.pow(z1 / z0, e);
  const cx0 = x0 + hx * z0, cy0 = y0 + hy * z0;
  const cx = cx0 + (vw / 2 - cx0) * e, cy = cy0 + (vh / 2 - cy0) * e;
  atlasView.Z = z; atlasView.x = cx - hx * z; atlasView.y = cy - hy * z;
}
/* Through a ring, from wherever the view is: down into a place, or up out
   of one to the map the ring names. Both are drawn as the fall and the rise. */
function atlasTakeMouth(m, node) {
  if (window._atlasAnimating) return;
  atlasEnterHintHide(true);
  if (m.dest.resid === node.resid) atlasCrossWithin(m, node);
  else if (m.up) atlasRiseVia(m, node);
  else atlasFallInto(m, node);
}

/* A passage whose far end is on the same map.

   44 of the archive's 111 passages are these -- the Iron Mine's paired
   ladders, the Volcano's holes, Pnyx's five stairs -- and neither of the
   other two moves is right for one: there is no level to push onto the stack
   and none to pop off it. What happens is that you are somewhere else on the
   map you are already looking at, so the view goes in at the ring and comes
   out at the square the zoneport names, at the zoom it left. */
function atlasCrossWithin(m, node) {
  const vp = document.getElementById('atlasViewport');
  const z0 = atlasView.Z, x0 = atlasView.x, y0 = atlasView.y;
  const dx = node.ox + (m.dest.x + 0.5) * node.s, dy = node.oy + (m.dest.y + 0.5) * node.s;
  if (!vp || vp.clientWidth < 40) {
    atlasView.x = -dx * z0; atlasView.y = -dy * z0;
    atlasSyncZoomLabel(); paintAtlas(); return;
  }
  const vw = vp.clientWidth, vh = vp.clientHeight;
  const hx = node.ox + (m.x + 0.5) * node.s, hy = node.oy + (m.y + 0.5) * node.s;
  const z1 = Math.max(vw, vh) * 1.15 * (node.ts || 32) / node.s;
  atlasHoleAnimateTo(e => { atlasZoomOnto(hx, hy, z0, z1, e, vw, vh, x0, y0); atlasFadeTo(e); },
    window.ATLAS_TUNE.animMs, () => {
      atlasView.Z = z1; atlasView.x = vw / 2 - dx * z1; atlasView.y = vh / 2 - dy * z1;
      const sx = atlasView.x, sy = atlasView.y;
      atlasHoleAnimateTo(e => { atlasZoomOnto(dx, dy, z1, z0, e, vw, vh, sx, sy); atlasFadeTo(1 - e); },
        window.ATLAS_TUNE.animMs, () => { atlasFadeTo(0); atlasSyncZoomLabel(); paintAtlas(); }, 'out');
    }, 'in');
}
/* Up through a ring: the place shrinks to nothing around the ring's
   square, then the map the ring leads to opens from the blank middle of the
   square you come out on. Back to the map you came through, the zoom is half
   what you went in at; to anywhere else, a zoom that shows the place. */
function atlasRiseVia(m, node) {
  const b = atlasBelowTop();
  const vp = document.getElementById('atlasViewport');
  if (!b || !vp || vp.clientWidth < 40) { atlasAscend(); return; }
  const vw = vp.clientWidth, vh = vp.clientHeight;
  const ax = m.x + 0.5, ay = m.y + 0.5;
  const z0 = atlasView.Z, x0 = atlasView.x, y0 = atlasView.y;
  const zDot = Math.min(z0 / 60, 4 / Math.max(node.w, node.h));
  atlasHoleAnimateTo(e => { atlasZoomOnto(ax, ay, z0, zDot, e, vw, vh, x0, y0); atlasFadeTo(e); }, window.ATLAS_TUNE.animMs, () => {
    const dest = m.dest.resid;
    // Up to the surface: all the way out of the stack. Up to the map you
    // came through: one level.
    let prev = null;
    if (dest === WORLD_MAP_RESID || mapIsSurface(dest)) { while (DERIVED.ATLAS_BELOW.length) prev = DERIVED.ATLAS_BELOW.pop(); }
    else { prev = DERIVED.ATLAS_BELOW.pop(); while (DERIVED.ATLAS_BELOW.length && atlasBelowTop().resid !== dest) prev = DERIVED.ATLAS_BELOW.pop(); }
    renderAtlasBar();
    const sc = atlasScene();
    const dn = (sc && sc.nodes.find(n => n.resid === dest)) || (sc && sc.root);
    if (!sc || !dn) { atlasFadeTo(0); atlasSyncZoomLabel(); paintAtlas(); return; }
    const hx = dn.ox + (m.dest.x + 0.5) * dn.s, hy = dn.oy + (m.dest.y + 0.5) * dn.s;
    const zBig = Math.max(vw, vh) * 1.15 * (dn.ts || 32) / dn.s;
    const fit = Math.min(vw / sc.root.w, vh / sc.root.h);
    const back = prev && prev.fromResid === dest && prev.view;
    const zEnd = Math.max(fit * (atlasBelowTop() ? 0.6 : 0.9), back ? prev.view.Z / 2 : Math.min(atlasMaxZ(), 12 / dn.s));
    atlasView.Z = zBig; atlasView.x = vw / 2 - hx * zBig; atlasView.y = vh / 2 - hy * zBig;
    const sx = atlasView.x, sy = atlasView.y;
    atlasHoleAnimateTo(e => { atlasZoomOnto(hx, hy, zBig, zEnd, e, vw, vh, sx, sy); atlasFadeTo(1 - e); }, window.ATLAS_TUNE.animMs, () => { atlasFadeTo(0); atlasSyncZoomLabel(); paintAtlas(); }, 'out');
  }, 'in');
}
function atlasFallInto(m, node) {
  const vp = document.getElementById('atlasViewport');
  if (!vp || vp.clientWidth < 40) { atlasDescend(m, node); return; }
  const vw = vp.clientWidth, vh = vp.clientHeight;
  const per0 = node.s * atlasView.Z;                  // px per square of the mouth's map now
  const z0 = atlasView.Z, x0 = atlasView.x, y0 = atlasView.y;
  // The middle pixel of the hole's sprite, and the zoom goes on until that
  // one pixel fills the screen: the fall ends on the black of the hole
  // itself, still gathering speed.
  const hx = node.ox + (m.x + 0.5) * node.s, hy = node.oy + (m.y + 0.5) * node.s;
  const z1 = Math.max(vw, vh) * 1.15 * (node.ts || 32) / node.s;
  atlasHoleAnimateTo(e => { atlasZoomOnto(hx, hy, z0, z1, e, vw, vh, x0, y0); atlasFadeTo(e); }, window.ATLAS_TUNE.animMs, () => {
    atlasView.Z = z0; atlasView.x = x0; atlasView.y = y0;   // the view you left, for coming back
    atlasDescend(m, node, per0 / 2);
  }, 'in');
}
/* Into a town from a tap: the view closes on the town's middle until it is
   wide enough on screen for its roofs to be off (atlasRoofT: none left from
   540 px across), or as close as the art goes, whichever is nearer. No
   fade, since nothing is left behind; the zoom row and the slider follow. */
// The zone in the Zones panel, centred on the square and the square selected.
// The schedules and the atlas card call this name; it is showSquareOnMap.
function atlasOpenSquare(resid, tx, ty) { showSquareOnMap(resid, tx, ty); }
/* From a zone's page to the World tab, on that zone: a place on the surface
   is centred at the zoom its roofs come off at; a place below ground is
   entered through the mouth that leads to it; the world itself is fitted. */
function showZoneOnWorld() {
  const resid = currentResid;
  if (!resid) return;
  if (!showCategory('WORLD')) return;
  const go = tries => {
    const vp = document.getElementById('atlasViewport');
    if (!vp || vp.clientWidth < 40) { if (tries > 0) setTimeout(() => go(tries - 1), 60); return; }
    DERIVED.ATLAS_BELOW = [];
    const sc = atlasScene();
    if (!sc) return;
    const vw = vp.clientWidth, vh = vp.clientHeight;
    const node = sc.nodes.find(n => n.resid === resid);
    if (node && !node.depth) { atlasFit(); }
    else if (node) {
      const z = Math.min(atlasMaxZ(), Math.max(600, Math.min(vw, vh) * 0.95) / (node.w * node.s));
      atlasView.Z = z;
      atlasView.x = vw / 2 - (node.ox + node.w * node.s / 2) * z;
      atlasView.y = vh / 2 - (node.oy + node.h * node.s / 2) * z;
    } else {
      for (const n of sc.nodes) {
        const m = atlasMouths(n).find(x => x.dest && x.dest.resid === resid);
        if (m) { atlasDescend(m, n); return; }
      }
      atlasFit();
    }
    atlasSyncZoomLabel(); renderAtlasBar(); paintAtlas();
  };
  go(20);
}
function atlasZoomIntoTown(node) {
  const vp = document.getElementById('atlasViewport');
  if (!vp || vp.clientWidth < 40) return;
  const vw = vp.clientWidth, vh = vp.clientHeight;
  const z0 = atlasView.Z, x0 = atlasView.x, y0 = atlasView.y;
  const hx = node.ox + node.w * node.s / 2, hy = node.oy + node.h * node.s / 2;
  const targetSize = Math.max(600, Math.min(vw, vh) * 0.95);
  const z1 = Math.min(atlasMaxZ(), targetSize / (node.w * node.s));
  if (z1 <= z0 * 1.02) return;
  atlasEnterHintHide(true);
  // The town's render is made during the fly-in, not after it (the
  // maintainer, 17 October 2026: Cademia blurred for over a second after a
  // tap on Android). atlasRenderTick waits while the view moves, for a
  // finger's sake; a fly-in is no finger, so the town it flies to is let
  // through (window._atlasFlyTo). With Cademia's render dropped, in the
  // probe at a quarter speed it had landed and then taken 420 ms more.
  window._atlasFlyTo = node.resid;
  if (!zoneMapCache.has(node.resid)) atlasRenderStep(node.resid);
  atlasAnimateTo(e => atlasZoomOnto(hx, hy, z0, z1, e, vw, vh, x0, y0), Math.round(window.ATLAS_TUNE.animMs * 0.7),
    () => { window._atlasFlyTo = null; atlasSyncZoomLabel(); paintAtlas(); });
}
function atlasRiseOut() {
  const b = atlasBelowTop();
  const vp = document.getElementById('atlasViewport');
  if (!b || !vp || vp.clientWidth < 40) { atlasAscend(); return; }
  const vw = vp.clientWidth, vh = vp.clientHeight;
  const ax = (b.arrive ? b.arrive.x : 0) + 0.5, ay = (b.arrive ? b.arrive.y : 0) + 0.5;   // the below root is at s=1
  const z0 = atlasView.Z, x0 = atlasView.x, y0 = atlasView.y;
  const zDot = Math.min(z0 / 60, 4 / Math.max(atlasScene().root.w, atlasScene().root.h));
  atlasHoleAnimateTo(e => { atlasZoomOnto(ax, ay, z0, zDot, e, vw, vh, x0, y0); atlasFadeTo(e); }, window.ATLAS_TUNE.animMs, () => {
    // shrunk to nothing; now the map above, from the blank middle of the hole
    const prev = DERIVED.ATLAS_BELOW.pop();
    renderAtlasBar();
    const sc = atlasScene();
    const node = (sc && sc.nodes.find(n => n.resid === prev.fromResid)) || (sc && sc.root);
    if (!sc || !node || !prev.view) { atlasFadeTo(0); if (prev.view) { atlasView.x = prev.view.x; atlasView.y = prev.view.y; atlasView.Z = prev.view.Z; } atlasSyncZoomLabel(); paintAtlas(); return; }
    const hx = node.ox + (prev.at.x + 0.5) * node.s, hy = node.oy + (prev.at.y + 0.5) * node.s;
    const zBig = Math.max(vw, vh) * 1.15 * (node.ts || 32) / node.s;   // one pixel of the hole fills the screen
    const fit = Math.min(vw / sc.root.w, vh / sc.root.h);
    const zEnd = Math.max(fit * (atlasBelowTop() ? 0.6 : 0.9), prev.view.Z / 2);
    atlasView.Z = zBig; atlasView.x = vw / 2 - hx * zBig; atlasView.y = vh / 2 - hy * zBig;
    const sx = atlasView.x, sy = atlasView.y;
    atlasHoleAnimateTo(e => { atlasZoomOnto(hx, hy, zBig, zEnd, e, vw, vh, sx, sy); atlasFadeTo(1 - e); }, window.ATLAS_TUNE.animMs, () => { atlasFadeTo(0); atlasSyncZoomLabel(); paintAtlas(); }, 'out');
  }, 'in');
}

function atlasZoomAround(newZ, px, py) {
  atlasMarkBusy();
  if (window._atlasAnimating) return;
  // Reached only from a pinch, the wheel and the slider: the visitor has
  // found the zoom, so the hint goes.
  _atlasZoomed = true; atlasZoomHintHide();
  // The ceiling where the zoom is centred. A view already past it, as
  // inside a town with the fingers over its edge, can go out and not in;
  // it is never pulled back to the ceiling, which would jump the view.
  const maxZ = Math.max(atlasMaxZAt(px, py), atlasView.Z);
  const sc = atlasScene();
  const vp = document.getElementById('atlasViewport');
  // The floor is the whole world in the panel: there is nothing further out.
  let minZ = 0.5;
  if (sc && vp && vp.clientWidth > 40) {
    const fit = Math.min(vp.clientWidth / sc.root.w, vp.clientHeight / sc.root.h);
    // Below ground there is a little further out to go, because going further
    // out is how you leave.
    minZ = fit * (atlasBelowTop() ? 0.6 : 0.9);
  }
  // Out past the floor below ground, from a gesture that began at the
  // floor: a tenth past it, which a pinch's jitter does not reach and one
  // click of the wheel does.
  if (atlasBelowTop() && atlasGesture.active && atlasGesture.z0 !== null &&
      atlasGesture.z0 <= minZ * 1.02 && newZ <= minZ * 0.91) atlasGesture.rise = true;
  newZ = Math.max(minZ, Math.min(maxZ, newZ));
  const wx = (px - atlasView.x) / atlasView.Z, wy = (py - atlasView.y) / atlasView.Z;
  atlasView.Z = newZ;
  atlasView.x = px - wx * atlasView.Z;
  atlasView.y = py - wy * atlasView.Z;
  atlasClampView();
  atlasSyncZoomLabel();
  schedulePaintAtlas();
}

/* Back out to the ceiling, when a drag has left the place that allowed
   the zoom (the maintainer, 16 October 2026: zoom out by itself when the
   view is dragged off the zone, rather than on into filler). Past 64 px
   a square the view is a place's alone (atlasPastArt); dragged until the
   middle of the view is off that place's map, the zoom eases back to the
   ceiling there, about the middle of the view, over 0.8 s eased at both
   ends (0.35 s eased out was abrupt, the maintainer found). Only after a drag: a pinch
   or the wheel near a place's edge is the reader choosing the zoom. */
function atlasSettleZoom() {
  const vp = document.getElementById('atlasViewport');
  if (!vp || vp.clientWidth < 40 || window._atlasAnimating) return;
  const cx = vp.clientWidth / 2, cy = vp.clientHeight / 2;
  const z0 = atlasView.Z, z1 = atlasMaxZAt(cx, cy);
  if (!(z0 > z1 * 1.001)) return;
  const wx = (cx - atlasView.x) / z0, wy = (cy - atlasView.y) / z0;
  atlasAnimateTo(e => {
    const z = z0 * Math.pow(z1 / z0, e);
    atlasView.Z = z; atlasView.x = cx - wx * z; atlasView.y = cy - wy * z;
  }, 800, () => { atlasSyncZoomLabel(); paintAtlas(); });
}

/* Where the view may go: its middle stays over the island on the surface
   (atlasLandBounds, the land with a margin of sea) and over the map below
   ground, so the map can be dragged to its edge and no further (the
   maintainer, 17 October 2026). Applied after a pan or a zoom; the
   animations place the view themselves and are left alone. */
function atlasClampView() {
  const vp = document.getElementById('atlasViewport');
  const sc = atlasScene();
  if (!vp || !sc || vp.clientWidth < 40) return;
  const b = (sc.surface && atlasLandBounds()) || { x0: 0, y0: 0, x1: sc.root.w, y1: sc.root.h };
  const Z = atlasView.Z, cx = vp.clientWidth / 2, cy = vp.clientHeight / 2;
  const wx = (cx - atlasView.x) / Z, wy = (cy - atlasView.y) / Z;
  const nx = Math.max(b.x0, Math.min(b.x1, wx)), ny = Math.max(b.y0, Math.min(b.y1, wy));
  if (nx !== wx) atlasView.x = cx - nx * Z;
  if (ny !== wy) atlasView.y = cy - ny * Z;
}

/* A fling, and a double tap (the maintainer, 17 October 2026).

   A drag let go while still moving continues and slows, the way a map on
   a phone does: the speed over the last tenth of a second of the drag,
   losing 0.4% a millisecond (about a quarter of a second to halve, some
   250 px of travel from 1 px/ms), through atlasPanBy, so the island's
   bounds stop it. It counts as a finger on the glass (atlasView.touching)
   so that tiles and renders wait for it as they wait for a pan. Any new
   touch, click or wheel stops it, and when it stops the back-out after a
   drag (atlasSettleZoom) runs.

   A second tap within a third of a second, near the first, zooms in twice
   about the point, if the first picked a square; after one that took a
   ring or a town the second is let go, since the first is already going
   somewhere. */
let _atlasFling = null;
function atlasFling(vx, vy) {
  atlasFlingStop();
  const f = { vx, vy, t: performance.now() };
  _atlasFling = f;
  atlasView.touching = true;
  const step = () => {
    if (_atlasFling !== f) return;
    const now = performance.now();
    const dt = Math.min(48, Math.max(0, now - f.t)); f.t = now;
    const x0 = atlasView.x, y0 = atlasView.y;
    atlasPanBy(f.vx * dt, f.vy * dt);
    const k = Math.pow(0.996, dt); f.vx *= k; f.vy *= k;
    const stuck = Math.abs(atlasView.x - x0) + Math.abs(atlasView.y - y0) < 0.1 && dt > 0;
    if (stuck || Math.hypot(f.vx, f.vy) < 0.03) { atlasFlingStop(); atlasSettleZoom(); return; }
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
function atlasFlingStop() {
  if (!_atlasFling) return;
  _atlasFling = null;
  atlasView.touching = false;
  schedulePaintAtlas();
}
function atlasDoubleTapZoom(px, py) {
  if (window._atlasAnimating) return;
  const z0 = atlasView.Z, z1 = Math.min(z0 * 2, Math.max(atlasMaxZAt(px, py), z0));
  if (z1 <= z0 * 1.01) return;
  _atlasZoomed = true; atlasZoomHintHide();
  const wx = (px - atlasView.x) / z0, wy = (py - atlasView.y) / z0;
  atlasAnimateTo(e => {
    const z = z0 * Math.pow(z1 / z0, e);
    atlasView.Z = z; atlasView.x = px - wx * z; atlasView.y = py - wy * z;
  }, 250, () => { atlasClampView(); atlasSyncZoomLabel(); paintAtlas(); }, 'out');
}

function atlasPanBy(dx, dy) {
  atlasMarkBusy();
  if (window._atlasAnimating) return;
  atlasView.x += dx; atlasView.y += dy;
  atlasClampView();
  // The slider's range follows what is under the middle of the view.
  atlasSyncZoomLabel();
  schedulePaintAtlas();
}

/* One paint a frame, however many events request it.

   A finger moving across an iPhone reports its position sixty to a hundred
   and twenty times a second, and every report used to paint the whole scene
   before the next was read, so the drawing fell behind the finger and the
   map juddered. A move now changes the three view numbers and requests a
   paint; the first request in a frame schedules one and the rest are absorbed,
   so the scene is drawn once per frame at wherever the finger is by then.
   Every synchronous caller -- the checks, the fit, a thumbnail loading --
   still calls paintAtlas itself. */
let atlasPaintPending = false;
function schedulePaintAtlas() {
  if (atlasPaintPending) return;
  atlasPaintPending = true;
  const go = () => { atlasPaintPending = false; if (window.CUR_SUBN === 'WORLD') paintAtlas(); };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(go); else setTimeout(go, 16);
}

// The slider and its label speak in "screen pixels per world square", which
// is the only zoom number in this renderer that means anything.
/* The slider runs from the whole world in view to the closest zoom, and it
   is logarithmic: a step at the left end is the same factor as a step at
   the right. It was linear in pixels a square, which made its first
   millimetre a doubling and its last inch nothing (the maintainer, 9
   September 2026: it jumped too fast at the beginning). With the whole
   world its left end there is no Whole world button. */
function atlasFitZ() {
  const vp = document.getElementById('atlasViewport');
  const sc = atlasScene();
  if (!vp || !sc || vp.clientWidth < 40) return 1;
  return Math.min(vp.clientWidth / sc.root.w, vp.clientHeight / sc.root.h);
}
function atlasSyncZoomLabel() {
  const lab = document.getElementById('atlasZoomLabel');
  if (lab) lab.textContent = atlasView.Z.toFixed(1) + ' px/sq';
  const sl = document.getElementById('atlasZoomSlider');
  if (sl) {
    const lo = Math.max(1e-6, atlasFitZ()), hi = Math.max(lo * 1.0001, atlasSliderMaxZ());
    sl.min = 0; sl.max = 1000;
    sl.value = Math.round(1000 * Math.max(0, Math.min(1, Math.log(atlasView.Z / lo) / Math.log(hi / lo))));
  }
}
function atlasZoomFromSlider() {
  const sl = document.getElementById('atlasZoomSlider');
  const vp = document.getElementById('atlasViewport');
  if (!sl || !vp) return;
  atlasGestureTouch();
  const lo = Math.max(1e-6, atlasFitZ()), hi = Math.max(lo * 1.0001, atlasSliderMaxZ());
  atlasZoomAround(lo * Math.pow(hi / lo, (+sl.value) / 1000), vp.clientWidth / 2, vp.clientHeight / 2);
}

/* A click identifies what is under it, and offers the map panel for the rest.

   This renderer navigates and names; walls, roofs, marks, walk-the-day,
   lighting, the export and the prop editor are the panel's job and stay in
   Entities > Regions untouched. The card here shows what is on the square and
   offers to open that map there. */
window.ATLAS_SEL = null;
// The pick under a finger held down and moving (the maintainer, 17
// October 2026: on a phone, press and hold moves the selection with it).
// Only when the square changes, since picking the picked square clears it.
function atlasPickUnder(px, py) {
  const hit = atlasAt(px, py), was = window.ATLAS_SEL;
  if (hit && was && was.resid === hit.node.resid && was.tx === hit.tx && was.ty === hit.ty) return;
  atlasInspect(px, py);
}
function atlasInspect(px, py) {
  const host = document.getElementById('atlasInspect');
  const hit = atlasAt(px, py);
  if (!host) return;
  if (!hit) { window.ATLAS_SEL = null; atlasInspectShow('<span class="inspDim">Nothing here.</span>');
              paintAtlas(); return; }
  const { node, tx, ty } = hit;
  // The same square again clears the pick, as a second tap does on Zones.
  const was = window.ATLAS_SEL;
  if (was && was.resid === node.resid && was.tx === tx && was.ty === ty) {
    window.ATLAS_SEL = null;
    atlasInspectShow('<span class="inspDim">Nothing selected. Tap a square to see what is on it.</span>');
    paintAtlas(); return;
  }
  window.ATLAS_SEL = { resid: node.resid, tx, ty };
  paintAtlas();
  const e = mapRenderFor(node.resid, true);
  const parts = ['<div class="inspHead">' + svLink(node.name + ', square ' + tx + ', ' + ty, 'atlasOpenSquare(' + node.resid + ',' + tx + ',' + ty + ')') +
                 ' <span class="inspDim">(' + gameSquare(tx, ty) + ')</span></div>'];
  if (e && e.result) {
    const tileId = e.result.m ? mapTileAt(e.result.m, tx, ty) : 0;
    const terrain = tileId ? (terrainNameFor(tileId) || compositeTileName(tileId)) : null;
    if (tileId) parts.push('<div class="inspCard"><b>' + svEsc(terrain || 'terrain') + '</b> ' +
      '<span class="inspDim">tile 0x' + tileId.toString(16).toUpperCase() + '</span>' +
      (refExists(0x8E00 + (tileId >> 4)) ? '<div class="inspActs">' + svLink('Open ' + (terrain || 'the tile') + ' in Tilesets', 'jumpToResource(' + (0x8E00 + (tileId >> 4)) + ')') + '</div>' : '') + '</div>');
    // The inspector can hold links, so this requests them; eggDetail escapes
    // its text. The hover card cannot (pointer-events:none) and uses
    // the plain form.
    const egg = atlasEggAt(node, tx, ty, true);
    if (egg) parts.push('<div class="inspCard"><b>egg</b> <span class="inspDim">' + egg + '</span></div>');
    /* The ways through this square, each with the step that goes through it. The
       rings were the only ways the tab offered: a secret passage's egg, a
       crack of a ravine or a prop that travels showed what it was here and
       led nowhere, where the Zones view's card has had a Go to (the
       maintainer, 6 October 2026: "need to be able to go through hidden
       ways eg. Harpy Abyss rope cracks"). atlasGoWay makes the same step
       a ring does, or moves the view for a way within the one map. */
    window.ATLAS_SEL_NODE = node;
    {
      const offeredSquares = new Set();
      const go = (x, y, name) => { const k = x + ',' + y; if (offeredSquares.has(k)) return ''; offeredSquares.add(k); return '<div class="inspActs"><button class="sv-chip" onclick="atlasGoWay(' + node.resid + ',' + x + ',' + y + ')">Go to ' + svEsc(name) + '</button></div>'; };
      for (const w of mapEggWays(node.resid)) {
        const q = w.rect;
        if (tx < q.left || tx > q.right || ty < q.top || ty > q.bottom) continue;
        const name = w.dest.resid === node.resid ? 'square ' + w.dest.x + ', ' + w.dest.y : (atlasMapName(w.dest.resid) || w.name);
        parts.push('<div class="inspCard"><b>' + svEsc(w.hidden ? 'A hidden way (' + w.kind + ')' : w.kind === 'way' ? 'A way' : w.kind) + '</b> <span class="inspDim">to ' + svEsc(name) + '</span>' + go(w.x, w.y, name) + '</div>');
      }
      const rv = ravineWayAt(node.resid, tx, ty);
      if (rv) { const name = atlasMapName(rv.dest.resid) || rv.name;
        parts.push('<div class="inspCard"><b>A ravine</b> <span class="inspDim">the way down to ' + svEsc(name) + ' is the ' + svEsc(rv.kind) + ' at (' + rv.x + ',' + rv.y + ') with a rope tied to it</span>' + go(rv.x, rv.y, name) + '</div>'); }
      for (const d of mapDescents(node.resid)) if (!d.egg && d.x === tx && d.y === ty) { const name = atlasMapName(d.dest.resid) || d.name;
        const act = go(d.x, d.y, name);
        if (act) parts.push('<div class="inspCard"><b>A way</b> <span class="inspDim">the ' + svEsc(d.kind) + ' to ' + svEsc(name) + '</span>' + act + '</div>'); }
    }
    const hits = (e.result.props || []).filter(p => p.cells.some(c => c[0] === tx && c[1] === ty));
    var boxes = [];
    for (const p of hits.slice(0, 6)) {
      const pt = p.rec.proptype;
      const name = recDisplayName(p.rec);
      let message = '';
      try { message = propTextByData1(pt, p.rec.d1) || ''; } catch (err) { message = ''; }
      const item = (function () { try { return isInventoryItem(pt); } catch (err) { return false; } })();
      // A container opens as the game shows it: a window with what is
      // inside, the view the Zones panel has had (the maintainer, 22
      // September 2026). Hung in place once the card is in the document.
      const contents = containerContents(p.rec, e.result.allProps || []);
      const slot = contents.length ? 'atlas-box-' + p.rec.index : null;
      if (slot) boxes.push([slot, p.rec, contents]);
      parts.push('<div class="inspCard"><b>' + svEsc(name) + '</b>' +
        (message ? ' <span class="inspDim">' + svEsc(message) + '</span>' : '') +
        (slot ? '<div id="' + slot + '"></div>' : '') +
        '<div class="inspActs">' + svLink('Open ' + name + (message ? ' “' + message + '”' : '') + ' in ' + (item ? 'Items' : 'Tilesets'),
          "openVia('" + (item ? 'ITEMS' : 'PROPS') + "', () => " + (item ? 'showItemDetail(' : 'showPropTypeDetail(') + pt + '))') + '</div></div>');
    }
    // Whoever is standing here, with their face and the way to their page.
    for (const c of atlasFolk(node).filter(c => Math.round(c.x) === tx && Math.round(c.y) === ty)) {
      const face = characterFace(c.index);
      parts.push('<div class="inspCard person">' +
        (face && face.url ? '<img class="inspFace" src="' + face.url + '" alt="" width="64" height="64">' : '') +
        '<div><b>' + svEsc(c.name || ('Character ' + c.index)) + '</b> <span class="inspDim">' +
        svEsc(c.walking ? 'walking' : c.asleep ? 'asleep in bed' : c.sitting ? 'sitting' : String(c.mode || 'here')) + '</span>' +
        '<div class="inspActs">' + svLink('Open ' + (c.name || ('Character ' + c.index)) + ' in Characters', 'openCharacter(' + c.index + ')') + '</div></div></div>');
    }
  }
  const state = atlasStateCard(node.resid);
  if (state) parts.push(state);
  // Everything this renderer does not do lives one click away, where it
  // already worked and still does.
  parts.push('<div class="inspActs">' + svLink('Open ' + node.name + ' in Zones', 'jumpToResource(' + node.resid + ')') + '</div>');
  atlasInspectShow(parts.join(''), true);
  for (const [slot, rec, contents] of (typeof boxes !== 'undefined' ? boxes : [])) {
    const el = document.getElementById(slot);
    if (el) el.appendChild(buildContainerView(rec, contents));
  }
}

/* The way at a square, taken: a ring's step for a way to another map, the
   view moved to where it lands for a way within the one map. */
function atlasGoWay(resid, x, y) {
  const node = window.ATLAS_SEL_NODE && window.ATLAS_SEL_NODE.resid === resid ? window.ATLAS_SEL_NODE : null;
  if (!node) return;
  let m = atlasMouths(node).find(d => d.x === x && d.y === y);
  if (!m) {
    const w = mapEggWays(resid).find(d => d.x === x && d.y === y) || mapDescents(resid).find(d => d.x === x && d.y === y);
    if (w) m = { x: w.x, y: w.y, dest: w.dest, kind: w.kind, name: atlasMapName(w.dest.resid) || w.name, within: w.dest.resid === resid };
  }
  if (!m) return;
  if (m.dest.resid === resid) {
    const vp = document.getElementById('atlasViewport');
    if (!vp) return;
    atlasView.x = vp.clientWidth / 2 - (node.ox + (m.dest.x + 0.5) * node.s) * atlasView.Z;
    atlasView.y = vp.clientHeight / 2 - (node.oy + (m.dest.y + 0.5) * node.s) * atlasView.Z;
    window.ATLAS_SEL = { resid, tx: m.dest.x, ty: m.dest.y };
    atlasInspectShow('<span class="inspDim">' + svEsc(node.name + ' at square ' + m.dest.x + ', ' + m.dest.y) + ' where the way lands.</span>', true);
    paintAtlas();
    return;
  }
  atlasFallInto(m, node);
}

/* What a sign reads: the text a prop's Data1 picks. The sign classes' Examine
   hands a helper `word 0x0218[0] + Data1`, a far word into the string store
   0x0218 offset by the byte, so the sign at (105,103) on the world map
   with Data1 16 shows the sixteenth string there. Read off the class
   listing by that shape rather than typed per class, so any class that
   picks a text the same way -- the plaque, a poster -- has its line read,
   and a modded archive its text. The store is an array of drefs into itself
   (0x82, then the offset), which dvmDataValue leaves raw, hence the small
   reader beside it. */
const _propTextShape = new Map();
function propTextByData1(pt, d1) {
  if (!_propTextShape.has(pt)) {
    let shape = null;
    try {
      const e = buildScriptTextIndex().find(x => x.resid === 0x1000 + pt);
      const m = e && /word 0x([0-9A-F]{4})\[(\d+)\]\s+arg Arg00\s+get_field data1 \(0x6\)\s+add/.exec(e.text.replace(/^\s*[0-9A-F]{4}\s+/gm, ''));
      if (m) shape = { resid: parseInt(m[1], 16), base: parseInt(m[2], 10) };
    } catch (err) { shape = null; }
    _propTextShape.set(pt, shape);
  }
  const sh = _propTextShape.get(pt);
  if (!sh || !d1) return '';
  return dvmFarString(sh.resid, sh.base + d1) || '';
}
function dvmFarString(resid, k) {
  let d = null;
  try { const raw = getResourceBytes(ARCHIVE, resid); if (raw) d = smartDecrypt(raw, resid).data; } catch (err) { d = null; }
  if (!d || d[0] !== 0x90 || k < 0 || k >= d[1]) return '';
  const p = 2 + 4 * k;
  if (p + 4 > d.length || d[p] !== 0x82) return '';
  const off = u16be(d, p + 2);
  if (off >= d.length) return '';
  let e = off; while (e < d.length && d[e] !== 0 && d[e] < 0x80) e++;
  return decodeMacRoman(d.subarray(off, e)).trim();
}

// Pointer handling, kept apart from the panel's so neither depends on
// the other. Wired once, on the same viewport.
function setupAtlasInteraction() {
  const vp = document.getElementById('atlasViewport');
  if (!vp || vp.dataset.atlasWired) return;
  vp.dataset.atlasWired = '1';
  const pts = new Map();
  // `moved` and `multi` are per gesture, first finger down to last
  // finger up, not to a pointer. Until 11 September 2026 every pointerdown
  // reset `moved`, the second finger's included, and a pinch added nothing
  // to it, so lifting out of a pinch read as a tap: the square under the
  // last finger was picked and its card raised. A gesture that ever had two
  // fingers on the glass is a pinch, however little either of them moved.
  let pinchDist = 0, pinchZ = 0, moved = 0, multi = false;
  // On a touch screen a tap raises the card and a press-and-hold leaves it
  // under the moving finger: there is no pointer resting over anything, so
  // both gestures do what a resting mouse does. Sliding is a pan.
  // The hold neither pans nor opens the inspector; the tap does both.
  let holdTimer = null, peeking = false;
  // The drag's last positions, for a fling's speed; the last tap, for a
  // double tap (atlasFling, atlasDoubleTapZoom).
  let trail = [], lastTap = null;
  const endHold = () => { if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; } };
  const setTouching = on => {
    if (atlasView.touching === on) return;
    atlasView.touching = on;
    if (!on) schedulePaintAtlas();           // sharp again, the moment the finger lifts
  };
  const local = e => { const r = vp.getBoundingClientRect();
                       return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  vp.addEventListener('pointerdown', e => {
    if (!window.ATLAS || window.CUR_SUBN !== 'WORLD') return;
    atlasFlingStop();
    if (!pts.size) { atlasGestureBegin(); moved = 0; multi = false; trail = []; }
    pts.set(e.pointerId, local(e));
    if (pts.size > 1) multi = true;
    endHold(); peeking = false;
    if (e.pointerType !== 'mouse') {
      hideAtlasHover();          // a new gesture puts the last card away
      setTouching(true);
      if (pts.size === 1) {
        const cx = e.clientX, cy = e.clientY;
        holdTimer = setTimeout(() => {
          holdTimer = null;
          if (pts.size !== 1 || moved >= 6) return;
          peeking = true;
          atlasHover(cx, cy, true);
          const r0 = vp.getBoundingClientRect();
          atlasPickUnder(cx - r0.left, cy - r0.top);
        }, 350);
      }
    }
    if (pts.size === 2) {
      endHold();
      const p = Array.from(pts.values());
      pinchDist = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
      pinchZ = atlasView.Z;
    }
  });
  vp.addEventListener('pointermove', e => {
    if (!window.ATLAS || window.CUR_SUBN !== 'WORLD') return;
    if (e.pointerType === 'mouse' && !pts.size) { atlasHover(e.clientX, e.clientY); return; }
    const prev = pts.get(e.pointerId);
    if (!prev) return;
    const now = local(e);
    pts.set(e.pointerId, now);
    if (peeking) { atlasHover(e.clientX, e.clientY, true); atlasPickUnder(now.x, now.y); return; }
    if (pts.size === 2) {
      const p = Array.from(pts.values());
      const d = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
      if (pinchDist > 0)
        atlasZoomAround(pinchZ * (d / pinchDist), (p[0].x + p[1].x) / 2, (p[0].y + p[1].y) / 2);
    } else {
      moved += Math.abs(now.x - prev.x) + Math.abs(now.y - prev.y);
      trail.push({ t: performance.now(), x: now.x, y: now.y });
      if (trail.length > 8) trail.shift();
      if (moved >= 6) endHold();
      atlasPanBy(now.x - prev.x, now.y - prev.y);
    }
  });
  const up = e => {
    if (!window.ATLAS || window.CUR_SUBN !== 'WORLD') return;
    const had = pts.has(e.pointerId);
    pts.delete(e.pointerId);
    if (pts.size < 2) pinchDist = 0;
    endHold();
    if (!pts.size) setTouching(false);
    // The card stays where the lift left it -- it is clear of the finger now
    // -- and the next gesture puts it away.
    if (peeking) { peeking = false; return; }
    if (had && moved < 6 && !multi) {
      const p = local(e);
      const tapT = performance.now();
      if (lastTap && tapT - lastTap.t < 320 && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 30) {
        const kind = lastTap.kind; lastTap = null;
        atlasGesture.active = false;
        if (kind === 'pick') atlasDoubleTapZoom(p.x, p.y);
        return;
      }
      // A mouth first: it is a small target drawn over the ground, and a tap
      // on it means the way down rather than the square it sits on.
      // The nearest ring, not the first in the list: rings stand side by
      // side now, and the first one whose circle a tap falls inside is not
      // necessarily the one aimed at.
      let hit = null, hitD = Infinity;
      for (const q of (window.ATLAS_MOUTHS || [])) {
        const d = Math.hypot(p.x - q.x, p.y - q.y);
        if (d <= q.rad && d < hitD) { hit = q; hitD = d; }
      }
      if (hit) { lastTap = { t: tapT, x: p.x, y: p.y, kind: 'enter' }; atlasGesture.active = false; atlasTakeMouth(hit.m, hit.node); return; }
      // A town still wearing its roofs: a tap anywhere in its circle goes
      // in until they come off, the way a ring goes into a cave, without
      // the fall to black.
      const town = atlasTownAt(p.x, p.y);
      if (town) { lastTap = { t: tapT, x: p.x, y: p.y, kind: 'enter' }; atlasGesture.active = false; atlasZoomIntoTown(town); return; }
      lastTap = { t: tapT, x: p.x, y: p.y, kind: 'pick' };
      atlasInspect(p.x, p.y);
      // A tap opens the square's popup and no hover card. The popup has
      // everything the card had, and the two over the map covered each
      // other on a phone (the maintainer, 30 November 2026). The map panel's
      // clearPointer does the same; press and hold still moves a card.
      hideAtlasHover();
    }
    if (!pts.size) atlasGestureEnd();
    // A drag let go while moving flings; one let go still, and the fling
    // when it stops, backs out of a place it left (atlasSettleZoom).
    if (!pts.size && had && moved >= 6 && !multi) {
      const tEnd = performance.now(), recent = trail.filter(q => tEnd - q.t <= 100);
      const a = recent[0], b = recent[recent.length - 1];
      const dt = a && b ? b.t - a.t : 0;
      const vx = dt > 0 ? (b.x - a.x) / dt : 0, vy = dt > 0 ? (b.y - a.y) / dt : 0;
      if (dt >= 16 && tEnd - b.t < 50 && Math.hypot(vx, vy) > 0.35) atlasFling(vx, vy);
      else atlasSettleZoom();
    }
  };
  vp.addEventListener('pointerup', up);
  vp.addEventListener('pointercancel', e => { pts.delete(e.pointerId); endHold(); peeking = false; hideAtlasHover(); if (!pts.size) { setTouching(false); atlasGestureEnd(); } });
  // A touch pointer leaves the element the moment it lifts; only a mouse
  // leaving means the reader has stopped looking.
  vp.addEventListener('pointerleave', e => {
    if (window.ATLAS && (!e || e.pointerType === 'mouse')) hideAtlasHover();
  });
  vp.addEventListener('wheel', e => {
    if (!window.ATLAS || window.CUR_SUBN !== 'WORLD') return;
    e.preventDefault();
    atlasFlingStop();
    const p = local(e);
    atlasGestureTouch();
    atlasZoomAround(atlasView.Z * (e.deltaY > 0 ? 0.9 : 1.1), p.x, p.y);
  }, { passive: false });
}

/* Who that is, under the pointer -- the same card the panel shows, fed from
   whichever node the pointer is over rather than from the open map. */
/* What is on a square, for the card: who is standing there, what is placed
   there, and what the ground is. Shared by the atlas and the map panel, so
   the two cards say the same thing about the same square.

   `isTouch` is the difference between a mouse passing over and a finger that
   tapped or held. A passing pointer stays quiet over bare ground -- a card
   over every blade of grass is noise -- and shows a card only where there
   is somebody or something; a tap or hold sets `isTouch`, and the card then
   shows the ground too. */
function squareCard(level, e, tx, ty, placeName, isTouch) {
  let people = [];
  try {
    const hour = atlasHour();
    people = charactersOnLevel(level, hour).filter(c => Math.round(c.x) === tx && Math.round(c.y) === ty);
  } catch (err) { people = []; }
  const props = (e && e.result && e.result.props ? e.result.props : [])
    .filter(p => p.cells.some(c => c[0] === tx && c[1] === ty))
    .map(p => recDisplayName(p.rec));
  const tileId = e && e.result && e.result.m ? mapTileAt(e.result.m, tx, ty) : 0;
  const ground = tileId ? (terrainNameFor(tileId) || compositeTileName(tileId) || '') : '';
  if (!people.length && !props.length && !isTouch) return null;
  const c = people[0] || null;
  const what = c ? (c.walking ? 'walking'
    : c.asleep ? 'asleep in bed'
    : c.sitting ? ('sitting facing ' + ['north', 'east', 'south', 'west'][(c.aspect >> 2) & 3])
    : String(c.mode || 'here')) : '';
  const seen = new Set(); const shown = props.filter(n => !seen.has(n) && seen.add(n)).slice(0, 3);
  const lines = [];
  if (c) lines.push('<span class="hvName">' + svEsc(c.name || ('Character ' + c.index)) + '</span>' +
    '<span class="hvWhat">' + svEsc(what) + (people.length > 1 ? ', and ' + (people.length - 1) + ' more here' : '') + '</span>');
  if (shown.length) lines.push('<span class="' + (c ? 'hvWhat' : 'hvName') + '">' + svEsc(shown.join(', ')) +
    (props.length > shown.length ? ', and ' + (props.length - shown.length) + ' more' : '') + '</span>');
  if (isTouch && ground) lines.push('<span class="hvWhat">' + svEsc(ground) + '</span>');
  if (placeName) lines.push('<span class="hvWhere">' + svEsc(placeName) + ' &nbsp;·&nbsp; ' + tx + ', ' + ty + ' (' + gameSquare(tx, ty) + ')</span>');
  return { html: '<div>' + lines.join('') + '</div>', person: c };
}

/* A character's face, for the card and the inspector: the portrait where
   there is one -- 0x8800 + index - 1, the same join the dossier makes -- and
   the sprite for anyone without one. A selected character was once shown by the
   sprite alone, which identifies a class ("a man") where the face identifies
   the person. Decoded once per character and kept as a canvas and as a data
   URL, since the inspector's cards are strings. Dropped with the derived
   tables. */
const _faceCache = new Map();
function characterFace(i) {
  if (_faceCache.has(i)) return _faceCache.get(i);
  let out = null;
  try {
    const raw = getResourceBytes(ARCHIVE, 0x8800 + (i - 1));
    if (raw) {
      const dec = decodeResource(ARCHIVE, raw, 135);
      if (dec && dec.W) {
        const c = document.createElement('canvas');
        drawToCanvas(c, dec.W, dec.H, dec.image, 0);
        out = { canvas: c, url: '' };
        try { out.url = c.toDataURL('image/png'); } catch (e) { out.url = ''; }
      }
    }
  } catch (e) { out = null; }
  _faceCache.set(i, out);
  return out;
}
// The card's picture: the face, else the sprite.
function appendFaceOrSprite(el, c) {
  const face = c && c.index !== undefined ? characterFace(c.index) : null;
  const cv = document.createElement('canvas');
  if (face) {
    cv.width = face.canvas.width; cv.height = face.canvas.height;
    cv.getContext('2d').drawImage(face.canvas, 0, 0);
    cv.className = 'hvFace';
  } else {
    try { drawTileToCanvas(cv, getPropTileList()[c.proptype] + c.aspect, 32, c.rotated); } catch (e) { quiet(e); }
  }
  el.appendChild(cv);
}

let atlasHoverKey = '';
function atlasHover(clientX, clientY, isTouch) {
  const el = document.getElementById('atlasHover');
  const vp = document.getElementById('atlasViewport');
  if (!el || !vp) return;
  const r = vp.getBoundingClientRect();
  const px = clientX - r.left, py = clientY - r.top;
  const hit = atlasAt(px, py);
  if (!hit) { hideAtlasHover(); atlasHoverKey = ''; return; }
  const key = hit.node.resid + ':' + hit.tx + ',' + hit.ty + (isTouch ? '!' : '');
  if (key === atlasHoverKey && el.style.display !== 'none') { placeHoverCard(el, vp, px, py, isTouch); return; }
  atlasHoverKey = key;
  // A town still under its roofs is one thing under the pointer, not a
  // square of it: the card names it and states that a tap goes in.
  if (hit.node.depth && hit.r.w < 540 && !atlasBelowTop()) {
    el.innerHTML = '<div><span class="hvName">' + svEsc(hit.node.name) + '</span><span class="hvWhat">tap to go in</span></div>';
    el.style.display = 'flex';
    placeHoverCard(el, vp, px, py, isTouch);
    return;
  }
  const e = mapRenderFor(hit.node.resid, true);
  const card = squareCard(hit.node.resid & 0xFF, e, hit.tx, hit.ty, hit.node.name, isTouch);
  // A tapped card can be tapped back, so it uses the LINKED form; one that
  // is merely following the pointer cannot be clicked and uses the plain
  // one. hvPinned is what turns pointer-events on.
  const egg = atlasEggAt(hit.node, hit.tx, hit.ty, !!isTouch);
  if (!card && !egg) { el.style.display = 'none'; return; }
  el.innerHTML = (card ? card.html : '<div></div>').replace(/<\/div>$/, (egg ? '<span class="hvWhat">' + egg + '</span>' : '') + '</div>');
  if (card && card.person) appendFaceOrSprite(el, card.person);
  el.classList.toggle('hvPinned', !!isTouch);
  el.style.display = 'flex';
  placeHoverCard(el, vp, px, py, isTouch);
}

function downloadMapPNG() {
  const canvas = document.getElementById('mapTerrainCanvas');
  const cm = window.CUR_MAP;
  if (!canvas || !cm) return;
  const name = currentResid ? ('cythera_map_0x' + currentResid.toString(16).toUpperCase() + '.png') : 'cythera_map.png';
  // The screen canvas is budgeted (TS=8 for the world map), and the file
  // was once that same reduced bitmap. The file is rendered again at the
  // native 32px tile where the whole map fits in one canvas Chrome and
  // Safari will still encode (about 16.7 MP), and at 16px above that -- the
  // 256x256 world map, which at 32px would be 67 MP -- so that it is at
  // worst twice as sharp as the screen and never fails silently. On iOS
  // the screen size stays: it tears the tab down for canvases this large. Every
  // layer painter is given a context and a tile size, which is what the detail
  // lens needed too, so the flattening is the same code at another size.
  let out, ctx, TS = cm.TS;
  // Native first, even for the 256x256 world map (8192 square, 67 MP, which
  // desktop Chrome and Firefox encode); if the browser rejects the canvas
  // -- getContext comes back null, or the render throws -- try half that.
  // On iOS the screen size stays: it tears the tab down for canvases this size.
  let targetTileSize = IS_IOS_WEBKIT ? cm.TS : 32;
  // On iOS the full-size file is written a strip at a time instead (above):
  // no whole-map canvas, so no tab torn down, and the native 32 px a square.
  if (IS_IOS_WEBKIT && cm.TS < 32 && typeof CompressionStream !== 'undefined') {
    downloadMapPNGStreamed(cm, 32, name).catch(e => { setStatus('The page could not write the full-size map (' + e.message + ') and is saving the screen size instead.', true); downloadMapPNG._fallback = true; downloadMapPNG(); });
    if (!downloadMapPNG._fallback) return;
    downloadMapPNG._fallback = false;
  }
  if (targetTileSize > cm.TS) {
    let full = null;
    for (const tryTS of [targetTileSize, 16]) {
      if (tryTS <= cm.TS) break;
      try {
        full = renderMapVisual(cm.resid, cm.mapData, { forceTS: tryTS });
        if (full && full.canvas && full.canvas.getContext('2d')) { targetTileSize = tryTS; break; }
      } catch (e) { quiet(e); }
      full = null;
    }
    if (full && full.canvas) {
      out = full.canvas; ctx = out.getContext('2d'); TS = targetTileSize;
      if (window.SHOW_ROOFS) drawRoofLayer(ctx, TS);
      drawCharacterLayer(ctx, TS);
      drawMapMarks(ctx, TS);
      if (window.SHOW_LIGHTING) drawLighting(ctx, TS);
    }
  }
  if (!out) {
    // Flatten exactly what's currently on screen -- terrain, the
    // door/character overlay, and the darkness/lighting layer if it's on --
    // rather than just the bare terrain canvas underneath everything else.
    out = document.createElement('canvas');
    out.width = canvas.width; out.height = canvas.height;
    ctx = out.getContext('2d');
    ctx.drawImage(canvas, 0, 0);
    const charLayer = document.getElementById('charLayer');
    if (charLayer && window.SHOW_CHARACTERS) ctx.drawImage(charLayer, 0, 0);
    const lightLayer = document.getElementById('lightLayer');
    if (lightLayer && window.SHOW_LIGHTING) ctx.drawImage(lightLayer, 0, 0);
  }
  // No palette indices to pass on: this is several layers composited with
  // alpha, and the lighting layer in particular produces colours that are not
  // in the CLUT at all. So it goes the RGBA way and has its metadata
  // stripped rather than a PLTE.
  triggerPNGDownload(out, name);
}
