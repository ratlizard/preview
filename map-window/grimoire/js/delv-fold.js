/* Delver VM scripts, folded into something closer to source.
 * ===========================================================================
 *
 * js/delv-script.js renders the listing the rest of this project is built on:
 * one op a line, the offset in the gutter, indented by the expression tree. It
 * stays exactly as it is and nothing here changes it, because three things
 * depend on its text character for character -- `decoder snapshot` in the
 * suite hashes it, the search index is built from it so a line of dialogue can
 * be found, and the matchers in js/page-rules.js read rules out of it with
 * regular expressions over op text. A folded view is therefore a SECOND
 * renderer over the SAME decoder, not a change to the first.
 *
 * LOAD ORDER: after js/delv-script.js, whose dvmDisassemble, dvmExtents and
 * DVM_SYM this uses.
 *
 * WHAT FOLDING IS. The listing is already a tree -- dvmDisassemble gives each
 * op the number of expression frames it opens, and the 0x40 that closes one.
 * But inside a frame the stream is POSTFIX: `add` does not include its operands,
 * it consumes the two values before it. So
 *
 *     call_resource CastSpell           CastSpell(Arg00.container, 6, 24)
 *         arg Arg00
 *         get_field container     -->
 *         byte 0x06
 *         byte 0x18
 *     end
 *
 * Note what that means and what it does not mean: `get_field` CONSUMES the Arg00
 * before it, so the call has three arguments and not four. Read the other way
 * it would be four, and the fold would be asserting something about CastSpell
 * that the bytes do not say.
 *
 * needs both halves: the frame structure for the call, and a small stack
 * machine inside it for `get_field`, which turns the value before it into a
 * field access.
 *
 * WHICH OPS CONSUME VALUES IS THE ONE THING NOT WRITTEN DOWN ANYWHERE.
 * delvmod's ddasm emits postfix, so it never needs arity; its rdasm is a flat
 * one-mnemonic-one-byte assembler and has none either. The wiki's RDASM
 * Opcodes page gives the semantics in words -- "Push an immediate signed byte
 * onto the evaluation stack", "The usual arithmetic operation", "length of
 * object on top of stack" -- which settles what each op MEANS without ever
 * stating a number. So DVM_POPS below is read off those descriptions, and it
 * is checked rather than trusted: utilities/fold_check.mjs folds every
 * function in the archive and fails unless
 *
 *   1. every expression frame reduces to exactly one value -- a wrong arity
 *      anywhere leaves a frame with two values or short of one, and
 *   2. re-expanding the folded tree gives back the identical op sequence.
 *
 * Together those say the fold is a faithful reorganisation of the decode and
 * not a second reading of it. (1) is the one that catches a wrong number.
 */

/* How many values an op consumes from the frame it sits in, for the ops that
   open no frame themselves. Everything absent from this map is a value: a
   literal, a local, an argument, a global, a loaded word. Read off the wiki's
   RDASM Opcodes table. */
const DVM_POPS = {
  0x46: 2,                                  // index: an array and a subscript
  0x4A: 2, 0x4B: 2, 0x4C: 2, 0x4D: 2, 0x4E: 2,          // add sub mul div mod
  0x4F: 2, 0x50: 2, 0x51: 2, 0x52: 2, 0x53: 2, 0x54: 2, // lt le gt ge ne eq
  0x55: 1,                                              // neg
  0x56: 2, 0x57: 2, 0x58: 2,                            // bitwise and or xor
  0x59: 1,                                              // bitwise_not
  0x5A: 2, 0x5B: 2,                                     // shifts
  0x5C: 2, 0x5D: 2,                                     // logical and or
  0x5E: 1, 0x5F: 1,                                     // not, len
  0x60: 1,                                  // has_member: of the object below
  0x61: 1,                                  // class_member: indexes it
  0x62: 1, 0x63: 1, 0x64: 1,                // get_field, cast, is_type
};

/* How each of those reads once folded. A binary entry is infix, a unary one is
   a prefix symbol unless it is spelt as a call. */
const DVM_INFIX = {
  0x4A: '+', 0x4B: '-', 0x4C: '*', 0x4D: '/', 0x4E: '%',
  0x4F: '<', 0x50: '<=', 0x51: '>', 0x52: '>=', 0x53: '!=', 0x54: '==',
  0x56: '&', 0x57: '|', 0x58: '^', 0x5A: '<<', 0x5B: '>>',
  // The VM's logical `and` and `or` consume two values already computed, so
  // both sides have run. They are spelt as words, not `&&` and `||`, because a
  // reader takes those to stop at the first side that settles it -- which is
  // what a merged condition (dvmMergeConditions) does and these opcodes never
  // do.
  0x5C: 'and', 0x5D: 'or',
};
const DVM_PREFIX = { 0x55: '-', 0x59: '~', 0x5E: '!' };

/* A symbol's name without the code the listing prints beside it: the raw
   listing reads `get_field container (0xB)` so that the number is never hidden,
   and folded text reads `.container`, the number being one tap away in the raw
   view. An operand with no name stays as the listing gave it. */
function dvmPlainName(arg) {
  const m = /^(.*?)\s*\((0x[0-9A-Fa-f]+)\)\s*$/.exec(arg || '');
  return m ? m[1] : (arg || '');
}

/* The first token of an operand, dropping the `// note` the listing appends.
   `dvmAnnotateInt` writes those notes and they are worth reading, but they are
   sentences and go in the raw view. */
function dvmBareOperand(arg) {
  const s = String(arg || '').split('  //')[0].trim();
  return s;
}

/* Every offset in this resource that the dispatch table names, and what it
 * names it. The table is at the offset the first word gives, and each entry is
 * six bytes: a dref as a big-endian long, then the key as a word. A dref with
 * the top bit set and this resource's id in bits 16..30 points at an object
 * here; 0x5000FFFF is the table's marker for an empty slot.
 *
 * This is what turns `function obj_0061(1 args, 0 locals)` into
 * `function Use(Arg00)`. delvmod's ddasm has named functions this way since it
 * was written and this page never did, which is the single largest difference
 * between the two listings for a reader.
 */
function dvmSlotNames(b, resid) {
  const names = new Map();
  if (!b || b.length < 4) return names;
  const head = b[0];
  // Only the dispatch-table shape has a table; a bare function or array does
  // not, and neither does subindex 3's named-script form.
  if (head === 0x81 || (head & 0xF0) === 0x90 || (head & 0xF0) === 0xA0) return names;
  const toff = u16be(b, 0);
  if (toff < 2 || toff + 2 > b.length) return names;
  const count = u16be(b, toff) & 0x0FFF;
  for (let i = 0, p = toff + 2; i < count && p + 6 <= b.length; i++, p += 6) {
    const value = u32be(b, p), key = u16be(b, p + 4);
    if (!(value & 0x80000000)) continue;
    if (((value & 0x7FFF0000) >>> 16) !== resid) continue;
    const off = value & 0xFFFF;
    if (off >= b.length) continue;
    const name = (DVM_SYM.method && DVM_SYM.method[String(key)]) ||
                 (DVM_SYM.field && DVM_SYM.field[String(key)]) ||
                 ('Slot' + key.toString(16).toUpperCase().padStart(4, '0'));
    // A slot already named retains its first name: two keys can point at one
    // object (0x1A28 has two slots on 0x5000FFFF and the shipped archive has
    // objects shared between a method and a field), and the first is the one
    // the table lists.
    if (!names.has(off)) names.set(off, name);
  }
  return names;
}

/* ---- the tree -------------------------------------------------------------
 * One pass over the flat op list. An op that opens frames has its children in
 * `groups`, one array per frame, in the order the frames close -- which is the
 * order they appear in the bytes. `close` stores the closing op of each frame,
 * because `then -> 0x0094` and `cases ( ... )` have the branch targets and an
 * `end` has nothing.
 */
function dvmForest(ops) {
  const root = { groups: [[]], close: [], pending: 0, mn: '<root>' };
  const stack = [root.groups[0]];           // innermost open frame last
  const owners = [root];
  for (const [at, delta, mn, arg, expect, op] of ops) {
    const frame = stack[stack.length - 1];
    if (delta === -1) {
      // Close the innermost frame, the frame of the owner beside it.
      const owner = owners[owners.length - 1];
      if (owner === root) continue;          // a stray 0x40; the raw view shows it
      owner.close.push({ at, mn, arg });
      owner.pending--;
      stack.pop(); owners.pop();
      if (owner.pending > 0) {
        // The same op opens another frame straight away -- set_field needs two,
        // set_index three -- so open the next one for it rather than returning
        // to its parent.
        owner.groups.push([]);
        stack.push(owner.groups[owner.groups.length - 1]);
        owners.push(owner);
      }
      continue;
    }
    const node = { at, mn, arg, op, expect, groups: [], close: [], pending: expect };
    frame.push(node);
    if (expect > 0) {
      node.groups.push([]);
      stack.push(node.groups[0]);
      owners.push(node);
    }
  }
  return root.groups[0];
}

/* ---- rendering a frame ----------------------------------------------------
 * The postfix half. Walk a frame's nodes, pushing values and applying the ops
 * that consume them; the result should be one value. `left` is what the frame
 * had left over, and the check reads it: anything but exactly one means the
 * arity table is wrong for something in here.
 */
function dvmReduceFrame(nodes, ctx) {
  const st = [];
  for (const n of nodes) {
    const pops = (n.expect > 0) ? 0 : (DVM_POPS[n.op] || 0);
    if (n.expect > 0) { st.push(dvmFoldCall(n, ctx)); continue; }
    if (!pops) { st.push(dvmFoldValue(n, ctx)); continue; }
    if (st.length < pops) { st.push(dvmFoldValue(n, ctx) + '/*under*/'); continue; }
    const args = st.splice(st.length - pops, pops);
    st.push(dvmFoldOperator(n, args, ctx));
  }
  return st;
}

function dvmFoldFrame(nodes, ctx) {
  const st = dvmReduceFrame(nodes, ctx);
  if (st.length === 1) return st[0];
  if (!st.length) return '';
  // More than one value left. The raw view is the honest thing to send a
  // reader to, so say so rather than joining them and pretending.
  return st.join(', ');
}

function dvmFoldValue(n, ctx) {
  const bare = dvmBareOperand(n.arg);
  // A global that is a thing reads with "the": "the player character", "the
  // current zone". One that is a yes or no ("is player turn") and one with
  // no noun at its end ("karma", "registered") read as their names.
  if (ctx && ctx.asProse && n.mn === 'global') {
    const g = dvmProseName(dvmPlainName(bare));
    return /(?:character|characters|zone|room|hour|time|day|level|response|name)$/.test(g) && !/^is /.test(g) ? 'the ' + g : g;
  }
  if (ctx && ctx.asProse && ctx.subst && (n.mn === 'arg' || n.mn === 'local') && ctx.subst.has(bare)) return ctx.subst.get(bare);
  if (ctx && ctx.asProse && ctx.self && n.mn === 'arg' && bare === ctx.self) return 'it';
  if (ctx && ctx.asProse && ctx.target && n.mn === 'arg' && bare === ctx.target) return ctx.targetName || 'the target';
  switch (n.mn) {
    case 'local': case 'arg': return bare;
    case 'byte': case 'short': case 'word': {
      /* The raw listing's note after an operand: a signed reading where a
         byte or short is negative (`byte 0xFB  // -5`), then whatever
         dvmAnnotateInt reads the number to mean. The signed reading IS the
         value -- 0xFB as 251 reads every dark zone's light level backwards --
         so it replaces the number. The rest of the note is not carried: its
         names are tables typed into this page from the board and the wiki,
         and a name in these listings is one computed from the game's files
         (dvmFoldCallNotes). */
      const note = String(n.arg || '').split('  //')[1];
      const neg = note && /^\s*(-\d+)(?:,|$)/.exec(note);
      /* delvmod's `&Var2` addresses slot 3, Var03 (the raw listing's note,
         dvmDisasm); this view gives the slot's name, as it does `Arg01`. */
      const ref = n.mn === 'word' && note && /^\s*(Var[0-9A-F]{2})$/.exec(note);
      return neg ? neg[1] : ref && /^&Var\d+$/.test(bare) ? '&' + ref[1] : dvmFoldNumber(bare);
    }
    case 'string': case 'string(implicit)': return bare;
    case 'global': return dvmPlainName(bare);
    case 'load_near_word': return 'word@' + bare;
    case 'load_far_word':
      if (!ctx || !ctx.asProse) return 'word@' + bare;
      if (ctx.arc) dvmProseFarWordNote(ctx, bare);
      return dvmFarWordName(bare);
    case 'subroutine': return 'sub@' + bare;
    case 'data': return '<data ' + bare + '>';
    case 'index': return 'index';
    case 'exit': return 'exit';
    case '??': return '<' + bare + '>';
    default: return n.mn + (bare ? ' ' + bare : '');
  }
}

/* An operand as a number. The raw listing prints a byte and a short in hex and
   a word already decimal, which reads as two conventions in one line --
   `PlaySound(0x30, ...)` beside `MagicAuraEffect(..., 240)`. Decimal throughout
   here; the raw view retains its spelling, which is a separate open question
   and not one this view has to wait for. A value that is not a plain number
   (a dref, an object reference, a name the word decoder resolved) is left
   exactly as the decoder wrote it. */
function dvmFoldNumber(bare) {
  const m = /^0x([0-9A-Fa-f]+)$/.exec(bare);
  if (m) return String(parseInt(m[1], 16));
  return bare;
}

function dvmFoldOperator(n, args, ctx) {
  if (ctx && ctx.asProse) return dvmProseOperator(n, args, ctx);
  const infix = DVM_INFIX[n.op];
  if (infix) return '(' + args[0] + ' ' + infix + ' ' + args[1] + ')';
  const prefix = DVM_PREFIX[n.op];
  if (prefix) return prefix + args[0];
  const bare = dvmPlainName(dvmBareOperand(n.arg));
  switch (n.op) {
    case 0x46: return args[0] + '[' + args[1] + ']';           // index
    case 0x5F: return 'len(' + args[0] + ')';
    case 0x60: return args[0] + ' has ' + bare;                // has_member
    case 0x61: {                                               // class_member
      /* `class_member 0xKKWW` reads word WW of the class's member KK -- the
         member a `has` tests, by the same key -- so 0x2A03 is
         `.MeleeWeapon[3]`, which is how the page's readers write it
         (weaponSkillOffLoop in js/page-rules.js). A key that is not in
         delvmod's method table stays as the number. */
      const m = /^0x([0-9A-F]{2})([0-9A-F]{2})$/i.exec(bare);
      const k = m && String(parseInt(m[1], 16));
      const key = m && ((DVM_SYM.method && DVM_SYM.method[k]) || (DVM_SYM.field && DVM_SYM.field[k]));
      return args[0] + '.' + (key ? key + '[' + parseInt(m[2], 16) + ']' : bare);
    }
    case 0x62: return args[0] + '.' + bare;                    // get_field
    case 0x63: return bare + '(' + args[0] + ')';              // cast
    case 0x64: return args[0] + ' is ' + bare;                 // is_type
    default: return n.mn + '(' + args.join(', ') + ')';
  }
}

/* An op that opened frames. Most are calls or statements; the ones that take
   more than one frame spell out where each frame went. */
function dvmFoldCall(n, ctx) {
  if (ctx && ctx.asProse) return dvmProseCall(n, ctx);
  const bare = dvmPlainName(dvmBareOperand(n.arg));
  const g = n.groups.map(f => dvmFoldFrame(f, ctx));
  // `sys Name` comes as one mnemonic with the name inside it.
  if (/^sys /.test(n.mn)) {
    const name = n.mn.slice(4), vals = dvmReduceFrame(n.groups[0] || [], ctx);
    dvmFoldCallNotes(name, vals, ctx);
    return name + '(' + vals.join(', ') + ')';
  }
  switch (n.mn) {
    case 'call_resource': case 'call_subroutine': {
      // A resource the raw listing leaves as its id may have a name the page
      // reads off its bytecode (dvmFoldResourceName); the call shows it.
      const id = n.mn === 'call_resource' && /^0x([0-9A-F]+)$/i.exec(bare);
      return (id ? dvmFoldResourceName(parseInt(id[1], 16)) : bare) + '(' + dvmArgList(n.groups[0], ctx) + ')';
    }
    case 'call_index':
      /* `9C rr rr (i...) 40 (p...) 40` -- the wiki's table: calls the resource
         at r plus the index expression, with the second frame as its
         parameters. Two frames of different kinds, which is why the fold check
         classifies its groups separately. */
      return bare + '[' + (g[0] || '') + '](' + dvmArgList(n.groups[1], ctx) + ')';
    case 'method': {
      // The receiver is the first value in the frame and the rest are the
      // arguments, which is how `method Look / arg Arg00 / end` reads as
      // Arg00.Look().
      const vals = dvmReduceFrame(n.groups[0] || [], ctx);
      const recv = vals.length ? vals[0] : '';
      return (recv ? recv + '.' : '') + bare + '(' + vals.slice(1).join(', ') + ')';
    }
    case 'gui': return 'gui.' + bare + '(' + dvmArgList(n.groups[0], ctx) + ')';
    case 'gui_close': return 'gui.close(' + (g[0] || '') + ')';
    case 'ai_state': return 'ai_state(' + bare + (g[0] ? ', ' + g[0] : '') + ')';
    default: return n.mn + (bare ? ' ' + bare : '') + '(' + g.join(', ') + ')';
  }
}

/* ---- what a number stands for ----------------------------------------------
 * A statement's numbers that the game's files name are explained in a comment
 * at the end of its line: `ChangeZone(Arg00, 12)   // zoneport 12: Iron Mine`.
 * The number stays in the code, where it is what the bytes say.
 *
 * ONLY WHAT THE FILES SAY. The maintainer's rule of 22 September 2026: a name
 * here is computed from the game's data or code, never typed in. The page
 * carried hand-made tables beside the file's names -- the Ambrosia board's
 * status flag names, the wiki's sound labels and prop types, which went on
 * 23 September 2026 -- and still has helper names that an earlier session
 * wrote after reading their bytecode (DVM_SCRIPT_NAMES); none of them is
 * used for these listings. The first version of this, the same day, used
 * several, and was taken out. What is used:
 *   - a To Do line: AddQuest's text reference read in the array it points
 *     into, and CompleteQuest's slot read in the same array, which is the
 *     page's convention for the slot a line is struck from (todoRules);
 *   - a sound, the number every sound call adds to 0x9100: its id, as a link,
 *     and a name only where the archive's symbol table has one;
 *   - a zoneport: the zone the 0xF00C entry sends to, named by the title its
 *     own entry script sets (loadZoneports, zoneNameFor);
 *   - the prop type Create and New make: named by the file's name for its
 *     base tile (0xF004, terrainNameFor), not by the wiki's list.
 * delvmod's symbol tables -- the syscall, method and field names that the whole
 * listing is spelt in -- are the one outside source kept, as they are
 * everywhere else on the site. `ctx.notes` collects the notes while a
 * statement folds; the renderer reads them when it prints the line. */
// A slot of opcode 0x82, as `local` and `arg` spell it: below 0x30 VarNN,
// 0x30 to 0x3F ArgNN (TInterp::DoInterpAt stores the second kind in the
// arguments at the slot minus 0x30). Null for anything else.
function dvmSlotName(bare) {
  const slot = parseInt(bare, 16);
  if (!Number.isFinite(slot) || slot < 0 || slot >= 0x40) return null;
  return (slot < 0x30 ? 'Var' : 'Arg') + (slot < 0x30 ? slot : slot - 0x30).toString(16).toUpperCase().padStart(2, '0');
}
function dvmFoldNote(ctx, text) {
  if (ctx && ctx.notes && text && ctx.notes.indexOf(text) < 0) ctx.notes.push(text);
}
// Which argument of a sound call is the sound (SOUND_CALLS in the page has
// the same, and why ShootEffect's is its eighth).
const DVM_SOUND_ARG = { PlaySound: 0, UnknownD4: 0, PlayAmbientSound: 0, ShootEffect: 7 };
// A syscall's opcode by its delvmod name, or null.
let _dvmSyscallOps = null;
function dvmSyscallOp(name) {
  if (!_dvmSyscallOps) _dvmSyscallOps = new Map(Object.entries(DVM_SYM.syscall || {}).map(([op, n]) => [n, +op]));
  return _dvmSyscallOps.has(name) ? _dvmSyscallOps.get(name) : null;
}
// Page readers of the file, called only where the page has them and the
// archive being rendered is the one they read.
function dvmFoldPage(ctx, f) {
  try { return (typeof ARCHIVE !== 'undefined' && ARCHIVE && ctx && ctx.arc === ARCHIVE) ? f() : null; }
  catch (e) { quiet(e); return null; }
}
function dvmFoldPropName(ctx, pt) {
  return dvmFoldPage(ctx, () => { const b = getPropTileList()[pt]; return b !== undefined && b !== null ? terrainNameFor(b) : null; });
}
function dvmFoldCallNotes(name, vals, ctx) {
  const si = DVM_SOUND_ARG[name];
  if (si !== undefined && /^\d+$/.test(vals[si] || '')) {
    const v = +vals[si], rid = 0x9100 + v;
    let sym = null;
    try { sym = resourceSymbol(rid); } catch (e) { quiet(e); }
    dvmFoldNote(ctx, 'sound ' + v + (sym ? ': ' + sym : '') + ' (0x' + rid.toString(16).toUpperCase() + ')');
  }
  // A tune is 0x9000 plus PlayMusic's number (tunePlaces). A landscape strip
  // is 0x8400 plus SetLandscapeImage's, and a negative number draws it with
  // no sky behind (landscapeSetters). renderLinked links both.
  if (name === 'PlayMusic' && /^\d+$/.test(vals[0] || ''))
    dvmFoldNote(ctx, 'tune ' + vals[0] + ' (0x' + (0x9000 + +vals[0]).toString(16).toUpperCase() + ')');
  if (name === 'SetLandscapeImage' && /^-?\d+$/.test(vals[0] || '')) {
    const n = Math.abs(+vals[0]);
    dvmFoldNote(ctx, 'landscape strip ' + n + (+vals[0] < 0 ? ', no sky' : '') + ' (0x' + (0x8400 + n).toString(16).toUpperCase() + ')');
  }
  // A number that picks which code the handler runs, as ScreenFX's effect
  // does (exeSyscallCase): the handler's note about that code, and the
  // code's address, which renderLinked links. An iterator's step number is
  // left out, since the folded views print those loops as `for` (dvmForEach).
  const op = /Iterator$/.test(name) ? null : dvmSyscallOp(name);
  if (op !== null) vals.forEach((x, k) => {
    if (!/^-?\d+$/.test(x || '')) return;
    const c = dvmFoldPage(ctx, () => exeSyscallCase(op, k, +x));
    if (c) dvmFoldNote(ctx, (c.words ? c.words.replace(/\.$/, '') : dvmSyscallShown(name) + ' ' + x) +
                            ' (0x' + c.at.toString(16).toUpperCase().padStart(6, '0') + ')');
  });
  if ((name === 'AddQuest' || name === 'CompleteQuest') && /^\d+$/.test(vals[0] || '') && ctx && ctx.arc) {
    const ref = name === 'AddQuest' && /^\((0x[0-9A-F]+)\[(\d+)\] \+ (\d+)\)$/i.exec(vals[1] || '');
    const resid = ref ? parseInt(ref[1], 16) : dvmTodoTextResid(ctx.arc);
    const line = ref ? +ref[2] + +ref[3] : +vals[0];
    const lines = resid !== null ? dvmFoldTextArray(ctx.arc, resid) : null;
    const text = lines && lines.get(line);
    if (text) dvmFoldNote(ctx, 'To Do ' + vals[0] + ': "' + text + '"');
  }
  if (name === 'ChangeZone' && /^\d+$/.test(vals[1] || '')) {
    const z = dvmFoldPage(ctx, () => loadZoneports()[+vals[1]]);
    const zn = z && z.map ? dvmFoldPage(ctx, () => zoneNameFor(z.map)) : null;
    if (zn) dvmFoldNote(ctx, 'zoneport ' + vals[1] + ': ' + zn);
  }
  // A prop type: alone in New, packed with the aspect above bit 10 in
  // Create, WhoHasItem and RemoveItem (cbwhohas, cbsubinv: "type and
  // picture").
  const packed = { Create: 1, WhoHasItem: 0, RemoveItem: 1 }, bare = { New: 4 };
  const pti = name in packed ? packed[name] : name in bare ? bare[name] : -1;
  if (pti >= 0 && /^\d+$/.test(vals[pti] || '')) {
    const v = +vals[pti], pt = name in packed ? v & 0x3FF : v;
    const nm = pt > 0 && pt <= 0x3FF ? dvmFoldPropName(ctx, pt) : null;
    if (nm) dvmFoldNote(ctx, 'prop type ' + pt + (name in packed && v >> 10 ? ', aspect ' + (v >> 10) : '') + ': ' + nm);
  }
  dvmFoldArgNotes(name, vals, ctx);
}
/* More of what a call's numbers refer to, for the listings' comments (the
   maintainer, 8 November 2026: a script's number should lead to what it
   is, "how 240 is which color when used as input in SpellFX"). Each is
   read from the program or the file. A number with no reading has no
   comment.
   - A character, in the arguments the program shows take one
     (exeSyscallCharacterArgs). The Read view puts the name in the call.
   - A quest state read with GetState, with every script that sets it
     (dvmProseStateNote), as the Read view gives it.
   - A character flag (SetFlag, ClearFlag, TestFlag, and StatusEffect,
     whose cbTempAbility sets the flag as TSpellFX::AddAbility does), by
     the program's names (dvmFlagName, dvmBitFlagName below 8).
   - SpellFX's color: TGameViewer::ShowMagic draws the prop's outline in
     the low byte of it, a palette index. 0xE0 to 0xFB are the palette's
     moving colors (PALETTE_CYCLES). The note gives the run such a color
     moves through. renderLinked draws the swatches.
   - MissileFX's tile (its fifth argument, cbMissileFX's "picture or tile
     number"), linked to its tile sheet, 0x8E00 plus the tile over 16, as
     resolveTileImage reads it.
   - Slideshow's picture: cbScrollText draws PICT n with GetPicture, and
     Cythera Data's resource fork has the PICTs the scripts pass. */
function dvmFoldArgNotes(name, vals, ctx) {
  const num = k => /^-?\d+$/.test(vals[k] || '') ? +vals[k] : null;
  const op = dvmSyscallOp(name);
  if (ctx && !ctx.asProse) {
    const chars = dvmFoldPage(ctx, () => exeSyscallCharacterArgs());
    const which = chars && op !== null ? chars.get(op) : null;
    if (which) for (const k of which) {
      const v = num(k), nm = v !== null && v > 0 ? dvmFoldPage(ctx, () => characterName(v)) : null;
      if (nm && nm !== 'Character ' + v) dvmFoldNote(ctx, 'character ' + v + ': ' + nm);
    }
    if ((name === 'GetState' || name === 'GetStateFlag') && num(0) !== null && num(0) >= 0 && ctx.arc) dvmProseStateNote(ctx, name, num(0));
  }
  // A skill: cbGetSkill finds the character's prop of that type
  // (FindSkill), and a skill's type n is its class script, 0x1A00 + n, as
  // the Skills sheet reads it (skillCatalog). The prop list's tile for 207
  // is a land jellyfish's, so the tile's name is wrong for a skill.
  if (name === 'GetSkill' && num(1) !== null && num(1) > 0 && num(1) < 0x100) {
    const rid = 0x1A00 | num(1), nm = dvmFoldPage(ctx, () => selfNameFor(rid));
    if (nm) dvmFoldNote(ctx, 'skill ' + num(1) + ': ' + nm + ' (0x' + rid.toString(16).toUpperCase() + ')');
  }
  if ((name === 'SetFlag' || name === 'ClearFlag' || name === 'TestFlag' || name === 'StatusEffect') && num(1) !== null && num(1) >= 0) {
    const f = num(1), nm = f < 8 ? dvmBitFlagName(f) : dvmFlagName(f);
    if (nm) dvmFoldNote(ctx, 'flag ' + f + ': ' + nm);
  }
  if (name === 'MagicAuraEffect' && num(1) !== null) {
    const c = num(1) & 0xFF;
    const run = PALETTE_CYCLES.find(([s, n]) => c >= s && c < s + n);
    dvmFoldNote(ctx, 'palette color ' + c + (run ? ', moving through ' + run[0] + ' to ' + (run[0] + run[1] - 1) : ''));
  }
  if (name === 'ShootEffect' && num(4) !== null && num(4) > 0 && num(4) < 0x1000) {
    const t = num(4), nm = dvmFoldPage(ctx, () => terrainNameFor(t));
    dvmFoldNote(ctx, 'tile ' + t + (nm ? ': ' + nm : '') + ' (0x' + (0x8E00 + (t >> 4)).toString(16).toUpperCase() + ')');
  }
  /* MissileFX's bits, its sixth argument, split as cbMissileFX reads them.
     Low four bits of 15 draw no missile and walk no line. Otherwise the low
     three are TGameViewer::DoMissile's kind, and bit 0x8 skips the walk of
     the line that marks the characters on it. The bits above the low four
     are TGameViewer::DoBurst's type, drawn when the seventh argument, the
     radius, is not 0. What each kind and type draws is in those routines'
     notes, which renderLinked links. */
  if (name === 'ShootEffect' && num(5) !== null && num(5) >= 0) {
    const v = num(5), parts = [];
    if ((v & 15) === 15) parts.push('no missile and no line walk');
    else parts.push('missile kind ' + (v & 7) + ' (TGameViewer::DoMissile)' + (v & 8 ? ', no line walk' : ''));
    if (num(6) !== 0) parts.push('burst type ' + (v >> 4) + ' (TGameViewer::DoBurst)');
    dvmFoldNote(ctx, 'bits 0x' + v.toString(16).toUpperCase() + ': ' + parts.join(', '));
  }
  /* SetBackgroundColor's color. cbSetBackgroundColor passes the word to
     TViewer::SetEraseColor, which stores its low byte at +185.
     With +184 not 0, TViewer::Render fills the frame's rows with that byte
     (`memset`) before it draws the sprites and tiles, so the byte is a pixel
     of the frame, a palette index. renderLinked draws the swatch. */
  if (name === 'SetBackgroundColor' && num(0) !== null && num(0) >= 0)
    dvmFoldNote(ctx, 'background palette color ' + (num(0) & 0xFF));
  // AddTask's task is a behavior (cbQueueAction, exeBehaviorCase).
  if (name === 'AddTask' && num(1) !== null) dvmBehaviorNote(ctx, num(1) & 0xFF);
  /* EmitSignal's signal: what answers it (signalReceivers). A zone's script,
     0x1400 plus the zone, runs with the hero in that zone, and SendSignal
     reaches the props of the level the leader is on, so its signal reaches
     that zone's props alone. Any other script can run anywhere, and the
     props of every zone are listed with their zone. renderLinked links each
     square and each script. */
  if (name === 'EmitSignal' && num(0) !== null && num(0) > 0) {
    const v = num(0), rx = dvmFoldPage(ctx, () => signalReceivers());
    if (rx) {
      const home = ctx && typeof ctx.resid === 'number' && (ctx.resid >> 8) === 0x14 ? ctx.resid & 0xFF : null;
      const props = (rx.props.get(v) || []).filter(p => home === null || p.zone === home);
      const scripts = rx.scripts.get(v) || [];
      const MAX = 12;
      const where = props.slice(0, MAX).map(p => (dvmFoldPropName(ctx, p.pt) || 'prop type ' + p.pt) + ' at ' + p.x + ',' + p.y + ' in zone ' + p.zone);
      if (props.length > MAX) where.push('and ' + (props.length - MAX) + ' more');
      const hex = r => '0x' + r.toString(16).toUpperCase().padStart(4, '0');
      const parts = [];
      if (where.length) parts.push('reaches the ' + where.join(', the ').replace(/, the and /, ', and '));
      // A GetMessage that compares the signal itself, then the scripts a
      // GetMessage hands it to, by the GetMessage (signalReceivers' `via`).
      const own = scripts.filter(x => x.via === null).map(x => hex(x.rid));
      if (own.length) parts.push('is tested in the GetMessage of ' + own.join(', '));
      const vias = [...new Set(scripts.filter(x => x.via !== null).map(x => x.via))];
      for (const g of vias) parts.push('is tested in ' + scripts.filter(x => x.via === g).map(x => hex(x.rid)).join(', ') + ' from the GetMessage of ' + hex(g));
      if (parts.length) dvmFoldNote(ctx, 'signal ' + v + ' ' + parts.join(' and '));
    }
  }
  if (name === 'Slideshow' && num(0) !== null && num(0) > 0) {
    const has = dvmFoldPage(ctx, () => !!(window.CYTHERA_RSRC && (CYTHERA_RSRC.resourcesByType.PICT || []).some(e => e.id === num(0))));
    if (has) dvmFoldNote(ctx, 'picture PICT ' + num(0) + ' of Cythera Data');
  }
}
/* A behavior, queued by AddTask or written into the `behavior` field (byte
   22, which TActiveMonster::DoMove reads with an empty queue): the case of
   DoMove it picks (exeBehaviorCase), with the program's note for that code.
   A behavior with no case runs the method the program names there
   (exeBehaviorMethod, 33), which no class in the shipped file defines, so
   the default script runs, 0x3000 plus the method (TInterp::DoInterp,
   0x082C4C). 0x3021 calls the script at a base plus its second argument,
   the queued kind, and the base is read from its first `call_index` with
   `arg Arg01` after it (0x0C00). renderLinked links both scripts. */
function dvmBehaviorNote(ctx, b) {
  const c = dvmFoldPage(ctx, () => exeBehaviorCase(b));
  if (!c) return;
  const at = ' (0x' + c.at.toString(16).toUpperCase().padStart(6, '0') + ')';
  if (!c.other) { dvmFoldNote(ctx, 'behavior ' + b + (c.words ? ': ' + c.words.replace(/\.$/, '') : '') + at); return; }
  const m = c.method;
  if (!m) { dvmFoldNote(ctx, 'behavior ' + b + ': no case in DoMove' + at); return; }
  const hex = r => '0x' + r.toString(16).toUpperCase().padStart(4, '0');
  const def = 0x3000 + m.v;
  const task = dvmFoldPage(ctx, () => {
    if (!refExists(def) || dvmMethodDefiners(ctx.arc, m.v).length) return null;
    const ops = dvmOpsOf(dvmScriptEntry(def));
    const k = ops.findIndex((o, i) => o.mn === 'call_index' && ops[i + 1] && ops[i + 1].text === 'arg Arg01');
    const base = k >= 0 ? parseInt(ops[k].text.replace(/^call_index /, ''), 16) : NaN;
    return Number.isFinite(base) && refExists(base + b) ? base + b : null;
  });
  dvmFoldNote(ctx, 'behavior ' + b + ': no case in DoMove, so method ' + m.v + ' runs' + at +
    (task !== null ? ', by default script ' + hex(def) + ', which calls script ' + hex(task) : ''));
}
// The scripts whose dispatch table has a function under a method's key, as
// dvmSlotNames reads the table. Outside the default scripts (0x30xx).
function dvmMethodDefiners(arc, key) {
  return derivedTable(arc, 'methodDefiners' + key, () => {
    const out = [];
    for (let subn = 0; subn < 256; subn++) {
      if (!arc.index[subn] || !arc.index[subn][0] || subn === 0x2F || (typeof SCRIPT_SUBN !== 'undefined' && !SCRIPT_SUBN.has(subn))) continue;
      for (let i = 0, n = subindexCount(arc, subn); i < n; i++) {
        const resid = ((subn + 1) << 8) | i;
        let b;
        try { const raw = getResourceBytes(arc, resid); if (!raw || raw.length < 4) continue; b = smartDecrypt(raw, resid).data; } catch (e) { continue; }
        const head = b[0];
        if (b.length < 4 || head === 0x81 || (head & 0xF0) === 0x90 || (head & 0xF0) === 0xA0) continue;
        const toff = u16be(b, 0);
        if (toff < 2 || toff + 2 > b.length) continue;
        let objs;
        try { objs = dvmExtents(b, resid); } catch (e) { continue; }
        const count = u16be(b, toff) & 0x0FFF;
        for (let k = 0, p = toff + 2; k < count && p + 6 <= b.length; k++, p += 6) {
          const value = u32be(b, p);
          if (u16be(b, p + 4) !== key || !(value & 0x80000000) || ((value & 0x7FFF0000) >>> 16) !== resid) continue;
          if (objs.some(o => o[0] === (value & 0xFFFF) && o[2] === 'function')) { out.push(resid); break; }
        }
      }
    }
    return out;
  });
}
// A text array's entries by the index field in each, which is not their
// position beyond entry 37 of 0x021A (todoRules notes the same).
function dvmFoldTextArray(arc, resid) {
  return derivedTable(arc, 'foldText' + resid, () => {
    try {
      const d = smartDecrypt(getResourceBytes(arc, resid), resid);
      return new Map(parseDelverTextArray(d.data).map(x => [x.index, x.str]));
    } catch (e) { quiet(e); return null; }
  });
}
/* The array CompleteQuest's slot is read in: whichever one the archive's
   AddQuest calls point into. Found once per archive by walking every function
   for an AddQuest, which is the only place the file has it; a CompleteQuest
   has no reference to it. */
function dvmTodoTextResid(arc) {
  return derivedTable(arc, 'foldTodoResid', () => {
    for (let subn = 0; subn < 256; subn++) {
      const e = arc.index[subn];
      if (!e || !e[0]) continue;
      for (let k = 0; k < 256; k++) {
        const resid = (subn + 1) * 0x100 + k;
        let b;
        try { const raw = getResourceBytes(arc, resid); if (!raw || !raw.length) continue; b = smartDecrypt(raw, resid).data; }
        catch (err) { continue; }
        let objs; try { objs = dvmExtents(b, resid); } catch (err) { continue; }
        for (const [st, en, kind] of objs) {
          if (kind !== 'function') continue;
          let r; try { r = dvmDisassemble(b.subarray(st, Math.min(en, b.length)), 3); } catch (err) { continue; }
          for (let i = 0; i + 2 < r.ops.length; i++) {
            if (r.ops[i][2] !== 'sys AddQuest') continue;
            const m = /(0x[0-9A-F]+)\[\d+\]/i.exec(String(r.ops[i + 2][3]));
            if (m) return parseInt(m[1], 16);
          }
        }
      }
    }
    return null;
  });
}

/* A frame whose values are an argument list rather than one expression. */
function dvmArgList(nodes, ctx) {
  return dvmReduceFrame(nodes || [], ctx).join(', ');
}

/* What a resource is called in the folded listings, at a call to it and at the
   head of the function that is the whole of it. The raw listing's order --
   the archive's symbol table, then delvmod's short list -- and then the
   AI's tests and actions by the application's string lists (aiHookName),
   when the application is open, which the raw listing does not print. Not
   DVM_SCRIPT_NAMES: those helper names were written by a session reading
   the bytecode, not read out of a file (dvmFoldNote explains why that matters). With none, the id as a call site spells it, `0x904`, so the
   head of 0x904's listing reads `function 0x904(...)`, as its callers do.
   It was `function obj_0000(...)` until 22 September 2026: the object at
   offset 0 of a resource that is one function, named by nothing because the
   dispatch table with the others' names is not there. */
function dvmFoldResourceName(rid) {
  let n = null;
  try {
    n = (typeof resourceSymbol === 'function' && resourceSymbol(rid)) ||
        (DVM_SYM.resource && DVM_SYM.resource[String(rid)]) ||
        (typeof aiHookName === 'function' && aiHookName(rid));
  } catch (e) { quiet(e); }
  // The AI's list writes each name with the argument kinds the rule
  // language accepts, "UsingMeleeWeapon(@)"; a listing calls it with the
  // script's arguments, so the name is printed without them.
  if (n) n = String(n).replace(/\(.*\)$/, '');
  return n || ('0x' + rid.toString(16).toUpperCase().padStart(2, '0'));
}

/* ---- statements -----------------------------------------------------------
 * The top level of a function body, and of any frame that contains statements
 * rather than one value. A statement retains its offset, because the offset is
 * the join to Edit Bytes: js/page-rules.js maps a listed operand to its place
 * in the plaintext and the raw view shows it.
 */
function dvmFoldStatement(n, ctx) {
  const bare = dvmPlainName(dvmBareOperand(n.arg));
  const g = n.groups.map(f => dvmFoldFrame(f, ctx));
  const target = () => {
    const c = n.close.find(c => c.mn === 'then');
    const m = c && /->\s*(0x[0-9A-F]+)/i.exec(c.arg);
    return m ? m[1] : null;
  };
  switch (n.mn) {
    case 'return': return 'return' + (g[0] ? ' ' + g[0] : '');
    case 'print': return 'print(' + (g[0] || '') + ')';
    case 'if': { const t = target(); return 'if (' + g[0] + ')' + (t ? ' goto ' + ctx.label(t) : ''); }
    case 'if_not': { const t = target(); return 'if (!(' + g[0] + '))' + (t ? ' goto ' + ctx.label(t) : ''); }
    case 'branch': return 'goto ' + ctx.label(bare);
    case 'set_local': {
      /* The operand is a slot in the same numbering the `local` and `arg` ops
         use: below 0x30 a local, 0x30 to 0x3F an argument. Read in the
         interpreter on 23 September 2026: TInterp::DoInterpAt's case for
         opcode 0x82 evaluates the expression and, for an operand below 48,
         stores it in the frame's locals at that index, and for 48 to 63 in
         its arguments at the operand minus 48 (the two arrays `local` and
         `arg` read). So `set_local 0x31` is `Arg01 = ...`. The raw listing
         retains delvmod's spelling, with this name in a note. */
      const lhs = dvmSlotName(bare);
      return (lhs || 'set_local ' + bare) + ' = ' + (g[0] || '');
    }
    case 'set_global': return dvmPlainName(bare) + ' = ' + (g[0] || '');
    case 'set_field':
      // A behavior written as a number (dvmBehaviorNote), as AddTask's is.
      if (bare === 'behavior' && /^\d+$/.test(g[1] || '')) dvmBehaviorNote(ctx, +g[1]);
      return (g[0] || '') + '.' + bare + ' = ' + (g[1] || '');
    case 'set_index': return (g[0] || '') + '[' + (g[1] || '') + '] = ' + (g[2] || '');
    case 'write_near_word': return 'word@' + bare + ' = ' + (g[0] || '');
    case 'write_far_word': return 'word@' + bare + ' = ' + (g[0] || '');
    case 'switch': {
      const c = n.close.find(c => c.mn === 'cases');
      const cases = c ? (c.arg.match(/0x[0-9A-F]+/gi) || []) : [];
      return 'switch (' + (g[0] || '') + ') -> ' + cases.map(t => ctx.label(t)).join(', ');
    }
    case 'exit': return 'exit';
    case 'string(implicit)': return 'print(' + dvmBareOperand(n.arg) + ')';
    case 'conversation_prompt': return 'ask ' + dvmBareOperand(n.arg);
    case 'conversation_response': return 'answer ' + dvmBareOperand(n.arg);
    default:
      if (n.expect > 0) return dvmFoldCall(n, ctx);
      return dvmFoldValue(n, ctx);
  }
}

/* ---- a whole resource ----------------------------------------------------- */

/* Which offsets anything jumps to, so a label can be put there. The raw view
   prints `then -> 0x0094` and leaves the reader to find 0x0094; a label at the
   destination is what makes a jump followable, and it is what delvmod's ddasm
   does. */
function dvmBranchTargets(ops) {
  const out = new Set();
  for (const [at, delta, mn, arg] of ops) {
    if (mn === 'then' || mn === 'branch' || mn === 'cases')
      for (const m of String(arg).matchAll(/0x[0-9A-F]+/gi)) out.add(parseInt(m[0], 16));
  }
  return out;
}

function dvmFoldRender(arc, b, resid) {
  dvmContextResid = (typeof resid === 'number') ? resid : null;
  const objs = dvmExtents(b, resid);
  const slots = dvmSlotNames(b, resid);
  const lines = [];
  const hex4 = v => v.toString(16).padStart(4, '0').toUpperCase();
  const str = seg => decodeMacRoman(seg.filter(c => c));
  let folded = 0, partial = 0;
  for (const [st, en, kind] of objs) {
    const seg = b.subarray(st, Math.min(en, b.length));
    if (!seg.length) continue;
    const named = slots.get(st) || (st === 0 && kind === 'function' ? dvmFoldResourceName(resid) : null);
    const name = named || ('obj_' + hex4(st));
    if (kind === 'function') {
      const body = seg.subarray(3);
      const ph = dvmProseHead(body);
      if (ph && ph.bare) { lines.push('', name + ' = ' + JSON.stringify(str(ph.head))); folded++; continue; }
      const r = dvmDisassembleFolded(seg, st);
      /* A branch target is an offset into the RESOURCE, and an op's `at` is an
         offset into the function -- 0x0061 + 0x2F is the 0x0090 that `if_not`
         jumps to. The raw listing prints the relative one and leaves the reader
         to do that sum, which is why no label could be put anywhere. Everything
         below is absolute: the gutter, the labels and the object names then all
         mean the same thing, and it is the thing Edit Bytes shows. */
      const targets = dvmBranchTargets(r.ops);
      const ctx = { label: t => 'L' + String(t).replace(/^0x/i, '').toUpperCase().padStart(4, '0'), arc, resid, notes: [] };
      const args = [];
      for (let i = 0; i < seg[1]; i++) args.push('Arg' + i.toString(16).padStart(2, '0').toUpperCase());
      const locals = seg[2] ? '   // ' + seg[2] + ' local' + (seg[2] === 1 ? '' : 's') : '';
      lines.push('', 'function ' + name + '(' + args.join(', ') + ') {' + locals);
      const forest = dvmForest(r.ops);
      let over = 0;
      for (const n of forest) {
        const abs = st + n.at;
        if (targets.has(abs)) lines.push('  ' + ctx.label('0x' + hex4(abs)) + ':');
        ctx.notes = [];
        const text = dvmFoldStatement(n, ctx);
        if (/\/\*under\*\//.test(text)) over++;
        lines.push('    ' + hex4(abs) + '  ' + text + (ctx.notes.length ? '   // ' + ctx.notes.join('; ') : ''));
      }
      lines.push('}');
      if (r.bad) { lines.push('// ^ decoder desynced (' + r.bad + ' unrecognized bytes) - unreliable'); partial++; }
      else if (over) { lines.push('// ^ ' + over + ' statement(s) the fold could not balance; read them in the raw listing'); partial++; }
      else folded++;
    } else if (kind === 'array') {
      const v = dvmArrayContents(seg);
      lines.push('', name + ' = ' + (v ? '[' + v.join(', ') + ']' : '<array>'));
      folded++;
    } else if (kind === 'table') { lines.push('', name + ' = <table>'); folded++; }
    else if (dvmIsProse(seg) || dvmIsIdentifier(seg)) { lines.push('', name + ' = ' + JSON.stringify(str(seg))); folded++; }
    else { lines.push('', name + ' = <' + seg.length + ' bytes>'); partial++; }
  }
  const cls = dvmClassName(resid);
  const sym = resourceSymbol(resid);
  if (sym) lines.unshift('// name: ' + sym);
  lines.unshift('// ' + objs.length + ' objects: ' + folded + ' folded, ' + partial + ' not');
  if (cls) lines.unshift('// class: ' + cls + ' (resource 0x' + resid.toString(16).toUpperCase() + ')');
  return lines.join('\n');
}

/* ---- two versions of a script, line by line ----------------------------------
   The patches section and the comparison showed which scripts a patch changes
   and by how many bytes, and nothing of what: the maintainer asked for the
   exact difference (27 September 2026), and nearly all of what the fix
   patches change is scripts, the dialogue among them.

   The two sides are read in the folded view, one statement a line, rather
   than the structured one: a conversation there is a loop a keyword deep,
   sixteen levels of indentation on a phone, where folded it is flat. A line
   is compared with its offsets masked -- the gutter, the labels, an answer's
   target, an unnamed object's name -- because one inserted instruction moves
   every offset after it, and unmasked every later line would differ. What is
   shown is each side's line without its gutter.

   diffSequences is Myers's difference over two arrays, the common head and
   tail taken off first; it gives up past MAX_DIFF_EDITS and reports the rest
   as all removed and all added, which a rewritten script is anyway. Returns
   [op, i, j]: '=' a[i] is b[j], '-' a[i] only, '+' b[j] only. */
const MAX_DIFF_EDITS = 2000;
function diffSequences(a, b) {
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let ea = a.length, eb = b.length;
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  const N = ea - s, M = eb - s, out = [];
  for (let k = 0; k < s; k++) out.push(['=', k, k]);
  const mid = [];
  // trace[d] has v[k] for k in -(d+1)..d+1 as it stood before round d.
  const trace = [];
  let v = new Map([[1, 0]]), D = -1;
  if (N && M) {
    search: for (let d = 0; d <= Math.min(N + M, MAX_DIFF_EDITS); d++) {
      const snap = new Int32Array(2 * d + 3);
      for (let k = -(d + 1); k <= d + 1; k++) snap[k + d + 1] = v.has(k) ? v.get(k) : -1;
      trace.push(snap);
      for (let k = -d; k <= d; k += 2) {
        let x = (k === -d || (k !== d && v.get(k - 1) < v.get(k + 1))) ? v.get(k + 1) : v.get(k - 1) + 1;
        let y = x - k;
        while (x < N && y < M && a[s + x] === b[s + y]) { x++; y++; }
        v.set(k, x);
        if (x >= N && y >= M) { D = d; break search; }
      }
    }
  }
  if (!N) for (let j = 0; j < M; j++) mid.push(['+', -1, s + j]);
  else if (!M) for (let i = 0; i < N; i++) mid.push(['-', s + i, -1]);
  else if (D < 0) { for (let i = 0; i < N; i++) mid.push(['-', s + i, -1]); for (let j = 0; j < M; j++) mid.push(['+', -1, s + j]); }
  else {
    let x = N, y = M;
    for (let d = D; d > 0; d--) {
      const t = trace[d], at = k => t[k + d + 1], k = x - y;
      const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
      const pk = down ? k + 1 : k - 1, px = at(pk), py = px - pk;
      while (x > px && y > py) { x--; y--; mid.push(['=', s + x, s + y]); }
      if (down) { y--; mid.push(['+', -1, s + y]); } else { x--; mid.push(['-', s + x, -1]); }
    }
    while (x > 0 && y > 0) { x--; y--; mid.push(['=', s + x, s + y]); }
    mid.reverse();
  }
  out.push(...mid);
  for (let k = 0; k < a.length - ea; k++) out.push(['=', ea + k, eb + k]);
  return out;
}

/* The script diff itself: the two folded renders compared a line at a time,
   in hunks with `context` unchanged lines round each change. Where a hunk
   removes and adds lines, they are paired in order and compared a word
   at a time, so a changed word in a long line of dialogue can be picked out
   (`parts`, [text, changed]). Either side may be null, for a script only one
   file has.

   The listing does not show everything in a script: an array of names
   is `<array>` there, and a block of data inside a function is `<data <N
   bytes>>`. The text patches' first run had two changes with no line to
   show them, a character's name in gCharNames and "obolio" in a notice's
   data. So the text in those places is read as well -- every run of
   printable characters that reads as words, in the objects that are not
   functions and the data blocks of those that are -- and compared the same
   way, as `text`. The whole resource's text was tried first and gave
   hundreds of false changes: a string beside code has the code's
   offsets as stray characters, and they move when the code does. */
function dvmDiffHunks(A, B, keys, context, tokenKey) {
  const C = context === undefined ? 2 : context;
  const ops = diffSequences(keys ? A.map(keys) : A, keys ? B.map(keys) : B);
  const words = s => s.match(/[A-Za-z0-9_']+|\s+|[^A-Za-z0-9_'\s]/g) || [];
  const pairParts = (x, y) => {
    const wx = words(x), wy = words(y), px = [], py = [], tk = tokenKey || (t => t);
    const add = (list, text, ch) => { const last = list[list.length - 1]; if (last && last[1] === ch) last[0] += text; else list.push([text, ch]); };
    for (const [op, i, j] of diffSequences(wx.map(tk), wy.map(tk))) {
      if (op === '=') { add(px, wx[i], false); add(py, wy[j], false); }
      else if (op === '-') add(px, wx[i], true);
      else add(py, wy[j], true);
    }
    return [px, py];
  };
  const hunks = [];
  let removed = 0, added = 0;
  const changedAt = ops.map(o => o[0] !== '=');
  for (let p = 0; p < ops.length;) {
    if (!changedAt[p]) { p++; continue; }
    const from = Math.max(0, p - C);
    let end = p;
    // run on while the next change is within 2C unchanged lines
    for (let q = p; q < ops.length; q++) { if (changedAt[q]) end = q; else if (q - end > 2 * C) break; }
    const to = Math.min(ops.length, end + C + 1), lines = [];
    for (let q = from; q < to;) {
      if (!changedAt[q]) { lines.push({ k: '=', text: B[ops[q][2]] }); q++; continue; }
      const outs = [], ins = [];
      while (q < to && changedAt[q]) { if (ops[q][0] === '-') outs.push(A[ops[q][1]]); else ins.push(B[ops[q][2]]); q++; }
      removed += outs.length; added += ins.length;
      const n = Math.min(outs.length, ins.length), po = [], pi = [];
      for (let k = 0; k < n; k++) { const [x, y] = pairParts(outs[k], ins[k]); po.push(x); pi.push(y); }
      outs.forEach((t, k) => lines.push({ k: '-', text: t, parts: po[k] || null }));
      ins.forEach((t, k) => lines.push({ k: '+', text: t, parts: pi[k] || null }));
    }
    hunks.push(lines);
    p = to;
  }
  return { hunks, removed, added };
}
function dvmScriptText(d, resid) {
  const out = [];
  if (!d) return out;
  const words = bytes => {
    let run = [];
    const flush = () => {
      if (run.length >= 4) {
        // A table of strings has a byte of offset or length before each,
        // and it is printable as often as not ("vMaster Tros", "™Librarian
        // Selinus", "7Master Pheres"); it moves when an earlier entry grows.
        // One such first character is dropped: anything outside ASCII but
        // the typographic quotes and dashes, a closing quote, or a letter,
        // digit or mark before a capitalised word. Not an @, which marks a
        // keyword in the game's text, nor a quote or bracket; the
        // comparison looks past those (dvmScriptDiff).
        const t = decodeMacRoman(Uint8Array.from(run)).replace(/^(?:[^\x20-\x7E\u201C\u201D\u2018\u2019\u2026\u2013\u2014]|[\u201D\u2019](?=[A-Z])|[^\s"'\u201C\u2018(@](?=[A-Z][a-z]))/, '');
        const letters = (t.match(/[A-Za-z ]/g) || []).length;
        if (/[A-Za-z]{3}/.test(t) && letters >= t.length * 0.6) out.push(t);
      }
      run = [];
    };
    for (const c of bytes) { if (c >= 0x20 && c !== 0x7F) run.push(c); else flush(); }
    flush();
  };
  for (const [st, en, kind] of dvmExtents(d, resid)) {
    const seg = d.subarray(st, Math.min(en, d.length));
    if (!seg.length) continue;
    if (kind !== 'function') { if (!(dvmIsProse(seg) || dvmIsIdentifier(seg))) words(seg); continue; }
    for (const op of dvmDisassemble(seg, 3).ops) {
      if (op[2] !== 'data') continue;
      const at = op[0] + 1, sz = at + 2 <= seg.length ? u16be(seg, at) : 0;
      words(seg.subarray(at + 2, Math.min(seg.length, at + 2 + sz)));
    }
  }
  return out;
}
function dvmScriptDiff(arc, resid, aData, bData, context) {
  const read = d => d ? dvmFoldRender(arc, d, resid).split('\n') : [];
  const shown = l => l.replace(/^\s{4}[0-9A-F]{4}  /, '').replace(/^\s+/, '');
  const A = read(aData).map(shown), B = read(bData).map(shown);
  const key = l => l.replace(/\bL[0-9A-F]{4}\b/g, 'L').replace(/-> 0x[0-9A-F]{4}\b/g, '->').replace(/\bobj_[0-9A-F]{4}\b/g, 'obj');
  // Within a changed line a label or a target is not a change either.
  const code = dvmDiffHunks(A, B, key, context, t => /^(?:L|0x)[0-9A-F]{4}$/.test(t) ? t[0] : t);
  // The comparison looks past any one mark before a capital, a leading @
  // or quote or bracket that is shown but may be a table's offset byte.
  const tx = dvmDiffHunks(dvmScriptText(aData, resid), dvmScriptText(bData, resid), t => t.replace(/^[^A-Za-z0-9](?=["'\u201C]?[A-Z])/, ''), context);
  return { hunks: code.hunks, removed: code.removed, added: code.added,
           text: tx.hunks, textRemoved: tx.removed, textAdded: tx.added,
           aLines: A.length, bLines: B.length };
}

/* ---- the round trip ------------------------------------------------------
 * Re-emit the flat op sequence a tree came from. utilities/fold_check.mjs
 * compares this with dvmDisassemble's output for every function in the
 * archive: equal means the tree lost nothing and invented nothing, which is
 * the half of the proof that the frame-balance count does not cover.
 */
function dvmExpandForest(forest) {
  const out = [];
  const walk = nodes => {
    for (const n of nodes) {
      out.push([n.at, n.expect ? 1 : 0, n.mn, n.arg]);
      for (let i = 0; i < n.groups.length; i++) {
        walk(n.groups[i]);
        const c = n.close[i];
        if (c) out.push([c.at, -1, c.mn, c.arg]);
      }
    }
  };
  walk(forest);
  return out;
}

/* ===========================================================================
 * Structure recovery: the jumps as blocks.
 * ===========================================================================
 *
 * The folded view above leaves control flow exactly as the bytes have it --
 * `if (!(C)) goto L0094` and a label at 0x0094 -- because every line of it is a
 * local reorganisation of ops that are there, and three assertions in
 * utilities/fold_check.mjs hold it to that. This half is different in kind, and the
 * difference is the whole reason it is separate:
 *
 *   A MISREAD JUMP RENDERS A WRONG PROGRAM THAT LOOKS RIGHT.
 *
 * Nothing in the fold's assertions catches that. Every statement would still be
 * individually correct; only their nesting would lie, and a nesting that lies is
 * worse than a goto that does not, because a reader believes it.
 *
 * So the recovery is built around two rules.
 *
 * FIRST, IT STOPS RATHER THAN ASSUMES. Each pattern below is matched only
 * when the region it would build is closed -- nothing outside it jumps into its
 * middle, and nothing inside it leaves except to the one place control is meant
 * to continue. A jump that fits no pattern stays a `goto` with its label, which
 * is the honest rendering and is what the folded view already gives. A function
 * can come out wholly structured, partly, or not at all, and the header line
 * shows which.
 *
 * SECOND, THE CONTROL-FLOW GRAPH HAS TO SURVIVE IT. Every statement has
 * successors that the flat listing fixes: a conditional goes to its target and
 * to the statement after it, a `branch` only to its target, a `return` nowhere.
 * Re-derive that edge set from the NESTING -- an `if (C) { A }` means the
 * condition reaches the first statement of A and also the statement after the
 * block, the last statement of A reaches the statement after the block, and a
 * `while` sends its body's end back to the condition -- and the two sets must be
 * identical. Equal edge sets mean the recovery moved the braces and nothing
 * else. `utilities/structure_check.mjs` does that for every function in the
 * archive and has a control that swaps a branch target to prove it can fail.
 *
 * That is the analogue of the fold's re-expansion, one level up, and it is the
 * only reason this half is shippable at all.
 */

/* ---- text split where a jump lands in it ------------------------------------
 * The disassembler reads direct text as delvmod does -- any byte below 0x80 on
 * an empty expectation stack, until the first byte that is not -- and
 * delv_dasm_check.mjs checks it against that. But the compiler shares the tails
 * of strings: 0xE91 prints "You don't have enough money." on one path and `"` +
 * name + " doesn't have enough money." on the other, and both end by printing
 * `"*`, so the first path's `branch` lands two bytes from the end of the
 * second's text run. A label inside a run has no line, the goto that names it
 * stays a goto, and the block round it cannot close: 117 gotos on 24 September
 * 2026, the largest class left once jumps to a return were folded. So the fold
 * tier -- the folded, structured and Read views and their checks -- splits a
 * text run at every jump target inside it, into two runs of the same bytes,
 * which is exact: direct text is printed byte by byte and a run's boundary
 * means nothing to the machine. The raw listing retains delvmod's one run,
 * since that is what the oracle reads. `segStart` is the function's offset in
 * the resource, which is what the targets count from.
 */
function dvmSplitTextAtTargets(ops, segStart) {
  const targets = new Set();
  for (const o of ops) {
    const mn = o[2], arg = String(o[3] || '');
    let list = null;
    if (mn === 'then' || mn === 'conversation_response') { const m = /-> (0x[0-9A-F]+)\s*$/i.exec(arg); list = m ? [m[1]] : null; }
    else if (mn === 'branch') { const m = /^(0x[0-9A-F]+)/i.exec(dvmBareOperand(arg)); list = m ? [m[1]] : null; }
    else if (mn === 'cases') list = arg.match(/0x[0-9A-F]+/gi) || [];
    if (list) for (const t of list) targets.add(parseInt(t, 16) - segStart);
  }
  if (!targets.size) return ops;
  const out = [];
  for (const o of ops) {
    if (o[2] !== 'string(implicit)') { out.push(o); continue; }
    const text = JSON.parse(o[3]), at = o[0], end = at + text.length;
    const cuts = [...targets].filter(t => t > at && t < end).sort((a, b) => a - b);
    if (!cuts.length) { out.push(o); continue; }
    let from = at;
    for (const t of cuts.concat([end])) {
      out.push([from, o[1], 'string(implicit)', JSON.stringify(text.slice(from - at, t - at)), o[4], o[5]]);
      from = t;
    }
  }
  return out;
}
// The disassembly the fold tier works from: dvmDisassemble's, with the text
// runs a jump lands in split there.
function dvmDisassembleFolded(seg, st) {
  const r = dvmDisassemble(seg, 3);
  return { ops: dvmSplitTextAtTargets(r.ops, st), bad: r.bad };
}

/* The top-level statements of a function, in address order, each with what the
   listing gives as its successors. `abs` is the offset in the resource, which
   is the coordinate the branch targets use. */
function dvmStatementList(forest, segStart) {
  const out = [];
  for (const n of forest) {
    const abs = segStart + n.at;
    const targetOf = mn => {
      const c = n.close.find(c => c.mn === mn);
      const m = c && /0x[0-9A-F]+/i.exec(c.arg);
      return m ? parseInt(m[0], 16) : null;
    };
    let kind = 'plain', targets = [];
    if (n.mn === 'if' || n.mn === 'if_not') {
      const t = targetOf('then');
      if (t === null) kind = 'plain'; else { kind = 'cond'; targets = [t]; }
    } else if (n.mn === 'branch') {
      const m = /0x[0-9A-F]+/i.exec(dvmBareOperand(n.arg));
      if (m) { kind = 'jump'; targets = [parseInt(m[0], 16)]; }
    } else if (n.mn === 'switch') {
      const c = n.close.find(c => c.mn === 'cases');
      const list = c ? (c.arg.match(/0x[0-9A-F]+/gi) || []) : [];
      kind = 'switch'; targets = list.map(t => parseInt(t, 16));
    } else if (n.mn === 'return' || n.mn === 'exit') {
      kind = 'end';
    }
    out.push({ abs, node: n, kind, targets, negated: n.mn === 'if' });
  }
  return out;
}

/* The edge set the flat listing fixes. A `cond` and a `switch` fall through as
   well as branching; a `jump` only branches; an `end` goes nowhere. An edge off the
   end of the function is dropped and counted, since there is nothing to point
   at -- compiler output does not do it, and a function that does is left
   unstructured rather than explained. A switch marked `exhaustive` has every
   place it goes among its targets and does not fall through: the program's
   trees of compares made into switches (exePseudoBlocks), whose default is
   one of the targets. */
function dvmFlatEdges(stmts) {
  const edges = new Set();
  let offEnd = 0;
  for (let i = 0; i < stmts.length; i++) {
    const s = stmts[i];
    const next = (i + 1 < stmts.length) ? stmts[i + 1].abs : null;
    for (const t of s.targets) edges.add(s.abs + '>' + t);
    if (s.kind === 'end' || s.kind === 'jump' || s.exhaustive) continue;
    if (next === null) { offEnd++; continue; }
    edges.add(s.abs + '>' + next);
  }
  return { edges, offEnd };
}

/* Is [lo, hi) a region a block can be built from? Two conditions, and stopping
 * when either fails is the whole of what makes this half trustworthy:
 *
 *   nothing outside the range jumps into its MIDDLE -- an entry past `lo` means
 *   the range is not a block, it is part of something larger, and
 *
 *   nothing inside leaves except to one of `allowed`, which is the place control
 *   is meant to continue -- a jump out to anywhere else means the same thing.
 *
 * A fallthrough into the middle is impossible, the statements being in address
 * order. This is a top-level function rather than a closure inside the recovery
 * so that utilities/structure_check.mjs can replace it with one that answers
 * yes to everything: a recovery that cannot be caught claiming a region it has
 * no right to is not one anybody should trust.
 */
function dvmRegionClosed(stmts, index, lo, hi, allowed, sources) {
  if (hi <= lo) return false;
  /* `sources[j]` is every statement index that jumps to j, built once per
     function. Without it this walked the whole function for every candidate
     region, and the recovery did not finish on the archive at all. */
  for (let j = lo + 1; j < hi; j++) {
    const from = sources[j];
    if (!from) continue;
    for (const k of from) if (k < lo || k >= hi) return false;
  }
  const ok = new Set(allowed);
  for (let k = lo; k < hi; k++) {
    for (const t of stmts[k].targets) {
      if (ok.has(t)) continue;
      const j = index.get(t);
      if (j === undefined || j < lo || j >= hi) return false;
    }
  }
  return true;
}

/* ---- two tests, one condition --------------------------------------------
 * Two conditionals in a row that jump to the same place are one condition:
 *
 *     if_not A -> L0094               if (A && B) {
 *     if_not B -> L0094      -->          ...
 *     ...                             }
 *   L0094:
 *
 * which is what a compiler emits for `if (A && B)`, and also for `if (A) { if
 * (B) { ... } }`. The two are the same program, so the merged spelling costs
 * nothing when the nesting was already recoverable -- and where it was not, the
 * merged spelling is the only one that can express it: `if (A && B) { .. } else { .. }` shares its
 * else between both tests, which nested ifs cannot express, and a loop whose
 * test is two tests (`while (A && B)`) otherwise has its second test as a goto
 * out of its body. Measured on 22 September 2026: 212 such pairs, every one of
 * them two `if_not`s.
 *
 * Merged only when nothing else jumps to the second test. If something did, the
 * second test would be a separate place that control can reach without the
 * first, and one condition cannot be entered halfway. On the shipped archive no
 * pair fails that, so the guard is never exercised here and nothing here
 * demonstrates it working; it is kept because a hand-edited archive can hold
 * jumps Ambrosia's compiler never wrote.
 *
 * A pair of `if`s (jump when true) would merge the same way into `if (A || B)
 * goto L`; the archive has none, and a mixed pair is left alone rather than
 * spelt with a negation inside a conjunction.
 *
 * THE SPELLING. The VM also has `and` and `or` opcodes (0x5C, 0x5D; 245 uses in
 * the archive). They are not the same thing: an opcode consumes two values
 * already on the stack, so both sides were evaluated, where the jump pair never
 * evaluates B when A is false. So `&&` and `||` are kept for this, which is
 * what a reader of C-like text takes them to mean, and the opcodes are spelt
 * `and` and `or` (DVM_INFIX). They were both `&&` until 22 September 2026, and
 * only the brackets distinguished them.
 *
 * utilities/structure_check.mjs tests each merged condition against the flat
 * listing for every truth assignment of its parts, reading the text the listing
 * prints; the edge check sees the pair as one node.
 */
function dvmMergeConditions(stmts) {
  const jumpedTo = new Set();
  for (const s of stmts) for (const t of s.targets) jumpedTo.add(t);
  const list = [], merged = new Map();
  for (let i = 0; i < stmts.length; i++) {
    const s = stmts[i];
    const parts = [s];
    while (s.kind === 'cond' && s.targets.length === 1 && i + 1 < stmts.length) {
      const b = stmts[i + 1];
      if (b.kind !== 'cond' || b.targets.length !== 1 || b.targets[0] !== s.targets[0] ||
          b.negated !== s.negated || jumpedTo.has(b.abs)) break;
      parts.push(b);
      i++;
    }
    if (parts.length === 1) { list.push(s); continue; }
    for (const p of parts.slice(1)) merged.set(p.abs, s.abs);
    list.push({ abs: s.abs, node: s.node, kind: 'cond', targets: [s.targets[0]],
                negated: s.negated, parts });
  }
  return { list, merged };
}

/* ---- a jump to a return is that return -------------------------------------
 * The largest class of goto the first pass leaves (24 September 2026, the
 * census in the notes: about three in ten of every goto left, nearly all in
 * the conversations) is a plain `branch` to the function's shared `return`
 * or `exit`, each answer ending by jumping to it; and the next largest is the
 * if-block whose then-branch ends in that jump, which the region test cannot
 * close because the block leaves for the exit rather than its continuation.
 * A jump to a return IS that return: nothing runs between the jump and the
 * statement it lands on, and a return has no successor, so the jump can be
 * printed as the return's text (`exit`, `return 0`, `return Var00`) and
 * treated as an end. Folding it closes the blocks around it too.
 *
 * Folded only where the first pass left it as a goto, so every block the
 * first pass built stands as it was: an if-else's `goto Lend` is still
 * absorbed into its braces even when Lend is a return, and a jump a loop
 * would print as `break` is folded first and prints as the return, which
 * shows where control goes more directly than `break` does. The fold is
 * this function so that utilities/structure_check.mjs can replace it with
 * one that folds a jump onto a statement that is not a return: the check
 * reads the target off the ops for every folded statement, and that
 * control must fail it. `index` is the merged list's; `stmts` is the merged
 * list, and the result is its indices that hold such a jump. A jump to a
 * jump folded on an earlier pass counts, since that one is an end now, and
 * the recovery records the return at the end of the chain.
 */
function dvmEndJumps(stmts, index, left) {
  const out = [];
  for (const i of left) {
    const s = stmts[i];
    if (s.kind !== 'jump' || s.targets.length !== 1) continue;
    const j = index.get(s.targets[0]);
    if (j !== undefined && stmts[j].kind === 'end') out.push(i);
  }
  return out;
}

/* ---- the recovery --------------------------------------------------------
 * A recursive reduction over the statement list. `build(lo, hi, follow)` turns
 * statements [lo, hi) into a list of nodes, given that control continues at
 * `follow` when the range runs out. Every pattern checks that the region it
 * would claim is closed before claiming it.
 *
 * It runs over the list with its paired tests merged (above), and records which
 * statements were folded into another's condition in `merged`, because the
 * flat control-flow graph the check compares against has them as separate
 * nodes.
 */
function dvmRecoverStructure(flat) {
  const { list: stmts, merged } = dvmMergeConditions(flat);
  const index = new Map();
  for (let i = 0; i < stmts.length; i++) index.set(stmts[i].abs, i);
  let sources = [];
  const findSources = () => {
    sources = [];
    for (let i = 0; i < stmts.length; i++) {
      for (const t of stmts[i].targets) {
        const j = index.get(t);
        if (j === undefined) continue;
        (sources[j] || (sources[j] = [])).push(i);
      }
    }
  };
  findSources();
  let gotos = 0, structured = 0;
  const ended = new Map();
  /* The unconditional jumps the structure swallows: an if-else's `goto Lend` at
     the end of its then-branch, and a loop's `goto Lhead` at the end of its
     body. Each exists only to reach a place the braces now show, so it is not
     rendered -- and utilities/structure_check.mjs has to be informed, because
     the control-flow graph is legitimately one node shorter for each of them.
     A jump with one outgoing edge can be contracted out of a graph without
     changing what reaches what, which is why absorbing it is safe and why the
     check contracts rather than excuses. */
  const absorbed = new Set();

  const closed = (lo, hi, allowed) => dvmRegionClosed(stmts, index, lo, hi, allowed, sources);
  /* A jump may only be absorbed if nothing else jumps TO it. The check found
     this: 0x1804's function at +0x2 has `goto 0x57B` at 0x40F, and 0x57B is
     itself the `goto` closing a loop. Absorbing 0x57B left 0x40F pointing at a
     label that no longer existed -- a dangling `goto L057B` for a reader, and an
     edge to a node that is not in the tree for the graph. Not absorbing it
     leaves the label, which is the same rule as everywhere else here: when the
     structure cannot account for something, leave it as the bytes have it. */
  const absorbable = i => !sources[i] || sources[i].length === 0;
  /* Since 25 September 2026 a jump to the goto a block absorbs is allowed
     from INSIDE the block: the dice game's inner if-else ends its then-branch
     by jumping to the outer if-else's closing goto, and a loop body may jump
     to its closing goto, which is a `continue`. The absorbed goto exists
     only to reach the place the braces say, so a jump to it is a jump to
     that place, and `retarget` records it on the node (`goes`), which is what
     the renderers, the loop exits and the labels then read. A jump to it
     from outside the block is still rejected: that would enter the block at
     its end. */
  const absorbableFrom = (k, lo) => !sources[k] || sources[k].every(j => j >= lo && j < k);
  const retarget = (list, from, to) => {
    for (const nd of list) {
      if (nd.kind === 'stmt' && nd.stmt.targets.length === 1 && nd.stmt.targets[0] === from) nd.goes = to;
      for (const k of ['then', 'els', 'body']) if (nd[k]) retarget(nd[k], from, to);
    }
  };

  /* `loops` is every place the enclosing loops may be left for or gone
     round from -- a `break` or a `continue` -- which a block inside them may
     leave for as well as for its continuation (25 September 2026: `if
     (c) break` was rejected as a block that leaves for a third place, and
     printed as `if (!c) goto L; break; L:`). utilities/structure_check.mjs
     allows the same exits in its region test, through dvmBlocksOf. */
  function build(lo, hi, follow, loops) {
    loops = loops || [];
    const out = [];
    let i = lo;
    while (i < hi) {
      const s = stmts[i];
      const after = (i + 1 < stmts.length) ? stmts[i + 1].abs : follow;

      if (s.kind === 'cond' && s.targets.length === 1) {
        const tIdx = index.get(s.targets[0]);
        if (tIdx !== undefined) {

          // while (C) { body }:  Lhead: if_not C -> Lafter / body / goto Lhead
          if (tIdx > i + 1 && tIdx <= hi) {
            const last = stmts[tIdx - 1];
            if (last.kind === 'jump' && last.targets[0] === s.abs &&
                absorbableFrom(tIdx - 1, i + 1) &&
                closed(i + 1, tIdx - 1, [s.abs, s.targets[0], last.abs].concat(loops))) {
              const body = build(i + 1, tIdx - 1, s.abs, loops.concat([s.abs, s.targets[0]]));
              retarget(body, last.abs, s.abs);
              out.push({ kind: 'while', cond: s, body });
              absorbed.add(last.abs);
              structured += 2;
              i = tIdx; continue;
            }
          }

          // if (C) { then } else { else }:
          //   if_not C -> Lelse / then / goto Lend / Lelse: else / Lend:
          if (tIdx > i + 1 && tIdx <= hi) {
            const beforeElse = stmts[tIdx - 1];
            if (beforeElse.kind === 'jump') {
              /* A then-branch whose closing jump goes to where the block
                 around this if-else goes on (`follow`): the else runs to the
                 end of the range. C's `if (a) { if (b) x; else y; } else z`
                 compiles the inner then's jump straight to the end of the
                 whole thing (DrawInventoryIcon, 15 November 2026), past
                 `hi`, and the if-else below does not see it. */
              let endIdx = index.get(beforeElse.targets[0]);
              if (follow !== null && beforeElse.targets[0] === follow && endIdx !== undefined && endIdx > hi && tIdx < hi) endIdx = hi;
              // A then-branch that is only the goto is an if-else with an
              // empty then, which is `if (!C) { else }`: the renderers print
              // the condition in its taken sense over the else alone.
              const lend = beforeElse.targets[0], emptyThen = tIdx - 1 === i + 1;
              // An else that is empty -- the then-branch's closing goto lands
              // on the statement the test jumps to -- is a plain if whose last
              // statement is a jump to its continuation, absorbed like an
              // if-else's (0xEAB's "around two hundred paces").
              if (endIdx !== undefined && endIdx === tIdx && tIdx - 1 > i + 1 &&
                  absorbableFrom(tIdx - 1, i + 1) &&
                  closed(i + 1, tIdx - 1, [lend, beforeElse.abs].concat(loops))) {
                const then = build(i + 1, tIdx - 1, lend, loops);
                retarget(then, beforeElse.abs, lend);
                out.push({ kind: 'if', cond: s, then });
                absorbed.add(beforeElse.abs);
                structured += 2;
                i = endIdx; continue;
              }
              if (endIdx !== undefined && endIdx >= tIdx && endIdx <= hi &&
                  absorbableFrom(tIdx - 1, i + 1) &&
                  (emptyThen || closed(i + 1, tIdx - 1, [lend, beforeElse.abs].concat(loops))) &&
                  closed(tIdx, endIdx, [lend].concat(loops))) {
                const then = emptyThen ? [] : build(i + 1, tIdx - 1, lend, loops);
                retarget(then, beforeElse.abs, lend);
                out.push({ kind: 'ifelse', cond: s, then, els: build(tIdx, endIdx, lend, loops) });
                absorbed.add(beforeElse.abs);
                structured += 2;
                i = endIdx; continue;
              }
            }
          }

          // if (C) { }: a test that jumps to the very next statement, which
          // the compiler emits for a body that came to nothing (0x1428's
          // GetMessage). The test is still run, so it is printed as an if
          // with nothing in it rather than dropped.
          if (tIdx === i + 1) {
            out.push({ kind: 'if', cond: s, then: [] });
            structured++;
            i = tIdx; continue;
          }
          /* if (C) { rest }: a test that jumps to where the block it is in
             goes on (`follow`), past the block's last statement. C's
             `if (a) { x; if (b) { y } } else { z }` compiles the inner test
             to jump straight to the end of the whole if-else, where the
             then-branch's closing jump goes too, and the test above (target
             at or before `hi`) does not see it, since the target is outside
             the range. AdvanceDisplacementFilters had one (15 November 2026,
             the handoff's `grimoire/listing-hl26zm`). */
          if (follow !== null && s.targets[0] === follow && tIdx > hi && i + 1 < hi &&
              closed(i + 1, hi, [follow].concat(loops))) {
            out.push({ kind: 'if', cond: s, then: build(i + 1, hi, follow, loops) });
            structured++;
            i = hi; continue;
          }
          // if (C) { then }:  if_not C -> Lafter / then / Lafter:
          if (tIdx > i + 1 && tIdx <= hi && closed(i + 1, tIdx, [s.targets[0]].concat(loops))) {
            out.push({ kind: 'if', cond: s, then: build(i + 1, tIdx, s.targets[0], loops) });
            structured++;
            i = tIdx; continue;
          }

          // do { body } while (C):  Lhead: body / if C -> Lhead. The body
          // may leave for the statement after the test, a `break`, as the
          // loop below may (15 November 2026).
          if (tIdx < i && tIdx >= lo && closed(tIdx, i, [s.abs, s.targets[0]].concat(i + 1 < stmts.length ? [stmts[i + 1].abs] : []))) {
            /* The body is what has just been emitted for [tIdx, i). Take those
               nodes back off `out` rather than building them again: building
               twice is what made this not finish, and it also risked counting
               the same block twice. */
            const body = dvmTakeBack(out, stmts[tIdx].abs);
            if (body) {
              out.push({ kind: 'dowhile', cond: s, body });
              structured++;
              i = i + 1; continue;
            }
          }
        }
      }

      /* loop { body }:  Lhead: body / goto Lhead, with no condition at all.
         The body may leave for the statement after the closing goto, which
         dvmLoopExits prints as `break` (15 November 2026, the handoff's
         `grimoire/listing-hl26zm`): GetTileName reads a table with
         `L: ...; if (c) goto out; ...; goto L; out:`, and with the jump to
         `out` counted as leaving the region, the region test failed and
         the loop printed as two gotos. `while` allows its exit the same
         way. */
      if (s.kind === 'jump' && s.targets.length === 1) {
        const tIdx = index.get(s.targets[0]);
        const exit = i + 1 < stmts.length ? [stmts[i + 1].abs] : [];
        if (tIdx !== undefined && tIdx <= i && tIdx >= lo &&
            absorbableFrom(i, tIdx) && closed(tIdx, i + 1, [s.abs].concat(exit))) {
          const body = dvmTakeBack(out, stmts[tIdx].abs);
          if (body) {
            retarget(body, s.abs, s.targets[0]);
            out.push({ kind: 'loop', body });
            absorbed.add(s.abs);
            structured++;
            i = i + 1; continue;
          }
        }
      }

      if (s.targets.length) gotos++;
      out.push({ kind: 'stmt', stmt: s });
      i++;
    }
    return out;
  }

  let tree = build(0, stmts.length, null);
  /* Then the jumps to a return the pass left as gotos, folded (dvmEndJumps),
     and the pass run again over the list with them as ends: the blocks it
     built stand, since their jumps were absorbed rather than left, and the
     regions those gotos kept open can close now. Once is enough in
     principle -- no fold makes a new jump -- and the loop is bounded in
     case. */
  for (let pass = 0; pass < 3; pass++) {
    const left = [];
    (function collect(list) {
      for (const n of list) {
        if (n.kind === 'stmt' && n.stmt.kind === 'jump') left.push(index.get(n.stmt.abs));
        for (const k of ['then', 'els', 'body']) if (n[k]) collect(n[k]);
      }
    })(tree);
    const fold = dvmEndJumps(stmts, index, left);
    if (!fold.length) break;
    for (const i of fold) {
      // A jump to a jump already folded lands on the return that one goes
      // to: `ended` records the return, and the check follows the chain.
      const s = stmts[i], t = stmts[index.get(s.targets[0])], end = t.ended || t.abs;
      ended.set(s.abs, end);
      stmts[i] = { abs: s.abs, node: t.node, kind: 'end', targets: [], negated: false, ended: end, jump: s };
    }
    findSources();
    gotos = 0; structured = 0; absorbed.clear();
    tree = build(0, stmts.length, null);
  }
  return { tree, gotos, structured, absorbed, merged, ended };
}

/* Take the trailing nodes of `out` that start at or after `abs`, in order, for
 * a backward jump to claim as its body. Returns null when they do not line up
 * with a node boundary -- which means the loop's head is in the middle of a
 * block already built, and a region that cannot be taken cleanly is one to
 * leave alone.
 */
function dvmTakeBack(out, abs) {
  let i = out.length;
  while (i > 0) {
    const f = dvmFirstAbs(out[i - 1]);
    if (f === null || f < abs) break;
    i--;
  }
  if (i >= out.length) return null;                 // nothing to take
  if (dvmFirstAbs(out[i]) !== abs) return null;     // the head is not a boundary
  return out.splice(i, out.length - i);
}

/* The first statement offset a node reaches, which is what an edge into it
   points at. */
function dvmFirstAbs(node) {
  switch (node.kind) {
    case 'stmt': return node.stmt.abs;
    case 'if': case 'ifelse': case 'while': return node.cond.abs;
    case 'dowhile': case 'loop':
      return node.body.length ? dvmFirstAbs(node.body[0]) : null;
    default: return null;
  }
}

/* The edge set the NESTING implies. Compared with dvmFlatEdges over every
   function by utilities/structure_check.mjs; equal means the braces moved and
   nothing else did. */
function dvmStructureEdges(tree, follow) {
  const edges = new Set();
  const walk = (list, cont) => {
    for (let i = 0; i < list.length; i++) {
      const n = list[i];
      const after = (i + 1 < list.length) ? dvmFirstAbs(list[i + 1]) : cont;
      switch (n.kind) {
        case 'stmt': {
          const s = n.stmt;
          for (const t of s.targets) edges.add(s.abs + '>' + (n.goes !== undefined ? n.goes : t));
          if (s.kind !== 'end' && s.kind !== 'jump' && !s.exhaustive && after !== null)
            edges.add(s.abs + '>' + after);
          break;
        }
        case 'if': {
          const head = n.then.length ? dvmFirstAbs(n.then[0]) : after;
          if (head !== null) edges.add(n.cond.abs + '>' + head);
          if (after !== null) edges.add(n.cond.abs + '>' + after);
          walk(n.then, after);
          break;
        }
        case 'ifelse': {
          const a = n.then.length ? dvmFirstAbs(n.then[0]) : after;
          const b = n.els.length ? dvmFirstAbs(n.els[0]) : after;
          if (a !== null) edges.add(n.cond.abs + '>' + a);
          if (b !== null) edges.add(n.cond.abs + '>' + b);
          walk(n.then, after); walk(n.els, after);
          break;
        }
        case 'while': {
          const head = n.body.length ? dvmFirstAbs(n.body[0]) : n.cond.abs;
          edges.add(n.cond.abs + '>' + head);
          if (after !== null) edges.add(n.cond.abs + '>' + after);
          walk(n.body, n.cond.abs);
          break;
        }
        case 'dowhile': {
          const head = n.body.length ? dvmFirstAbs(n.body[0]) : n.cond.abs;
          edges.add(n.cond.abs + '>' + head);
          if (after !== null) edges.add(n.cond.abs + '>' + after);
          walk(n.body, n.cond.abs);
          break;
        }
        case 'loop': {
          const head = n.body.length ? dvmFirstAbs(n.body[0]) : null;
          walk(n.body, head);
          break;
        }
      }
    }
  };
  walk(tree, follow);
  return edges;
}

/* A conditional's expression, in the polarity the reader needs. `if_not C -> T`
 * jumps when C is false, so the statements it falls through to run when C is
 * TRUE -- which is the `if (C)` a reader wants. `if C -> T` is the other way
 * round, and its fallthrough block is `if (!(C))`. A backward jump needs the
 * opposite of both, since a loop repeats when the jump IS taken.
 *
 * A merged condition (dvmMergeConditions) joins its parts: two `if_not`s fall
 * through when both are true, so `A && B`, and jump when that fails; two `if`s
 * jump when either is true, so `A || B`. `ctx.leaf`, when given, spells a part
 * -- utilities/structure_check.mjs names each one `c0`, `c1`, ... and evaluates
 * the result, which is how the joined text is held to the flat listing.
 */
function dvmCondJoined(s, ctx) {
  const leaf = p => (ctx && ctx.leaf) ? ctx.leaf(p) : dvmFoldFrame(p.node.groups[0] || [], ctx);
  if (!s.parts) return leaf(s);
  return s.parts.map(p => dvmCondOperand(leaf(p))).join(s.negated ? ' || ' : ' && ');
}
function dvmCondFallthrough(s, ctx) {
  const e = dvmCondJoined(s, ctx);
  return s.negated ? '!(' + e + ')' : e;
}
function dvmCondTaken(s, ctx) {
  const e = dvmCondJoined(s, ctx);
  return s.negated ? e : '!(' + e + ')';
}
/* A part of a joined condition, bracketed when it has a space outside every
   bracket: `Arg01 has MeleeWeapon && Var00` reads either way, and
   `(Arg01 has MeleeWeapon) && Var00` reads one. A call, a comparison (the fold
   brackets every infix operator) and a negation are already one piece. */
function dvmCondOperand(e) {
  let depth = 0;
  for (const c of e) {
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ' ' && depth === 0) return '(' + e + ')';
  }
  return e;
}

/* ---- for-each, break and continue ------------------------------------------
 * The engine's iterators are one syscall called three ways, and the compiler
 * lays a loop over one out the same way every time:
 *
 *     Var01 = EquipmentIterator(&Var02, 0, Arg01)     the first item
 *     while (!(EquipmentIterator(&Var02, 1))) {        not yet finished
 *         ...
 *         Var01 = EquipmentIterator(&Var02, 2)         the next item
 *     }
 *
 * which is `for Var01 in EquipmentIterator(Arg01) { ... }`. 152 loops in the
 * archive, measured on 22 September 2026, and every one recovers as a `while`
 * with its start just before it and its step last in its body -- so this is a
 * way of printing a recovered `while`, not a new pattern for the recovery, and
 * the tree the structure check compares is the same tree either way.
 *
 * The state word (`&Var02`, delvmod's `&Var1`) is not printed on the `for`
 * line: it is the iterator's bookkeeping, in the slot after the loop variable,
 * and the raw and folded listings still show it. The iterator retains its name
 * as the listing gives it rather than losing the `Iterator`, so it can be
 * searched for.
 *
 * The step moves to the loop's closing brace, which has its offset in the
 * gutter so that a ring on the step lands on the brace rather than on the
 * statement before it; the `for` line has the start's, and the test, between
 * the two, rings the `for` line.
 *
 * What makes it safe to print, beyond the three calls matching on the name, the
 * state word and the loop variable:
 *
 *   nothing jumps to the TEST except the loop's back edge, which the
 *   recovery absorbed -- in a `for` there is nowhere to jump that runs the test
 *   without the step, and
 *
 *   every goto to the STEP can be printed without a label: a `continue` of
 *   this loop, or a `break` out of a loop nested in it whose exit is the step.
 *   Four jumps in three functions (0xEA3, 0xEB7, 0x1827) are the second kind,
 *   an inner loop left for the outer one's step, and read as the `break` they
 *   are. A goto to the step that is neither would leave the loop a `while`;
 *   the archive has none.
 *
 * `continue` and `break` are printed for every kind of loop, and only for a
 * jump whose innermost enclosing loop is the one it continues or leaves -- the
 * loop a reader would take it to mean. A jump from an inner loop to an outer
 * one's step or exit stays a goto. utilities/structure_check.mjs reads each
 * `break` and `continue` in the printed text, finds its loop by the braces as a
 * reader would, and checks the flat statement's target against that loop's step
 * or exit.
 */

/* The three calls, read off the ops rather than the text. Returns what the
   `for` line needs, or null. `prev` is the node before the `while`. */
function dvmForEach(prev, w, ctxIn) {
  // A separate list of notes, since this folds before anything is printed;
  // the `for` line reads them when it is.
  const ctx = Object.assign({}, ctxIn, { notes: [] });
  if (!prev || prev.kind !== 'stmt' || w.kind !== 'while' || !w.body.length) return null;
  const last = w.body[w.body.length - 1];
  if (last.kind !== 'stmt' || last.stmt.parts || w.cond.parts || w.cond.node.mn !== 'if') return null;
  // `Var = Name(args)` with Name an iterator syscall; the values its frame
  // folds to, which are exactly the arguments the folded listing prints.
  const call = n => {
    const g = n.groups[0] || [];
    if (g.length !== 1 || !/^sys \w*Iterator$/.test(g[0].mn) || g[0].expect !== 1) return null;
    return { name: g[0].mn.slice(4), vals: dvmReduceFrame(g[0].groups[0] || [], ctx) };
  };
  const setOf = n => (n.mn === 'set_local' && /^0x[0-9A-F]+$/i.test(dvmBareOperand(n.arg)) &&
                      parseInt(dvmBareOperand(n.arg), 16) < 0x30) ? dvmBareOperand(n.arg) : null;
  const slot = setOf(prev.stmt.node);
  if (slot === null || setOf(last.stmt.node) !== slot) return null;
  const start = call(prev.stmt.node), test = w.cond.node.groups[0] && w.cond.node.groups[0].length === 1 &&
    /^sys /.test(w.cond.node.groups[0][0].mn) ? { name: w.cond.node.groups[0][0].mn.slice(4),
    vals: dvmReduceFrame(w.cond.node.groups[0][0].groups[0] || [], ctx) } : null, step = call(last.stmt.node);
  if (!start || !test || !step || start.name !== test.name || step.name !== start.name) return null;
  const state = start.vals[0];
  if (!/^&Var\w+$/.test(state || '') || start.vals[1] !== '0') return null;
  if (test.vals.length !== 2 || test.vals[0] !== state || test.vals[1] !== '1') return null;
  if (step.vals.length !== 2 || step.vals[0] !== state || step.vals[1] !== '2') return null;
  return { start: prev.stmt, step: last.stmt, name: start.name, args: start.vals.slice(2), notes: ctx.notes,
           variable: 'Var' + parseInt(slot, 16).toString(16).toUpperCase().padStart(2, '0') };
}

/* Which `while`s print as `for`, and which jumps print as `break` or
   `continue`. `fors` maps a while node to its dvmForEach reading; `exits` maps a
   statement object to the word it prints instead of `goto`. */
function dvmLoopExits(tree, ctx) {
  const fors = new Map();
  let exits = new Map();
  const jumps = [];
  (function collect(list) {
    for (const n of list) {
      if (n.kind === 'stmt' && n.stmt.targets.length) jumps.push(n.stmt);
      for (const k of ['then', 'els', 'body']) if (n[k]) collect(n[k]);
    }
  })(tree);
  (function findFors(list) {
    for (let i = 0; i < list.length; i++) {
      const n = list[i];
      if (n.kind === 'while') {
        const f = dvmForEach(list[i - 1], n, ctx);
        if (f && !jumps.some(s => s.targets.includes(n.cond.abs))) fors.set(n, f);
      }
      for (const k of ['then', 'els', 'body']) if (n[k]) findFors(n[k]);
    }
  })(tree);
  // Where each loop continues and where it is left.
  const mark = (list, cont) => {
    for (let i = 0; i < list.length; i++) {
      const n = list[i];
      const after = (i + 1 < list.length) ? dvmFirstAbs(list[i + 1]) : cont;
      let at = null;
      if (n.kind === 'while') at = { cont: fors.has(n) ? fors.get(n).step.abs : n.cond.abs, exit: n.cond.targets[0] };
      else if (n.kind === 'dowhile') at = { cont: n.cond.abs, exit: after };
      else if (n.kind === 'loop') at = { cont: n.body.length ? dvmFirstAbs(n.body[0]) : null, exit: after };
      if (at) {
        (function direct(l) {
          for (const x of l) {
            if (x.kind === 'stmt' && x.stmt.targets.length === 1 && (x.stmt.kind === 'jump' || x.stmt.kind === 'cond')) {
              const t = x.goes !== undefined ? x.goes : x.stmt.targets[0];
              if (t === at.exit && at.exit !== null) exits.set(x.stmt, 'break');
              else if (t === at.cont && at.cont !== null) exits.set(x.stmt, 'continue');
            }
            // A nested loop's statements are in it, not in this one.
            if (x.kind === 'if' || x.kind === 'ifelse') { direct(x.then); if (x.els) direct(x.els); }
          }
        })(n.body);
      }
      const inner = n.kind === 'while' || n.kind === 'dowhile' ? n.cond.abs
                  : n.kind === 'loop' ? (n.body.length ? dvmFirstAbs(n.body[0]) : null) : after;
      for (const k of ['then', 'els', 'body']) if (n[k]) mark(n[k], inner);
    }
  };
  /* A `for` stands only if every jump to its step is printed as a `continue`
     of it or a `break` out of a loop nested in it that ends on the step; a
     jump left as a goto would need a label on the step, which has no line
     to itself. Dropping one `for` changes where that loop continues, so mark
     again until nothing is dropped. */
  for (;;) {
    exits = new Map();
    mark(tree, null);
    let dropped = false;
    for (const [w, f] of fors)
      if (jumps.some(s => s.targets.includes(f.step.abs) && !exits.has(s))) { fors.delete(w); dropped = true; }
    if (!dropped) break;
  }
  return { fors, exits };
}

/* Which offsets a goto still points at once the structure is recovered, so a
   label is printed only where one is needed. A jump printed as `break` or
   `continue` needs none. */
function dvmRemainingLabels(tree, exits) {
  const out = new Set();
  const walk = list => {
    for (const n of list) {
      if (n.kind === 'stmt' && !(exits && exits.has(n.stmt))) { for (const t of n.stmt.targets) out.add(n.goes !== undefined ? n.goes : t); }
      for (const k of ['then', 'els', 'body']) if (n[k]) walk(n[k]);
    }
  };
  walk(tree);
  return out;
}

/* The listing, from the recovered tree. `loops` is dvmLoopExits' reading.
 *
 * A label goes on the line of whatever node begins at its offset. Until
 * 22 September 2026 only a plain statement took one, so a goto into the head
 * of an `if` or a `while` named a label that was printed nowhere -- 94 of
 * them across the archive. (Another 116 aim inside a run of text, where no
 * statement starts, and have no line a label could go on; that is the
 * disassembler's question.) A `do` and a `loop` have no line to themselves at
 * their first offset, so theirs is left to the first node of the body, which
 * does.
 *
 * Every closing brace sits under the keyword it closes. It sat two columns
 * left of it until the `for` loop's brace needed the step's offset in the
 * gutter, and a brace with a gutter cannot be further left than the text.
 */
function dvmRenderStructured(tree, ctx, labels, indent, lines, loops) {
  const pad = '    '.repeat(indent);
  const hex4 = v => v.toString(16).toUpperCase().padStart(4, '0');
  // A line reads the notes its text gathered as it folded (dvmFoldNote).
  const line = (at, text) => {
    const notes = ctx.notes ? ctx.notes.splice(0) : [];
    lines.push('    ' + (at === null ? '    ' : hex4(at)) + pad + '  ' + text + (notes.length ? '   // ' + notes.join('; ') : ''));
  };
  const label = at => { if (at !== null && labels.has(at)) lines.push('  ' + ctx.label('0x' + hex4(at)) + ':'); };
  const fors = loops ? loops.fors : new Map(), exits = loops ? loops.exits : new Map();
  const skip = new Set();
  for (const f of fors.values()) skip.add(f.start);
  for (const n of tree) {
    if (n.kind === 'stmt' && skip.has(n.stmt)) continue;
    const f = n.kind === 'while' ? fors.get(n) : null;
    if (f) label(f.start.abs);
    else if (n.kind !== 'dowhile' && n.kind !== 'loop') label(dvmFirstAbs(n));
    switch (n.kind) {
      case 'stmt': {
        const s = n.stmt, word = exits.get(s);
        const go = word || (s.targets.length === 1 ? 'goto ' + ctx.label('0x' + hex4(n.goes !== undefined ? n.goes : s.targets[0])) : null);
        if (s.kind === 'cond' && go && (word || s.parts)) line(s.abs, 'if (' + dvmCondTaken(s, ctx) + ') ' + go);
        else if (s.kind === 'jump' && (word || n.goes !== undefined)) line(s.abs, word || go);
        else line(s.abs, dvmFoldStatement(s.node, ctx));
        break;
      }
      case 'if':
        line(n.cond.abs, 'if (' + dvmCondFallthrough(n.cond, ctx) + ') {');
        dvmRenderStructured(n.then, ctx, labels, indent + 1, lines, loops);
        line(null, '}');
        break;
      case 'ifelse':
        if (!n.then.length) {
          line(n.cond.abs, 'if (' + dvmCondTaken(n.cond, ctx) + ') {');
          dvmRenderStructured(n.els, ctx, labels, indent + 1, lines, loops);
          line(null, '}');
          break;
        }
        line(n.cond.abs, 'if (' + dvmCondFallthrough(n.cond, ctx) + ') {');
        dvmRenderStructured(n.then, ctx, labels, indent + 1, lines, loops);
        line(null, '} else {');
        dvmRenderStructured(n.els, ctx, labels, indent + 1, lines, loops);
        line(null, '}');
        break;
      case 'while':
        if (f) {
          if (ctx.notes) for (const t of f.notes || []) dvmFoldNote(ctx, t);
          line(f.start.abs, 'for ' + f.variable + ' in ' + f.name + '(' + f.args.join(', ') + ') {');
          dvmRenderStructured(n.body.slice(0, -1), ctx, labels, indent + 1, lines, loops);
          line(f.step.abs, '}');
        } else {
          line(n.cond.abs, 'while (' + dvmCondFallthrough(n.cond, ctx) + ') {');
          dvmRenderStructured(n.body, ctx, labels, indent + 1, lines, loops);
          line(null, '}');
        }
        break;
      case 'dowhile':
        line(null, 'do {');
        dvmRenderStructured(n.body, ctx, labels, indent + 1, lines, loops);
        line(n.cond.abs, '} while (' + dvmCondTaken(n.cond, ctx) + ')');
        break;
      case 'loop':
        line(null, 'loop {');
        dvmRenderStructured(n.body, ctx, labels, indent + 1, lines, loops);
        line(null, '}');
        break;
    }
  }
}

/* The third state of the script view's toggle. Same decode and same fold as
   dvmFoldRender; the difference is that the jumps become blocks where a block
   can be proven, and stay gotos where one cannot. The header line shows how many
   of each, because a reader is entitled to know whether they are looking at
   recovered structure or at the same gotos with extra indentation. */
function dvmStructureRender(arc, b, resid, out) {
  dvmContextResid = (typeof resid === 'number') ? resid : null;
  const objs = dvmExtents(b, resid);
  const slots = dvmSlotNames(b, resid);
  const lines = [];
  const hex4 = v => v.toString(16).padStart(4, '0').toUpperCase();
  const str = seg => decodeMacRoman(seg.filter(c => c));
  let whole = 0, partial = 0, plain = 0;
  /* Where each `break` and `continue` goes, by the offset in its gutter, for a
     caller that makes them links (`out.exits`, read by listingJumps). The text
     cannot show it: the words have no label, which is the point of them. A
     target that is a jump the braces absorbed is followed to where that jump
     goes, since the absorbed jump has no line to ring. */
  const exitsAt = new Map();
  for (const [st, en, kind] of objs) {
    const seg = b.subarray(st, Math.min(en, b.length));
    if (!seg.length) continue;
    const name = slots.get(st) || (st === 0 && kind === 'function' ? dvmFoldResourceName(resid) : null) || ('obj_' + hex4(st));
    if (kind !== 'function') {
      if (kind === 'array') {
        const v = dvmArrayContents(seg);
        lines.push('', name + ' = ' + (v ? '[' + v.join(', ') + ']' : '<array>'));
      } else if (kind === 'table') lines.push('', name + ' = <table>');
      else if (dvmIsProse(seg) || dvmIsIdentifier(seg)) lines.push('', name + ' = ' + JSON.stringify(str(seg)));
      else lines.push('', name + ' = <' + seg.length + ' bytes>');
      continue;
    }
    const ph = dvmProseHead(seg.subarray(3));
    if (ph && ph.bare) { lines.push('', name + ' = ' + JSON.stringify(str(ph.head))); continue; }
    const r = dvmDisassembleFolded(seg, st);
    const ctx = { label: t => 'L' + String(t).replace(/^0x/i, '').toUpperCase().padStart(4, '0'), arc, resid, notes: [] };
    const args = [];
    for (let i = 0; i < seg[1]; i++) args.push('Arg' + i.toString(16).padStart(2, '0').toUpperCase());
    const locals = seg[2] ? '   // ' + seg[2] + ' local' + (seg[2] === 1 ? '' : 's') : '';
    lines.push('', 'function ' + name + '(' + args.join(', ') + ') {' + locals);
    const forest = dvmForest(r.ops);
    const stmts = dvmStatementList(forest, st);
    const rec = dvmRecoverStructure(stmts);
    const loops = dvmLoopExits(rec.tree, ctx);
    const labels = dvmRemainingLabels(rec.tree, loops.exits);
    dvmRenderStructured(rec.tree, ctx, labels, 0, lines, loops);
    lines.push('}');
    const jumpOf = new Map(stmts.filter(s => rec.absorbed.has(s.abs)).map(s => [s.abs, s.targets[0]]));
    for (const s of loops.exits.keys()) {
      let t = s.targets[0];
      for (let k = 0; jumpOf.has(t) && k < 8; k++) t = jumpOf.get(t);
      exitsAt.set(s.abs, t);
    }
    // A jump printed as `break` or `continue` is structure, not a goto.
    const left = rec.gotos - loops.exits.size;
    if (r.bad) lines.push('// ^ decoder desynced (' + r.bad + ' unrecognized bytes) - unreliable');
    else if (!stmts.some(s => s.targets.length)) plain++;
    else if (left) { lines.push('// ^ ' + left + ' jump(s) fit no block and stay as goto'); partial++; }
    else whole++;
  }
  const cls = dvmClassName(resid);
  const sym = resourceSymbol(resid);
  if (sym) lines.unshift('// name: ' + sym);
  if (out) out.exits = exitsAt;
  lines.unshift('// ' + whole + ' function(s) fully structured, ' + partial +
                ' with jumps left over, ' + plain + ' with no jumps at all');
  if (cls) lines.unshift('// class: ' + cls + ' (resource 0x' + resid.toString(16).toUpperCase() + ')');
  return lines.join('\n');
}

/* Every block in a recovered tree, with the statement control reaches when the
 * block ends. utilities/structure_check.mjs walks these to re-derive, from the
 * tree alone, that each is a region with one way in and one way out -- the
 * property dvmRegionClosed enforces while building, and which has to be checked
 * from the outside or the check only compares the recovery
 * with itself.
 */
function dvmBlocksOf(tree, follow) {
  const out = [];
  // `loops`: the enclosing loops' exits, which any block inside them may
  // be left for (a break, a continue) as well as for its continuation.
  const walk = (list, cont, loops) => {
    loops = loops || [];
    for (let i = 0; i < list.length; i++) {
      const n = list[i];
      const after = (i + 1 < list.length) ? dvmFirstAbs(list[i + 1]) : cont;
      /* `exits` is every place a block may legitimately be left for. An if or
         else block has one: the statement after it. A LOOP body has two, and the
         second is a break -- a jump straight out to the statement after the loop,
         which real code here does (20 while bodies in the archive) and which is
         rendered as the `goto` it is. Two named exits is still a region; a jump
         to a third place is not, and that is what the check is for. */
      switch (n.kind) {
        case 'if':
          out.push({ kind: 'if', body: n.then, exits: [after].concat(loops) });
          walk(n.then, after, loops);
          break;
        case 'ifelse':
          out.push({ kind: 'if', body: n.then, exits: [after].concat(loops) });
          out.push({ kind: 'else', body: n.els, exits: [after].concat(loops) });
          walk(n.then, after, loops); walk(n.els, after, loops);
          break;
        case 'while':
          out.push({ kind: 'while', body: n.body, exits: [n.cond.abs, after].concat(loops) });
          walk(n.body, n.cond.abs, loops.concat([n.cond.abs, after]));
          break;
        case 'dowhile':
          out.push({ kind: 'do', body: n.body, exits: [n.cond.abs, after].concat(loops) });
          walk(n.body, n.cond.abs, loops.concat([n.cond.abs, after]));
          break;
        case 'loop': {
          const head = n.body.length ? dvmFirstAbs(n.body[0]) : null;
          out.push({ kind: 'loop', body: n.body, exits: [head, after].concat(loops) });
          walk(n.body, head, loops.concat([head, after]));
          break;
        }
      }
    }
  };
  walk(tree, follow, []);
  return out;
}

/* ---- the code read as sentences ---------------------------------------------
 * The maintainer's "functions read in full" (23 September 2026): each part of
 * a function as a plain sentence, derived from the code wherever it can be.
 * This walks the same recovered tree the structured listing prints
 * (dvmRecoverStructure, dvmLoopExits) and puts each statement into words, with
 * the conditions as clauses and the blocks nested under them.
 *
 * NO VOCABULARY IS TYPED IN. A call's words are its name taken apart --
 * PlaySound is "play sound", ClearFlag "clear flag", a field talk_balloon
 * "talk balloon" -- so what a sentence states a call does is exactly what the
 * name means and no more; the names are delvmod's symbols, the one outside
 * source the listings already use, and the file-derived notes the fold makes
 * (a sound's id, a zoneport's zone, a To Do line, a prop type's name) come
 * along in brackets. The only words this adds are the language's: if,
 * otherwise, for each, repeat, set, print, return, and the comparisons.
 * Unknowns stay numbers, as in the listings: a flag with no name in the
 * program is its number.
 *
 * A conversation's function is its answers, which the Text view lays out
 * whole; here it is one line with the number of keywords it answers.
 *
 * The say switch is `ctx.say`: dvmFoldValue, dvmFoldOperator and dvmFoldCall
 * hand over to the functions below when it is set, so a value is read
 * through the same walk as the listing and cannot differ from it about
 * what is inside what. utilities/read_check.mjs checks every call and
 * condition of every function to its sentences.
 */
function dvmProseName(name) {
  return String(name || '').replace(/_/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(' ').map(w => /^[A-Z]{2,}$/.test(w) ? w : w.toLowerCase()).join(' ').trim();
}
const DVM_PROSE_INFIX = { '==': 'is', '!=': 'is not', '<': 'is less than', '>': 'is more than',
  '<=': 'is at most', '>=': 'is at least', 'and': 'and', 'or': 'or' };
function dvmProseOperator(n, args, ctx) {
  const infix = DVM_INFIX[n.op];
  if (infix) {
    /* A bit test reads as the bit: `X & 64` is "X has bit 6", `X & (1 << n)`
       "X has bit n" -- the numbering SetCharacterFlag and the other setters
       use -- and such a test compared with 0 is the test itself. */
    if (infix === '&') {
      const m = /^\(1 << (\w+)\)$/.exec(args[1]), v = /^\d+$/.test(args[1]) ? +args[1] : 0;
      // A bit of the bit flags the program names is written with its word.
      const bw = b => /bit flags$/.test(args[0]) && dvmBitFlagName(+b) ? ' (' + dvmBitFlagName(+b) + ')' : '';
      if (m) { dvmProseBitNote(ctx, args[0], m[1]); return args[0] + ' has bit ' + m[1] + bw(m[1]); }
      const k = /^~\(1 << (\w+)\)$/.exec(args[1]);
      if (k) return args[0] + ' without bit ' + k[1];
      if (v && (v & (v - 1)) === 0) { dvmProseBitNote(ctx, args[0], String(Math.log2(v))); return args[0] + ' has bit ' + Math.log2(v) + bw(Math.log2(v)); }
    }
    if (infix === '|') { const m = /^\(1 << (\w+)\)$/.exec(args[1]); if (m) return args[0] + ' with bit ' + m[1]; }
    if ((infix === '!=' || infix === '==') && args[1] === '0' && / has bit \w+(?: \(\w+\))?$/.test(args[0]))
      return infix === '!=' ? args[0] : args[0].replace(/ has bit /, ' does not have bit ');
    if (infix === '==' || infix === '!=') {
      // Both sides cast to the same kind compare as the values themselves.
      const c0 = / as ([a-z ]+)$/.exec(args[0]), c1 = / as ([a-z ]+)$/.exec(args[1]);
      if (c0 && c1 && c0[1] === c1[1]) args = [args[0].slice(0, -c0[0].length), args[1].slice(0, -c1[0].length)];
      // None is the interpreter's "no value" (the word at data+0x77374).
      if (args[1] === 'None') return args[0] + (infix === '==' ? ' is not set' : ' is set');
    }
    /* An "or" inside an "and", or an "and" inside an "or", is bracketed.
       Until 12 November 2026 neither was, and Halos's kidnapping test,
       GetState(1) > 0 and (bit 1 or bit 2 or bit 4), read "get state 1 is
       more than 0 and its bit flags has bit 1 or ... has bit 4", which is a
       different test. A run of the same word needs no brackets. */
    if (infix === 'and' || infix === 'or') {
      const other = infix === 'and' ? ' or ' : ' and ';
      const g = a => dvmProseTopLevel(a, other) ? '(' + a + ')' : a;
      return g(args[0]) + ' ' + infix + ' ' + g(args[1]);
    }
    const w = DVM_PROSE_INFIX[infix];
    const rhs = (infix === '==' || infix === '!=') && /\bbehavior$/.test(args[0]) ? dvmProseBehavior('behavior', args[1], ctx) : args[1];
    if (w) return args[0] + ' ' + w + ' ' + rhs;
    // Sums as they are written by hand: × for *, and a product inside a sum
    // without its brackets, since it is worked out first either way.
    if (infix === '*') return '(' + args[0] + ' × ' + args[1] + ')';
    if (infix === '+' || infix === '-') {
      const term = a => /^\(.* × .*\)$/.test(a) && dvmProseUnbracket(a) !== a && !/ [+-] /.test(dvmProseUnbracket(a)) ? dvmProseUnbracket(a) : a;
      return '(' + term(args[0]) + ' ' + infix + ' ' + term(args[1]) + ')';
    }
    return '(' + args[0] + ' ' + infix + ' ' + args[1] + ')';
  }
  const prefix = DVM_PREFIX[n.op];
  if (prefix === '!') return 'not ' + dvmProseGroup(args[0]);
  if (prefix) return prefix + args[0];
  const bare = dvmPlainName(dvmBareOperand(n.arg));
  switch (n.op) {
    case 0x46: return args[0] + '[' + args[1] + ']';
    case 0x5F: return 'the length of ' + args[0];
    // A class member by its name in quotation marks, in title case, so it
    // reads as a name and not as words of the sentence: "has a "Melee
    // Weapon" entry".
    case 0x60: { const q = dvmProseMember(bare); return args[0] + ' has ' + (/^"[AEIOU]/.test(q) ? 'an ' : 'a ') + q + ' entry'; }
    case 0x61: {
      const m = /^0x([0-9A-F]{2})([0-9A-F]{2})$/i.exec(bare);
      const k = m && String(parseInt(m[1], 16));
      const key = m && ((DVM_SYM.method && DVM_SYM.method[k]) || (DVM_SYM.field && DVM_SYM.field[k]));
      // A word that is text or a list in every class reads as that kind, with
      // its number only where two words of the member are the same kind
      // (classMemberWordKind): word 1 of member 51 reads as its list.
      const w = m ? parseInt(m[2], 16) : 0;
      const kindOf = j => dvmFoldPage(ctx, () => classMemberWordKind(+k, j));
      const wk = key ? kindOf(w) : null;
      const twin = wk && [0, 1, 2, 3, 4, 5].some(j => j !== w && kindOf(j) === wk);
      return dvmProseOwner(args[0]) + (key ? dvmProseMember(key) + ' ' + (wk ? wk + (twin ? ' ' + w : '') : 'value ' + w) : bare);
    }
    case 0x62: return dvmProseOwner(args[0]) + dvmProseName(bare);
    case 0x63: {
      // A character by its number, named from the character table.
      if (/^\d+$/.test(args[0]) && /^Character$/i.test(bare)) {
        const nm = dvmFoldPage(ctx, () => characterName(+args[0]));
        if (nm) return nm + ' (' + args[0] + ')';
      }
      return args[0] + ' as ' + dvmProseName(bare);
    }
    case 0x64: { const t = dvmProseName(bare); return args[0] + ' is ' + (/^[aeiou]/.test(t) ? 'an ' : 'a ') + t; }
    default: return dvmProseName(n.mn) + ' ' + args.join(', ');
  }
}
// A class member's name as the Read view writes it: "MeleeWeapon" is
// "Melee Weapon", in quotation marks.
function dvmProseMember(name) {
  return '"' + dvmProseName(name).split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') + '"';
}
// A value without the one pair of brackets around the whole of it, for a
// value that stands alone (a call's argument): "(100 + 10)" is "100 + 10".
// In "(a) + (b)" the first bracket closes before the end, so the value is
// left as it is.
function dvmProseUnbracket(s) {
  if (!/^\(.*\)$/.test(s || '')) return s;
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')' && --depth === 0 && i < s.length - 1) return s;
  }
  return s.slice(1, -1);
}
// Whose: "its" for the receiver, "X's" for anything else.
function dvmProseOwner(x) {
  // A cast changes what the engine checks, not whose field it is.
  const y = String(x).replace(/ as [a-z ]+$/, '');
  return y === 'it' ? 'its ' : /^\w+$|^the (target|signal|wearer|item)$|^the (?:(?:first|second|third|fourth|fifth|sixth) )?input (?:character|prop)$|^input \d+$|^the [a-z]+(?: [a-z]+)?$|^[A-Z][\w' -]* \(\d+\)$/.test(y) ? y + '’s ' : '(' + y + ')’s ';
}
/* A helper that is only a few settings of its locals and one return --
   `Var00 = Character(Arg00); return (Var00.bit_flags & 64)` -- is written as
   what it returns, with the caller's arguments put in: "its bit flags has
   bit 6" in place of "run 0xF13 it". The helper's name or id follows in
   brackets, so nothing is hidden. Anything with a jump, a further call
   that has effects, or a second return that is not the dead `return 0`
   after the first is left as a call. */
function dvmInlineHelper(arc, rid) {
  const all = derivedTable(arc, 'inlineHelpers', () => new Map());
  if (all.has(rid)) return all.get(rid);
  let out = null;
  try {
    const raw = getResourceBytes(arc, rid);
    const b = raw && smartDecrypt(raw, rid).data;
    const objs = b ? dvmExtents(b, rid) : [];
    const fns = objs.filter(o => o[2] === 'function');
    if (fns.length === 1 && fns[0][0] === 0 && !dvmNamedScript(b)) {
      const [st, en] = fns[0];
      const seg = b.subarray(st, en);
      const stmts = dvmStatementList(dvmForest(dvmDisassembleFolded(seg, st).ops), st);
      const sets = [];
      let ret = null, ok = true;
      for (const s of stmts) {
        const n = s.node;
        if (ret) { if (!(n.mn === 'return')) ok = false; break; }
        if (s.targets.length || s.kind === 'cond') { ok = false; break; }
        const slot = n.mn === 'set_local' ? parseInt(dvmBareOperand(n.arg), 16) : NaN;
        if (Number.isFinite(slot) && slot < 0x30) { sets.push(['Var' + slot.toString(16).toUpperCase().padStart(2, '0'), n]); continue; }
        if (n.mn === 'return' && n.groups[0] && n.groups[0].length) { ret = n; continue; }
        // One setting of a field, then the dead `return 0`: an effect helper.
        if (n.mn === 'set_field' && !sets.eff) { sets.eff = n; continue; }
        ok = false; break;
      }
      const effects = JSON.stringify(stmts.map(s => s.node.mn)).match(/"sys |"method"|"call_/);
      const eff = sets.eff || null;
      if (ok && ret && !effects && !/"sys |"call_|"method"/.test(JSON.stringify(ret.groups, (k, v) => k === 'op' ? undefined : v)))
        out = eff ? { args: seg[1], sets, eff } : { args: seg[1], sets, ret };
    }
  } catch (e) { out = null; }
  all.set(rid, out);
  return out;
}
/* Where a character's bit is set, written beside a test of it: every "set
   bit n of X's F" and "clear bit n of X's F" the Read view writes anywhere in
   the archive, for a named character (a number the table names) or for
   "it" in a character's conversation script, which is that character.
   The table is built from the Read view's sentences, so a test and the
   settings it names are in the same words by construction. */
function dvmProseBitNote(ctx, owner, bit) {
  if (!ctx || !ctx.asProse || !ctx.arc || ctx.noBitNotes || !/^\d+$/.test(bit)) return;
  const character = dvmProseCharacter(ctx, owner);
  if (!character) return;
  const table = derivedTable(ctx.arc, 'bitSetters', () => {
    const m = new Map();
    for (let subn = 0; subn < 256; subn++) {
      if (!ctx.arc.index[subn] || !ctx.arc.index[subn][0] || (typeof SCRIPT_SUBN !== 'undefined' && !SCRIPT_SUBN.has(subn))) continue;
      const count = subindexCount(ctx.arc, subn);
      for (let i = 0; i < count; i++) {
        const resid = ((subn + 1) << 8) | i;
        let fns;
        try { const raw = getResourceBytes(ctx.arc, resid); if (!raw || !raw.length) continue; fns = dvmReadRender(ctx.arc, smartDecrypt(raw, resid).data, resid, { noBitNotes: true }); } catch (e) { continue; }
        const c2 = { arc: ctx.arc, resid };
        (function walk(cl, topicKeyword) {
          for (const c of cl || []) {
            const mm = /^(set|clear) bit (\d+) of (.+?)(?:’s | )(bit flags|[a-z ]+)$/.exec(c.text.replace(/ \([^()]*\)$/, ''));
            if (mm) {
              const w = dvmProseCharacter(c2, mm[3] === 'its' ? 'it' : mm[3]);
              if (w) {
                const key = w.index + ':' + mm[4] + ':' + mm[2];
                if (!m.has(key)) m.set(key, []);
                const row = m.get(key);
                if (!row.some(x => x.resid === resid && x.how === mm[1] && x.topicKeyword === topicKeyword)) row.push({ resid, how: mm[1], topicKeyword });
              }
            }
            walk(c.kids, c.prompt !== undefined ? c.prompt : topicKeyword);
          }
        })((fns || []).flatMap(f => f.clauses || []), null);
      }
    }
    return m;
  });
  const field = /(?:’s |^its )(.+)$/.exec(owner);
  const row = field && table.get(character.index + ':' + field[1] + ':' + bit);
  if (!row || !row.length) return;
  // A conversation by whose it is, and the prompt the setting answers.
  const name = x => { const nm = (x.resid >> 8) === 0x18 ? dvmFoldPage(ctx, () => characterName(x.resid - 0x1800)) : null;
    return (nm ? dvmProsePossessive(nm) + ' conversation' : dvmFoldResourceName(x.resid)) + (x.topicKeyword && x.topicKeyword !== '*' ? ', asked about ' + x.topicKeyword.split(',').map(k => {
      const w = dvmFoldPage(ctx, () => typeof convIntendedFor === 'function' ? convIntendedFor(k, { resid: x.resid, kw: x.topicKeyword }) : null);
      return (w && w[0] ? w[0] : k).toUpperCase();
    }).join(' or ') : ''); };
  const set = row.filter(x => x.how === 'set').map(name), clr = row.filter(x => x.how === 'clear').map(name);
  // Who does it first, then what they do (the maintainer, 2 October 2026:
  // no passive voice on the site).
  const many = (list, verb) => list.slice(0, 3).join('; ') + (list.length > 3 ? ' and ' + (list.length - 3) + ' more' : '') + ' ' + verb + (list.length === 1 ? 's' : '');
  dvmFoldNote(ctx, (set.length ? many(set, 'set') : 'nothing sets') + ' bit ' + bit + ' of ' + dvmProsePossessive(character.name) + ' ' + field[1] +
    (clr.length ? '; ' + many(clr, 'clear') + ' it' : ''));
}
function dvmProsePossessive(nm) { return nm + (/s$/.test(nm) ? '’' : '’s'); }
// Which character a phrase is: "Name (n)'s ..." by its number, "it" or
// "its ..." in a character's conversation script by the script's.
function dvmProseCharacter(ctx, owner) {
  const m = /\((\d+)\)(?:’s .*)?$/.exec(owner);
  if (m) { const nm = dvmFoldPage(ctx, () => characterName(+m[1])); return nm ? { index: +m[1], name: nm } : null; }
  if ((owner === 'it' || /^its /.test(owner)) && ctx.resid && (ctx.resid >> 8) === 0x18) {
    const nm = dvmFoldPage(ctx, () => characterName(ctx.resid - 0x1800));
    return nm ? { index: ctx.resid - 0x1800, name: nm } : null;
  }
  return null;
}
/* Where a game state is set, written beside a read of it: every SetState and
   SetStateFlag call with numbers for both arguments, in every script, by
   the resource that makes it. The state's meaning is in no file; where it
   changes is, and that is what a reader follows. */
function dvmProseStateNote(ctx, name, k) {
  const table = derivedTable(ctx.arc, 'stateSetters', () => {
    const m = new Map();
    for (let subn = 0; subn < 256; subn++) {
      if (!ctx.arc.index[subn] || !ctx.arc.index[subn][0] || (typeof SCRIPT_SUBN !== 'undefined' && !SCRIPT_SUBN.has(subn))) continue;
      const count = subindexCount(ctx.arc, subn);
      for (let i = 0; i < count; i++) {
        const resid = ((subn + 1) << 8) | i;
        let b;
        try { const raw = getResourceBytes(ctx.arc, resid); if (!raw || !raw.length) continue; b = smartDecrypt(raw, resid).data; } catch (e) { continue; }
        let objs;
        try { objs = dvmExtents(b, resid); } catch (e) { continue; }
        for (const [st, en, kind] of objs) {
          if (kind !== 'function') continue;
          let forest;
          try { forest = dvmForest(dvmDisassembleFolded(b.subarray(st, en), st).ops); } catch (e) { continue; }
          const c = { label: t => t, notes: [] };
          (function walk(list) {
            for (const n of list) {
              if (n.mn === 'sys SetState' || n.mn === 'sys SetStateFlag') {
                const v = dvmReduceFrame(n.groups[0] || [], c);
                if (/^\d+$/.test(v[0] || '') && /^\d+$/.test(v[1] || '')) {
                  const key = n.mn.slice(4) + ':' + v[0];
                  if (!m.has(key)) m.set(key, []);
                  const row = m.get(key), val = +v[1];
                  if (!row.some(x => x.v === val && x.resid === resid)) row.push({ v: val, resid });
                }
              }
              for (const g of n.groups || []) walk(g);
            }
          })(forest);
        }
      }
    }
    return m;
  });
  const row = table.get((name === 'GetState' ? 'SetState' : 'SetStateFlag') + ':' + k);
  if (!row || !row.length) return;
  const byV = new Map();
  // A character's conversation by whose it is; anything else by its name or id.
  const character = rid => {
    const nm = (rid >> 8) === 0x18 ? dvmFoldPage(ctx, () => characterName(rid - 0x1800)) : null;
    return nm ? dvmProsePossessive(nm) + ' conversation' : dvmFoldResourceName(rid);
  };
  for (const x of row) { if (!byV.has(x.v)) byV.set(x.v, []); byV.get(x.v).push(character(x.resid)); }
  const what = (name === 'GetState' ? 'state ' : 'state flag ') + k;
  dvmFoldNote(ctx, [...byV].sort((a, b) => a[0] - b[0]).map(([v, character], i) => character.slice(0, 3).join(', ') + (character.length > 3 ? ' and ' + (character.length - 3) + ' more' : '') +
    (character.length === 1 ? ' sets ' : ' set ') + (i ? 'it' : what) + ' to ' + v).join('; '));
}
/* A far word, `word@0x05000010`, is word 0x10 of resource 0x0500: the
   interpreter reads it out of that resource and a write_far_word stores it
   back there (doc/executable-fixes.md in the workbench, *The last save's
   gender*). The Read view gives it in those terms, so the resource is a
   link (renderLinked) and the offset a number, and beside a read it notes
   every script that writes the word, which is where its meaning is. The
   hero's gender is the one most read: the hero's creation (0x1801) writes
   it and 30 reads in 25 scripts choose "hero" or "heroine" by it. */
function dvmFarWordName(bare) {
  const v = parseInt(bare, 16);
  if (!/^0x[0-9A-Fa-f]{5,8}$/.test(bare) || !(v > 0xFFFF)) return 'word@' + bare;
  const rid = v >>> 16, off = v & 0xFFFF;
  return 'word 0x' + off.toString(16).toUpperCase() + ' of 0x' + rid.toString(16).toUpperCase().padStart(4, '0');
}
function dvmProseFarWordNote(ctx, bare) {
  const table = derivedTable(ctx.arc, 'farWordSetters', () => {
    const m = new Map();
    for (let subn = 0; subn < 256; subn++) {
      if (!ctx.arc.index[subn] || !ctx.arc.index[subn][0] || (typeof SCRIPT_SUBN !== 'undefined' && !SCRIPT_SUBN.has(subn))) continue;
      const count = subindexCount(ctx.arc, subn);
      for (let i = 0; i < count; i++) {
        const resid = ((subn + 1) << 8) | i;
        let b;
        try { const raw = getResourceBytes(ctx.arc, resid); if (!raw || !raw.length) continue; b = smartDecrypt(raw, resid).data; } catch (e) { continue; }
        let objs;
        try { objs = dvmExtents(b, resid); } catch (e) { continue; }
        for (const [st, en, kind] of objs) {
          if (kind !== 'function') continue;
          let r;
          try { r = dvmDisassemble(b.subarray(st, en), 3); } catch (e) { continue; }
          for (const o of r.ops) if (o[2] === 'write_far_word') {
            const k = dvmBareOperand(o[3]).toLowerCase();
            if (!m.has(k)) m.set(k, []);
            if (m.get(k).indexOf(resid) < 0) m.get(k).push(resid);
          }
        }
      }
    }
    return m;
  });
  const row = table.get(bare.toLowerCase());
  const who = rid => {
    const nm = (rid >> 8) === 0x18 ? dvmFoldPage(ctx, () => characterName(rid - 0x1800)) : null;
    return nm ? dvmProsePossessive(nm) + ' conversation' : dvmFoldResourceName(rid);
  };
  dvmFoldNote(ctx, row && row.length
    ? row.slice(0, 3).map(who).join(', ') + (row.length > 3 ? ' and ' + (row.length - 3) + ' more' : '') + (row.length === 1 ? ' sets it' : ' set it')
    : 'no script sets it');
}
/* A behaviour number written with the word the game's text gives it. The
   game names some behaviours where it describes a person: a script that
   tests `X.behavior == N` and at once prints a word (the Look helper,
   0x3007: 144 "working", 145 "sleeping", 147 "eating", 148 "farming", 146
   "sitting") and one that tests a range and prints (134 to 137 "standing
   still"). Those pairs are read out of every script by that shape
   (dvmBehaviorWords), so the word is the game's and nothing is typed. */
function dvmProseBehavior(field, value, ctx) {
  if (field !== 'behavior' || !/^\d+$/.test(value) || !ctx || !ctx.arc) return value;
  const w = dvmBehaviorWords(ctx.arc).get(+value);
  return w ? value + ' (' + w + ')' : value;
}
function dvmBehaviorWords(arc) {
  return derivedTable(arc, 'behaviourWords', () => {
    const out = new Map();
    const word = t => { const m = /^print\("([a-z][a-z ]*)"\)$/.exec(t); return m ? m[1] : null; };
    for (let subn = 0; subn < 256; subn++) {
      if (!arc.index[subn] || !arc.index[subn][0] || (typeof SCRIPT_SUBN !== 'undefined' && !SCRIPT_SUBN.has(subn))) continue;
      const count = subindexCount(arc, subn);
      for (let i = 0; i < count; i++) {
        const resid = ((subn + 1) << 8) | i;
        let b;
        try { const raw = getResourceBytes(arc, resid); if (!raw || !raw.length) continue; b = smartDecrypt(raw, resid).data; } catch (e) { continue; }
        let objs;
        try { objs = dvmExtents(b, resid); } catch (e) { continue; }
        for (const [st, en, kind] of objs) {
          if (kind !== 'function') continue;
          let stmts;
          try { const seg = b.subarray(st, en); stmts = dvmStatementList(dvmForest(dvmDisassembleFolded(seg, st).ops), st); } catch (e) { continue; }
          const ctx = { label: t => t, notes: [] };
          for (let k = 0; k + 1 < stmts.length; k++) {
            const s = stmts[k];
            // `if_not ... goto`: the statement after it runs when the test
            // passes.
            if (s.kind !== 'cond' || s.parts || s.node.mn !== 'if_not') continue;
            // A negated test that jumps past the print when it fails: the
            // print is what follows when it passes, which is the test itself.
            const c = dvmCondJoined(s, ctx), w = word(dvmFoldStatement(stmts[k + 1].node, ctx));
            if (!w) continue;
            let m = /^\(\w+\.behavior == (\d+)\)$/.exec(c);
            if (m) { if (!out.has(+m[1])) out.set(+m[1], w); continue; }
            m = /^\(*\((\d+) <= \w+\.behavior\) and \(\w+\.behavior <= (\d+)\)\)*$/.exec(c);
            if (m) for (let v = +m[1]; v <= +m[2]; v++) if (!out.has(v)) out.set(v, w);
          }
        }
      }
    }
    return out;
  });
}
// A phrase that needs no brackets when it follows "not".
// True when `word` (" and " or " or ") is in `t` outside every bracket.
function dvmProseTopLevel(t, word) {
  let d = 0;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (ch === '(') d++;
    else if (ch === ')') d--;
    else if (d === 0 && t.startsWith(word, i)) return true;
  }
  return false;
}
function dvmProseGroup(e) { return / (is|and|or|has) /.test(e) ? '(' + e + ')' : e; }
function dvmProseCall(n, ctx) {
  const bare = dvmPlainName(dvmBareOperand(n.arg));
  const vals = f => dvmReduceFrame(f || [], ctx);
  const withArgs = (verb, a) => verb + (a.length ? ' ' + a.map(dvmProseUnbracket).join(', ') : '');
  if (/^sys /.test(n.mn)) {
    const name = n.mn.slice(4), v = vals(n.groups[0]);
    const before = ctx.notes ? ctx.notes.length : 0;
    dvmFoldCallNotes(name, v, ctx);
    // A number its note puts a name to (dvmFoldArgNotes) reads as the name,
    // with the number in brackets, and the note goes: "Lava Proof (flag 23)"
    // where the listing has 23 and a comment.
    if (ctx.notes) for (let i = ctx.notes.length - 1; i >= before; i--) {
      const m = /^(flag|skill|prop type) (\d+): ([^;]+?)(?: \(0x[0-9A-F]+\))?$/.exec(ctx.notes[i]);
      const k = m ? v.indexOf(m[2]) : -1;
      if (k >= 0) { v[k] = m[3] + ' (' + m[1] + ' ' + m[2] + ')'; ctx.notes.splice(i, 1); }
    }
    // A roll in words. cbrnd gives a + (a random number mod (b - a)), so
    // Random(a, b) is a to b - 1 (rollWords in js/page-rules.js has why).
    // In brackets, so that in a sum the range ends where the brackets do:
    // "(a random number from 0 to 5) + 3 × Arg00".
    if (name === 'Random' && v.length === 2) {
      if (/^\d+$/.test(v[0]) && /^\d+$/.test(v[1]))
        return '(' + (+v[1] - 1 <= +v[0] ? 'a random number, always ' + v[0] : 'a random number from ' + v[0] + ' to ' + (+v[1] - 1)) + ')';
      return '(a random number from ' + dvmProseUnbracket(v[0]) + ' to ' + dvmProseUnbracket(v[1]) + ' minus 1)';
    }
    if ((name === 'GetState' || name === 'GetStateFlag') && /^\d+$/.test(v[0] || '') && ctx.arc) dvmProseStateNote(ctx, name, +v[0]);
    // A character given by number to a syscall that accepts one (the program
    // shows which: exeSyscallCharacterArgs), named from the character table.
    const chars = dvmFoldPage(ctx, () => typeof exeSyscallCharacterArgs === 'function' ? exeSyscallCharacterArgs() : null);
    const which = chars && chars.get(n.op);
    if (which) for (const k of which) if (/^\d+$/.test(v[k] || '')) {
      const nm = dvmFoldPage(ctx, () => characterName(+v[k]));
      if (nm) v[k] = nm + ' (' + v[k] + ')';
    }
    // The program's name for it (dvmSyscallShown). cbHeartBeat's explains least
    // of what it does, so the handler's effect is written with it: it adds its
    // argument to the countdown the current character's turn waits out
    // (byte 18, TActiveMonster::DoTick).
    if (name === 'UseTime' && /^\d+$/.test(v[0] || '')) dvmFoldNote(ctx, 'the current character spends ' + v[0] + ' ticks');
    return withArgs(dvmProseName(dvmSyscallShown(name)), v);
  }
  switch (n.mn) {
    case 'call_resource': case 'call_subroutine': {
      const id = n.mn === 'call_resource' && /^0x([0-9A-F]+)$/i.exec(bare);
      // A named helper's operand has its name; its id is in the raw operand.
      const rawId = n.mn === 'call_resource' && /0x([0-9A-F]{3,4})\b/i.exec(String(n.arg || ''));
      const rid = id ? parseInt(id[1], 16) : rawId ? parseInt(rawId[1], 16) : null;
      const inl = rid !== null && ctx.arc ? dvmInlineHelper(ctx.arc, rid) : null;
      // An effect helper is written as its effect only where it is a statement.
      if (inl && (!inl.eff || ctx.asStatement)) {
        const a = vals(n.groups[0]);
        if (a.length === inl.args) {
          const subst = new Map();
          a.forEach((v, k) => subst.set('Arg' + k.toString(16).toUpperCase().padStart(2, '0'), v));
          const c2 = Object.assign({}, ctx, { subst, self: null, target: null, notes: [] });
          for (const [slot, node] of inl.sets) subst.set(slot, dvmFoldFrame(node.groups[0] || [], c2));
          const proseText = inl.eff ? dvmProseStatement(inl.eff, Object.assign(c2, { asStatement: false })) : dvmFoldFrame(inl.ret.groups[0] || [], c2);
          for (const t of c2.notes) dvmFoldNote(ctx, t);
          dvmFoldNote(ctx, dvmFoldResourceName(rid));
          return proseText;
        }
      }
      const nm = id ? dvmFoldResourceName(parseInt(id[1], 16)) : bare;
      return withArgs(/^0x/i.test(nm) ? 'run ' + nm : dvmProseName(nm), vals(n.groups[0]));
    }
    case 'call_index': return withArgs('run ' + bare + '[' + dvmFoldFrame(n.groups[0] || [], ctx) + ']', vals(n.groups[1]));
    case 'method': {
      // The receiver's, as a field is: "its look", "Arg01's talk".
      const v = vals(n.groups[0]);
      return withArgs((v.length ? dvmProseOwner(v[0]) : '') + dvmProseName(bare), v.slice(1));
    }
    case 'gui': return withArgs('window ' + dvmProseName(bare), vals(n.groups[0]));
    case 'gui_close': return 'close window ' + dvmFoldFrame(n.groups[0] || [], ctx);
    case 'ai_state': return 'AI state ' + bare + (n.groups[0] ? ', ' + dvmFoldFrame(n.groups[0], ctx) : '');
    default: return withArgs(dvmProseName(n.mn) + (bare ? ' ' + bare : ''), n.groups.map(f => dvmFoldFrame(f, ctx)));
  }
}
function dvmProseStatement(n, ctx) {
  const bare = dvmPlainName(dvmBareOperand(n.arg));
  // A value that stands alone, as what is set or returned, needs no brackets.
  const g = n.groups.map(f => dvmProseUnbracket(dvmFoldFrame(f, ctx)));
  switch (n.mn) {
    case 'return': return g[0] ? 'return ' + g[0] : 'return';
    case 'print': return 'print ' + (g[0] || '');
    case 'string(implicit)': return 'print ' + dvmBareOperand(n.arg);
    case 'set_local': {
      let lhs = dvmSlotName(bare) || 'local ' + bare;
      if (lhs === ctx.self) lhs = 'it'; else if (lhs === ctx.target) lhs = ctx.targetName || 'the target';
      else if (ctx.subst && ctx.subst.has(lhs)) lhs = ctx.subst.get(lhs);
      return 'set ' + lhs + ' to ' + (g[0] || '');
    }
    case 'set_global': return 'set ' + dvmProseName(bare) + ' to ' + (g[0] || '');
    case 'set_field': {
      const lhs = dvmProseOwner(g[0] || '') + dvmProseName(bare), v = g[1] || '';
      // Setting a field to itself with a bit more or less is setting or clearing the bit.
      const on = v.startsWith(lhs + ' with bit ') ? v.slice(lhs.length + 10) : null;
      const off = v.startsWith(lhs + ' without bit ') ? v.slice(lhs.length + 13) : null;
      if (on && /^\w+$/.test(on)) return 'set bit ' + on + ' of ' + lhs;
      if (off && /^\w+$/.test(off)) return 'clear bit ' + off + ' of ' + lhs;
      return 'set ' + lhs + ' to ' + dvmProseBehavior(bare, v, ctx);
    }
    case 'set_index': return 'set ' + (g[0] || '') + '[' + (g[1] || '') + '] to ' + (g[2] || '');
    case 'write_near_word': return 'set word@' + bare + ' to ' + (g[0] || '');
    case 'write_far_word': return 'set ' + dvmFarWordName(bare) + ' to ' + (g[0] || '');
    case 'exit': return 'stop';
    case 'conversation_prompt': return 'ask ' + dvmBareOperand(n.arg);
    case 'conversation_response': return 'answer ' + dvmBareOperand(n.arg);
    default:
      if (n.expect > 0) {
        const was = ctx.asStatement;
        ctx.asStatement = true;
        try { return dvmProseCall(n, ctx); } finally { ctx.asStatement = was; }
      }
      return dvmFoldValue(n, ctx);
  }
}
function dvmProseCond(s, ctx, taken) {
  const leaf = p => dvmFoldFrame(p.node.groups[0] || [], ctx);
  // The parts take brackets only where one of them contains an "and" or an "or".
  const ls = s.parts ? s.parts.map(leaf) : null;
  const mixed = ls && ls.some(x => / (and|or) /.test(x));
  const j = s.parts ? ls.map(x => mixed ? dvmProseGroup(x) : x).join(s.negated ? ' or ' : ' and ') : leaf(s);
  const positive = taken ? s.negated : !s.negated;
  if (positive) return j;
  // Not of a not is the thing itself.
  if (!s.parts && /^not /.test(j)) { const r = j.slice(4); return /^\(.*\)$/.test(r) && dvmProseGroup(r.slice(1, -1)) === r ? r.slice(1, -1) : r; }
  const m = !s.parts && /^(.+) is (?!not |less |more |at )(.+)$/.exec(j);
  if (m && !/ (and|or) /.test(j)) return m[1] + ' is not ' + m[2];
  const n = !s.parts && /^(.+) is not (.+)$/.exec(j);
  if (n && !/ (and|or) /.test(j)) return n[1] + ' is ' + n[2];
  return 'not ' + dvmProseGroup(j);
}
/* What a statement does, for the summary: the verb it is written with, or the
   value it returns. The verb is the call's name taken apart, as in the
   sentence; a setting is "set" and what it sets. */
function dvmProseMeta(n, ctx) {
  const bare = dvmPlainName(dvmBareOperand(n.arg));
  if (n.mn === 'return') return { returns: n.groups[0] ? dvmFoldFrame(n.groups[0], ctx) : '' };
  if (/^sys /.test(n.mn)) return { verb: dvmProseName(dvmSyscallShown(n.mn.slice(4))) };
  if (n.mn === 'method') return { verb: dvmProseName(bare) };
  if (n.mn === 'call_resource') { const id = /^0x([0-9A-F]+)$/i.exec(bare); const nm = id ? dvmFoldResourceName(parseInt(id[1], 16)) : bare; return { verb: /^0x/i.test(nm) ? 'run ' + nm : dvmProseName(nm) }; }
  if (n.mn === 'set_field') return { verb: 'set ' + dvmProseName(bare) };
  if (n.mn === 'set_local' || n.mn === 'set_global' || n.mn === 'set_index') return { verb: 'set values' };
  return {};
}
/* A function in one line: what it does, in the order it first does each,
   what it can return, and how many tests settle which. */
function dvmProseSummary(clauses) {
  const does = [], rets = [];
  let tests = 0;
  (function walk(cl) {
    for (const c of cl) {
      if (c.test) tests++;
      if (c.verb && does.indexOf(c.verb) < 0) does.push(c.verb);
      if (c.returns !== undefined && rets.indexOf(c.returns) < 0) rets.push(c.returns);
      if (c.kids) walk(c.kids);
    }
  })(clauses);
  const parts = [];
  if (does.length) parts.push(does.join(', '));
  if (rets.length) parts.push('returns ' + rets.map(r => r === '' ? 'nothing' : r).join(' or '));
  if (tests) parts.push('what runs depends on ' + tests + (tests === 1 ? ' test' : ' tests'));
  return parts.join('; ');
}
/* The tree as clauses: { text, kids } with the blocks as kids. `notes` a
   clause gathered while it folded are written after it in brackets. */
function dvmProseTree(tree, ctx, loops) {
  const out = [];
  const fors = loops.fors, exits = loops.exits;
  const skip = new Set();
  for (const f of fors.values()) skip.add(f.start);
  const push = (text, kids, at, meta) => {
    const notes = ctx.notes.splice(0);
    out.push(Object.assign({ text: text + (notes.length ? ' (' + notes.join('; ') + ')' : ''), kids: kids || null, at: at === undefined ? null : at }, meta || {}));
  };
  let prints = null, printAt = null;
  // A value printed between two prints of a quotation mark is printed "in
  // quotation marks", as AskAbout (0xEB6) prints an answer.
  const QUOTE = '"\\""';
  const flush = () => {
    if (!prints) return;
    const quoted = prints.length === 3 && prints[0] === QUOTE && prints[2] === QUOTE;
    push('print ' + (quoted ? prints[1] + ' in quotation marks' : prints.join(', ')), null, printAt, { verb: 'print' });
    prints = null;
  };
  // A heading reads the notes its condition gathered before its block is
  // written.
  const head = text => { const nt = ctx.notes.splice(0); return text + (nt.length ? ' (' + nt.join('; ') + ')' : ''); };
  for (const n of tree) {
    if (n.kind === 'stmt' && skip.has(n.stmt)) continue;
    if (n.kind === 'stmt' && n.stmt.kind !== 'cond' && !exits.has(n.stmt)) {
      const node = n.stmt.node;
      if (node.mn === 'print' || node.mn === 'string(implicit)') {
        const v = node.mn === 'print' ? dvmFoldFrame(node.groups[0] || [], ctx) : dvmBareOperand(node.arg);
        if (!prints) printAt = n.stmt.abs;
        (prints = prints || []).push(v);
        continue;
      }
    }
    flush();
    switch (n.kind) {
      case 'stmt': {
        const s = n.stmt, word = exits.get(s);
        const go = word === 'break' ? 'stop the loop' : word === 'continue' ? 'go around again'
          : (s.targets.length === 1 ? 'go to ' + ctx.label('0x' + (n.goes !== undefined ? n.goes : s.targets[0]).toString(16).toUpperCase().padStart(4, '0')) : null);
        if (s.kind === 'cond' && go) push('if ' + dvmProseCond(s, ctx, true) + ', ' + go, null, s.abs, { test: true });
        else if (s.kind === 'jump' && go) push(go, null, s.abs);
        else push(dvmProseStatement(s.node, ctx), null, s.abs, dvmProseMeta(s.node, ctx));
        break;
      }
      case 'if': { const t = head('if ' + dvmProseCond(n.cond, ctx, false) + ', then:'); push(t, dvmProseTree(n.then, ctx, loops), n.cond.abs, { test: true }); break; }
      case 'ifelse': {
        if (!n.then.length) { const t = head('if ' + dvmProseCond(n.cond, ctx, true) + ', then:'); push(t, dvmProseTree(n.els, ctx, loops), n.cond.abs, { test: true }); break; }
        const t = head('if ' + dvmProseCond(n.cond, ctx, false) + ', then:');
        push(t, dvmProseTree(n.then, ctx, loops), n.cond.abs, { test: true });
        push('otherwise:', dvmProseTree(n.els, ctx, loops));
        break;
      }
      case 'while': {
        const f = fors.get(n);
        if (f) {
          for (const t of f.notes || []) dvmFoldNote(ctx, t);
          /* A walk through an array (ArrayIterator, the program's EachIter)
             reads as going through a list, with its variable "the item"
             inside, where no outer walk has the name already. */
          const list = f.name === 'ArrayIterator' && f.args.length === 1;
          const subst = ctx.subst || (ctx.subst = new Map());
          const item = list && ![...subst.values()].includes('the item');
          const was = subst.get(f.variable);
          if (item) subst.set(f.variable, 'the item');
          // A named variable reads as its kind, "for each prop", and as
          // "for each prop (the second prop)" where two locals are props.
          const nm = String(was || f.variable), nth = /^the (?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth) (.+)$/.exec(nm);
          const each = nth ? nth[1] + ' (' + nm + ')' : nm.replace(/^the /, '');
          const t = head(list ? 'for each ' + (item ? 'item' : each) + ' in ' + f.args[0] + ':'
                              : 'for each ' + each + ' in ' + dvmProseName(dvmSyscallShown(f.name)) + (f.args.length ? ' of ' + f.args.join(', ') : '') + ':');
          const kids = dvmProseTree(n.body.slice(0, -1), ctx, loops);
          if (item) { if (was) subst.set(f.variable, was); else subst.delete(f.variable); }
          push(t, kids, f.start.abs, { verb: list ? 'go through a list' : 'go through ' + dvmProseName(dvmSyscallShown(f.name)) });
        } else {
          const t = head('while ' + dvmProseCond(n.cond, ctx, false) + ':');
          push(t, dvmProseTree(n.body, ctx, loops), n.cond.abs, { test: true });
        }
        break;
      }
      case 'dowhile': {
        const kids = dvmProseTree(n.body, ctx, loops);
        push('repeat, and go around again while ' + dvmProseCond(n.cond, ctx, true) + ':', kids, dvmFirstAbs(n), { test: true });
        break;
      }
      case 'loop': push('repeat:', dvmProseTree(n.body, ctx, loops), dvmFirstAbs(n)); break;
    }
  }
  flush();
  return out;
}
/* A conversation, in words. A character's Talk is a loop: it opens with the
   lines the window starts on, then an `exit` that waits for a word, then a
   chain of `answer "kw" -> target` guards -- each "if the word typed is not
   this, go on at target" -- whose bodies end by jumping back to the `exit`.
   So an answer is its guard and the statements up to its target, and a
   guard inside that stretch is a separate follow-up prompt. Each stretch
   between guards goes through the same recovery and sayer as any code; the
   jump back to the wait is not written, since every answer makes it. */
function dvmProseConversation(stmts, ctx) {
  const wait = stmts.find(s => s.node && s.node.mn === 'exit');
  const loopAt = wait ? wait.abs : null;
  const guard = s => s.node && s.node.mn === 'conversation_response';
  const guardTo = s => { const m = /->\s*0x([0-9A-F]+)/i.exec(dvmBareOperand(s.node.arg)); return m ? parseInt(m[1], 16) : null; };
  const guardKw = s => { const m = /^"([^"]*)"/.exec(dvmBareOperand(s.node.arg)); return m ? m[1] : dvmBareOperand(s.node.arg); };
  const proseRun = run => {
    const back = new Set(run.filter(s => s.kind === 'jump' && s.targets.length === 1 && s.targets[0] === loopAt).map(s => s.abs));
    const body = run.filter(s => s !== wait);
    if (!body.length) return [];
    const rec = dvmRecoverStructure(body);
    const loops = dvmLoopExits(rec.tree, ctx);
    ctx.notes.length = 0;
    const drop = cl => cl.filter(c => !(c.at !== null && back.has(c.at) && /^go to /.test(c.text))).map(c => c.kids ? Object.assign(c, { kids: drop(c.kids) }) : c);
    return drop(dvmProseTree(rec.tree, ctx, loops));
  };
  const build = list => {
    const out = [];
    let run = [];
    const flush = () => { if (run.length) { out.push(...proseRun(run)); run = []; } };
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (!guard(s)) { run.push(s); continue; }
      flush();
      const to = guardTo(s);
      const inner = [];
      while (i + 1 < list.length && to !== null && list[i + 1].abs < to) inner.push(list[++i]);
      const kw = guardKw(s);
      out.push({ text: kw === '*' ? 'when asked about anything else:' : 'when asked about "' + kw + '":', kids: build(inner), at: s.abs, prompt: kw, test: true });
    }
    flush();
    return out;
  };
  return build(stmts);
}
/* The meaning of each system call's arguments, by the call's name and the
   argument's place, counted from 0. Each is read from the call's
   routine in the program, and ROUTINE_NOTES has the note (cbGetSkill for
   GetSkill, cbPropsAt for LocationIterator). The maintainer allowed names
   taken from use on 12 December 2026. An argument the routine splits in two
   (GetWeight's first is a holder and a type) is left out, and so is one that
   is a plain number to the routine.

   New's third argument is a square's y only for a prop on the map. For a
   carried prop (flags 0x1A) it is the holder. The test of the flags is in
   dvmArgKinds. */
const DVM_CALL_MEANS = {
  GetSkill: { 0: 'character', 1: 'skill' },
  AddTask: { 0: 'character', 1: 'behavior' },
  SetFlag: { 0: 'character', 1: 'flag' }, ClearFlag: { 0: 'character', 1: 'flag' },
  TestFlag: { 0: 'character', 1: 'flag' }, StatusEffect: { 0: 'character', 1: 'flag', 2: 'duration' },
  WeightCapacity: { 0: 'character' }, EnemyIterator: { 2: 'character' },
  Create: { 0: 'holder', 1: 'prop type', 2: 'data1', 3: 'count' },
  RemoveItem: { 0: 'character', 1: 'prop type', 2: 'data1', 3: 'count' },
  WhoHasItem: { 0: 'prop type', 1: 'data1' }, GetWeight: { 1: 'count' },
  New: { 1: 'x', 2: 'y', 3: 'aspect', 4: 'prop type', 5: 'data1', 6: 'count' },
  Delete: { 0: 'prop' }, GetNextProp: { 0: 'prop' }, MagicAuraEffect: { 0: 'prop', 1: 'color' },
  LocationIterator: { 2: 'x', 3: 'y' }, NearbyIterator: { 2: 'x', 3: 'y', 4: 'distance' },
  ContainerIterator: { 2: 'holder' }, RecursiveContainerIterator: { 2: 'holder' }, EquipmentIterator: { 2: 'holder' },
  ArrayIterator: { 2: 'list' },
  GetMapTile: { 0: 'x', 1: 'y' }, HasSightLine: { 0: 'x', 1: 'y', 2: 'x', 3: 'y' },
  ShootEffect: { 0: 'x', 1: 'y', 2: 'x', 3: 'y', 4: 'tile', 6: 'radius', 7: 'sound' },
  HitWithTile: { 0: 'x', 1: 'y', 2: 'x', 3: 'y' }, FlashTile: { 0: 'x', 1: 'y', 2: 'tile' },
  PlaySound: { 0: 'sound', 1: 'x', 2: 'y' }, EmitSignal: { 0: 'signal' },
  UseTime: { 0: 'number of ticks' }, PassTime: { 0: 'number of ticks' },
  ModalPartySelector: { 0: 'text' }, ModalNumberInput: { 0: 'text' }, SetTitle: { 0: 'text' },
  ShowMenu: { 0: 'text', 3: 'list' },
};
// The kind of each system call's result, from the same notes.
const DVM_CALL_GIVES = {
  WhoHasItem: 'character', ModalPartySelector: 'character', PartyIterator: 'character', EnemyIterator: 'character', EffectIterator: 'character',
  New: 'prop', Create: 'prop', GetProp: 'prop', GetNextProp: 'prop', PropListIterator: 'prop', LocationIterator: 'prop', NearbyIterator: 'prop',
  RangeIterator: 'number', Random: 'number', GetWeight: 'number', ModalNumberInput: 'number',
  ContainerIterator: 'prop', RecursiveContainerIterator: 'prop', EquipmentIterator: 'prop', MonsterIterator: 'prop',
};
/* What the value of a field is, for a value set into it, compared with it
   for equality, or read out of it. A field that is a set of bits or a
   reference to something else is left out. */
const DVM_FIELD_MEANS = { x: 'x', y: 'y', aspect: 'aspect', obj_type: 'prop type', data1: 'data1', data2: 'data2', data3: 'data3',
  quantity: 'count', behavior: 'behavior', body: 'body', reflex: 'reflex', mind: 'mind', exp: 'experience', level: 'level',
  health: 'health', magic: 'magic', training: 'training', nutrition: 'nutrition', talk_balloon: 'talk balloon' };
/* The one meaning a set of signs shows, or null. A holder is a character or
   a prop, and a skill is a prop type, so the narrower word is taken where
   both are shown. Any other two are two meanings, and the result is null.

   'number' and 'truth' are signs and never names. A slot with a sum done on
   it is a number, so it can be a count or a square's x and never a list or a
   character. 0xE93 is why: one local there is a character of the party in one loop
   and a counter in the next. */
const DVM_THING_KINDS = new Set(['character', 'prop', 'holder', 'list', 'text']);
function dvmOneKind(set) {
  if (!set || !set.size) return null;
  const s = new Set(set);
  if (s.delete('number') && [...s].some(k => DVM_THING_KINDS.has(k))) return null;
  if (s.delete('truth')) return null;
  if (s.size > 1 && (s.has('character') || s.has('prop'))) s.delete('holder');
  if (s.size > 1 && s.has('skill')) s.delete('prop type');
  return s.size === 1 ? [...s][0] : null;
}
/* What the code of a function shows of each argument's kind and each
   local's, and what is passed to the helpers and methods it calls. kinds
   maps a slot (Arg00, Var00) to the set of kinds its uses show
   (the signs are above dvmProseArgNames). The kinds of the values set into
   a local count as well. The compiler can use one slot twice in a function
   for two different things, and then both kinds are in the set and the
   local is left without a name. calls is a list of every `call_resource`,
   with its callee, and every method call, with the method's name. Each
   argument in it is a slot of this function ({ arg }), or a value whose
   kind is plain from the code ({ kind }). */
function dvmArgKinds(forest, slots, ctx) {
  const kinds = new Map(slots.map(s => [s, new Set()]));
  const calls = [], copies = [];
  /* A slot under an `is` test can be something else, so what is done with it
     after the test is no sign of what it is. 0x3007 is the Look
     of anything, and only its first branch is about a character. */
  const tested = new Set();
  (function scan(list) {
    (list || []).forEach((n, i) => {
      if (n.op === 0x64 && i && /^(arg|local)$/.test(list[i - 1].mn)) tested.add(dvmBareOperand(list[i - 1].arg));
      for (const g of n.groups || []) scan(g);
    });
  })(forest);
  const setFor = s => kinds.get(s) || (/^Var/.test(s) ? kinds.set(s, new Set()).get(s) : null);
  const mark = (it, kind) => { const s = it && it.arg && kind ? setFor(it.arg) : null; if (s) s.add(kind); };
  const chars = dvmFoldPage(ctx, () => exeSyscallCharacterArgs());
  const PROP_FIELDS = new Set(['obj_type', 'data1', 'data2', 'data3', 'quantity']);
  // Fields 19 to 40 are the character record's (GetField's second case).
  const CHAR_FIELDS = new Set(Object.keys(DVM_SYM.field || {}).filter(k => +k >= 19 && +k <= 40).map(k => DVM_SYM.field[k]));
  const plain = n => dvmPlainName(dvmBareOperand(n.arg));
  const weak = (it, kind) => { if (!(it && tested.has(it.arg) && DVM_THING_KINDS.has(kind))) mark(it, kind); };
  const owner = (it, f) => { if (PROP_FIELDS.has(f)) mark(it, 'prop'); else if (CHAR_FIELDS.has(f)) weak(it, 'character'); };
  const pass = it => it && it.arg ? { arg: it.arg } : it && it.kind ? { kind: it.kind } : null;
  const reduce = frame => {
    const st = [];
    for (const n of frame || []) {
      const pops = n.expect > 0 ? 0 : (DVM_POPS[n.op] || 0);
      if (n.groups && n.groups.length && (n.expect > 0 || !pops)) {
        const gs = n.groups.map(reduce), g0 = gs[0] || [];
        let gives = null;
        if (/^sys /.test(n.mn)) {
          const name = n.mn.slice(4), which = chars && chars.get(n.op), means = DVM_CALL_MEANS[name] || {};
          // New's flags: a prop with any of 0x1A is not on the map.
          const carried = name === 'New' && !(g0[0] && g0[0].num !== undefined && !(g0[0].num & 0x1A));
          g0.forEach((it, k) => {
            if (which && which.has(k)) mark(it, 'character');
            else if (!(carried && (k === 1 || k === 2))) weak(it, means[k]);
          });
          gives = DVM_CALL_GIVES[name] || null;
        }
        if (n.mn === 'call_resource') {
          const m = /0x([0-9A-F]+)\)?$/i.exec(String(n.arg || ''));
          if (m) calls.push({ rid: parseInt(m[1], 16), vals: g0.map(pass) });
        }
        if (n.mn === 'method') calls.push({ method: plain(n), vals: g0.map(pass) });
        if (n.mn === 'set_field') {
          owner(g0[0], plain(n));
          const v = gs[1] ? gs[1][0] : g0[1];
          mark(v, DVM_FIELD_MEANS[plain(n)]);
        }
        if (n.mn === 'set_local') {
          const s = dvmSlotName(dvmBareOperand(n.arg)), v = g0[0];
          if (s && /^Var/.test(s) && v) {
            if (v.arg) { setFor(s); copies.push([s, v.arg]); }
            else mark({ arg: s }, v.kind || (v.num ? 'number' : null));
          }
        }
        if (n.expect > 0) st.push({ kind: gives });
        continue;
      }
      if (!pops) {
        const g = n.mn === 'global' ? plain(n) : null;
        const it = { arg: n.mn === 'arg' || n.mn === 'local' ? dvmBareOperand(n.arg) : null, global: g, kind: /^(PlayerCharacter|CurrentCharacter)$/.test(g || '') ? 'character' : null };
        if (/^(byte|short|word)$/.test(n.mn)) { const v = dvmFoldNumber(dvmBareOperand(n.arg)); if (/^-?\d+$/.test(v)) it.num = +v; else if (/^(True|False)$/.test(v)) it.kind = 'truth'; }
        st.push(it);
        continue;
      }
      const ops = st.splice(Math.max(0, st.length - pops), pops);
      // A cast, and not an `is` test. The test checks what the argument is,
      // so a name taken from it reads as circular: "if the prop is a prop"
      // in 0xEB6 (the maintainer, 9 November 2026).
      if (n.op === 0x63 && /^Character$/i.test(plain(n))) { mark(ops[0], 'character'); st.push({ kind: 'character' }); continue; }
      if (n.op === 0x63 && /^Prop$/i.test(plain(n))) { st.push({ kind: 'prop' }); continue; }
      if (n.op === 0x62) { owner(ops[0], plain(n)); st.push({ kind: DVM_FIELD_MEANS[plain(n)] || null, field: plain(n) }); continue; }
      // The first operand of an index, and what a length is taken of, is a list.
      if (n.op === 0x46 || n.op === 0x5F) mark(ops[0], 'list');
      const infix = DVM_INFIX[n.op];
      if ((infix === '==' || infix === '!=') && ops.length === 2)
        for (const [a, b] of [[ops[0], ops[1]], [ops[1], ops[0]]]) if (b && (b.kind || b.num)) mark(a, b.kind || 'number');
      // What is taken from a character's health is damage.
      if (infix === '-' && ops[0] && ops[0].field === 'health') mark(ops[1], 'damage');
      // A sum, or a comparison by size, is done on numbers.
      const sum = /^[-+*\/%]$/.test(infix || '');
      if (sum || /^[<>]=?$/.test(infix || '')) for (const o of ops) mark(o, 'number');
      st.push(sum ? { kind: 'number' } : {});
    }
    return st;
  };
  reduce(forest);
  for (let again = true; again;) {
    again = false;
    for (const [s, v] of copies) for (const [to, from] of [[s, v], [v, s]]) {
      const a = kinds.get(to), b = kinds.get(from);
      if (a && b) for (const k of b) if (!a.has(k)) { a.add(k); again = true; }
    }
  }
  return { kinds, calls };
}
/* Every function's argument kinds, carried along the file's calls until
   nothing changes. A function is keyed "resid:offset", and a helper that
   `call_resource` reaches is the function at offset 0 of its resource.
   - Into the callee: an argument passed to a helper's input of one kind
     is of that kind too.
   - Into a method: an argument passed to a method is of the method input's
     kind, when that is one kind over all the classes. The default script of
     method n, 0x3000 plus n, is counted among the classes.
   - Back from the callers: a helper's input is of a kind when every call
     in the file passes something of that one kind. One call that passes a
     number, or something of no shown kind, leaves the input unnamed, so a
     helper called with a character and with a count is named for neither.
   The kinds are only added, so an input with signs of two kinds stays
   unnamed, as dvmProseArgNames has it. With the program open the table
   also has its character arguments, so a table built with the program
   and one built without it are kept apart. Built once per archive. */
function dvmArgKindTable(arc) {
  const chars = typeof exeSyscallCharacterArgs === 'function' ? (function () { try { return exeSyscallCharacterArgs(); } catch (e) { quiet(e); return null; } })() : null;
  return derivedTable(arc, 'argKinds' + (chars ? ' with the program' : ''), () => {
    const fns = new Map();
    const ctx = { arc };
    for (let subn = 0; subn < 256; subn++) {
      if (!arc.index[subn] || !arc.index[subn][0] || (typeof SCRIPT_SUBN !== 'undefined' && !SCRIPT_SUBN.has(subn))) continue;
      for (let i = 0, n = subindexCount(arc, subn); i < n; i++) {
        const resid = ((subn + 1) << 8) | i;
        let b, objs, named;
        try { const raw = getResourceBytes(arc, resid); if (!raw || !raw.length) continue; b = smartDecrypt(raw, resid).data; objs = dvmExtents(b, resid); named = dvmSlotNames(b, resid); } catch (e) { continue; }
        /* A method's first argument is the object it is called on (dvmReadRender's
           "it"), so its kind is the class's and not its uses'. A character's
           script reads the fields of the character's prop record, and a
           character passed on from there was named a prop (0xC81, a task,
           from 0x1829). The classes of prop type n are 0x1000 + n, and a
           character's script is 0x1800 + its number. Any other method's
           first argument has no kind. */
        const self = resid >= 0x1000 && resid < 0x1400 ? 'prop' : resid >= 0x1800 && resid < 0x1900 ? 'character' : null;
        for (const [st, en, kind] of objs) {
          if (kind !== 'function') continue;
          const seg = b.subarray(st, Math.min(en, b.length));
          if (seg.length < 3) continue;
          const slots = [];
          for (let k = 0; k < seg[1]; k++) slots.push('Arg' + k.toString(16).padStart(2, '0').toUpperCase());
          let f;
          try { f = Object.assign({ slots }, dvmArgKinds(dvmForest(dvmDisassembleFolded(seg, st).ops), slots, ctx)); }
          catch (e) { quiet(e, 'the argument kinds of 0x' + resid.toString(16)); continue; }
          f.method = named.get(st) || (st === 0 && (resid >> 8) === 0x30 && DVM_SYM.method[resid & 0xFF]) || null;
          if (named.has(st) && slots.length) { f.kinds.set('Arg00', new Set(self ? [self] : [])); f.fixed = 'Arg00'; }
          fns.set(resid + ':' + st, f);
        }
      }
    }
    const one = dvmOneKind;
    const methods = new Map();
    for (const f of fns.values()) if (f.method) (methods.get(f.method) || methods.set(f.method, []).get(f.method)).push(f);
    const methodKind = (name, k) => {
      const seen = new Set();
      for (const f of methods.get(name) || []) for (const x of f.kinds.get(f.slots[k]) || []) seen.add(x);
      return one(seen);
    };
    const callers = new Map();
    for (const f of fns.values()) for (const c of f.calls) if (c.rid !== undefined) (callers.get(c.rid) || callers.set(c.rid, []).get(c.rid)).push({ f, c });
    for (let round = 0; round < 12; round++) {
      let changed = false;
      const add = (f, slot, kind) => { const s = f.kinds.get(slot); if (s && kind && slot !== f.fixed && !s.has(kind)) { s.add(kind); changed = true; } };
      for (const f of fns.values()) for (const c of f.calls) {
        if (c.method) { c.vals.forEach((v, k) => { if (k && v && v.arg) add(f, v.arg, methodKind(c.method, k)); }); continue; }
        const h = fns.get(c.rid + ':0');
        if (h) c.vals.forEach((v, k) => { if (v && v.arg) { const to = h.kinds.get(h.slots[k]); add(f, v.arg, one(to) || (to && to.has('number') ? 'number' : null)); } });
      }
      for (const [rid, sites] of callers) {
        const h = fns.get(rid + ':0');
        if (!h) continue;
        h.slots.forEach((slot, k) => {
          let kind = null, ok = sites.length > 0;
          for (const { f, c } of sites) {
            const v = c.vals[k], kk = !v || v.kind === 'number' || v.kind === 'truth' ? null : v.kind || one(f.kinds.get(v.arg));
            if (!kk || (kind && kk !== kind)) { ok = false; break; }
            kind = kk;
          }
          if (ok) add(h, slot, kind);
        });
      }
      /* A method's second and later inputs are taken to be one thing in
         every class, since the same call is used for a prop of any class.
         So an input with no use in one class is named from the others.
         HasSkill and Learn are the exception. Each means two things by its
         caller. */
      for (const [name, list] of methods) if (name !== 'HasSkill' && name !== 'Learn') for (const f of list)
        f.slots.forEach((s, k) => { if (k) add(f, s, methodKind(name, k)); });
      if (!changed) break;
    }
    return fns;
  });
}
/* Names for a function's arguments, by what the function does with each
   (the maintainer, 8 November 2026: "Why does it have to be Arg00? That
   strikes me as not very readable"). The file gives an argument no name,
   so the name is the kind of thing the code treats it as:
   - a character when it goes into an argument the program reads as a
     character (exeSyscallCharacterArgs), is cast to Character, or is
     compared with PlayerCharacter or CurrentCharacter;
   - a prop when its obj_type, data1, data2, data3 or quantity is read or
     set;
   - what a number means where it is used: a skill, a square's x, a count
     (DVM_CALL_MEANS), or the field it is set into or compared with
     (DVM_FIELD_MEANS), since 23 December 2026.
   The name is "the input character" or "the input prop", and two of a kind
   are "the first input character" and "the second input character", in
   their order. An argument with signs of both, or of neither, is "input
   2" by its place, counted from 1 (dvmReadRender).

   A helper's input often has no use in the helper that shows its kind. It
   is passed on to another helper, or only the helper's callers show it
   (the handoff's `grimoire/script-views-38nbht`, 10 November 2026). So
   the kinds are also carried along calls through the whole file
   (dvmArgKindTable), and the uses in the function are joined with what
   its kinds in that table (ctx.resid and ctx.fnAt).

   A local is named the same way, without "input": "the character", "the
   second prop". One with no name stays Var00. Its number in the listings
   is the same, so a reader can find it there. Map of slot (Arg00) to name. */
function dvmProseArgNames(forest, slots, ctx) {
  const kinds = dvmArgKinds(forest, slots, ctx).kinds;
  const tab = ctx && typeof ctx.resid === 'number' && typeof ctx.fnAt === 'number'
    ? dvmFoldPage(ctx, () => dvmArgKindTable(ctx.arc).get(ctx.resid + ':' + ctx.fnAt)) : null;
  if (tab) for (const [s, set] of kinds) for (const k of tab.kinds.get(s) || []) set.add(k);
  const out = new Map(), count = {}, seen = {};
  const ORD = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
  const word = s => /^Var/.test(s) ? '' : 'input ';
  const list = [...kinds].map(([s, k]) => [s, dvmOneKind(k)]).filter(x => x[1]).sort((a, b) => a[0] < b[0] ? -1 : 1);
  for (const [s, kind] of list) { const w = word(s) + kind; count[w] = (count[w] || 0) + 1; }
  for (const [s, kind] of list) {
    const w = word(s) + kind, i = seen[w] = (seen[w] || 0) + 1;
    if (count[w] > ORD.length) continue;
    out.set(s, 'the ' + (count[w] > 1 ? ORD[i - 1] + ' ' : '') + w);
  }
  return out;
}
/* A named argument as the heading writes it: "a character", "an aspect", and
   a square's x or a figure such as health without an article. */
function dvmProseArgHead(name) {
  const m = /^the (?:(\w+) )?input (.+)$/.exec(name);
  if (!m) return name;
  if (m[1]) return name;
  return /^(x|y|text|damage|health|magic|body|reflex|mind|level|experience|training|nutrition|data[123])$/.test(m[2]) ? m[2]
    : (/^[aeiou]/.test(m[2]) ? 'an ' : 'a ') + m[2];
}
/* Every function of a resource, in words. The same extents, names and recovery
   as dvmStructureRender; a prose object is written as what it contains. */
function dvmReadRender(arc, b, resid, opts) {
  const extra = Object.assign({ resid }, opts || {});
  dvmContextResid = (typeof resid === 'number') ? resid : null;
  const objs = dvmExtents(b, resid);
  const slots = dvmSlotNames(b, resid);
  const hex4 = v => v.toString(16).padStart(4, '0').toUpperCase();
  const str = seg => decodeMacRoman(seg.filter(c => c));
  const out = [];
  for (const [st, en, kind] of objs) {
    const seg = b.subarray(st, Math.min(en, b.length));
    if (!seg.length) continue;
    const name = slots.get(st) || (st === 0 && kind === 'function' ? dvmFoldResourceName(resid) : null) || ('obj_' + hex4(st));
    if (kind !== 'function') {
      if (kind !== 'array' && kind !== 'table' && (dvmIsProse(seg) || dvmIsIdentifier(seg))) out.push({ at: st, name, prose: str(seg) });
      continue;
    }
    const ph = dvmProseHead(seg.subarray(3));
    if (ph && ph.bare) { out.push({ at: st, name, prose: str(ph.head) }); continue; }
    const r = dvmDisassembleFolded(seg, st);
    const args = [];
    for (let i = 0; i < seg[1]; i++) args.push('Arg' + i.toString(16).padStart(2, '0').toUpperCase());
    const answers = r.ops.filter(o => o[2] === 'conversation_response').length;
    if (answers) {
      const self = slots.has(st) && args.length ? 'Arg00' : null;
      const ctx = Object.assign({ label: t => 'L' + String(t).replace(/^0x/i, '').toUpperCase().padStart(4, '0'), arc, notes: [], asProse: true, self }, extra);
      let clauses = null;
      try { clauses = dvmProseConversation(dvmStatementList(dvmForest(r.ops), st), ctx); } catch (e) { clauses = null; }
      out.push({ at: st, name, args: self ? ['it'].concat(args.slice(1)) : args, answers, clauses,
                 summary: clauses ? 'answers ' + answers + ' prompt' + (answers === 1 ? '' : 's') : '', self: !!self, bad: r.bad || 0, ops: r.ops });
      continue;
    }
    /* A method is reached through its class's table, and the engine calls it
       with the object it is called on first: TInterp::DoInterp pushes its
       first address as the first argument and DoInterp0 finds the method
       by that address's class. So in a method Arg00 is "it". A resource
       that is one function is a helper, called with whatever it is given. */
    const self = slots.has(st) && args.length ? 'Arg00' : null;
    /* A method's second argument is named where the engine's calls show
       what it is, and nowhere else. Method 10, UseOn: TGameSys::UseOnCommand
       (thing, target) calls DoInterp(10, thing, 0x40000000 | target), the
       second a prop the player chose -- "the target". Method 21, GetMessage:
       every caller is a signal's sender -- TGameSys::SendSignal passes the
       signal it was given, TGameViewer::DoTicks, TSpellFX::PassTime and
       RemoveAllAbility pass 32 and 64, TGremlin::OnSignal passes the one it
       received -- so it is "the signal". Methods 13 and 14, Wear and UnWear:
       TGameSys::WieldCommand passes the item and then the character wielding
       it -- "the wearer". Read off a scan of every call into TInterp::DoInterp
       by method number on 25 September 2026 (the notes, *The engine's names
       for a method's second argument*). HasSkill's, Learn's, PutInside's and
       the rest are whatever each engine call passes and are not named. */
    const ARG2 = { 10: 'the target', 21: 'the signal', 13: 'the wearer', 14: 'the wearer' };
    const methodNo = Object.keys(ARG2).find(k => DVM_SYM.method[k] === name);
    const target = self && methodNo !== undefined && args.length > 1 ? 'Arg01' : null;
    const ctx = Object.assign({ label: t => 'L' + String(t).replace(/^0x/i, '').toUpperCase().padStart(4, '0'), arc, notes: [], asProse: true, self, target, targetName: target ? ARG2[methodNo] : null, fnAt: st }, extra);
    const forest = dvmForest(r.ops);
    const named = dvmProseArgNames(forest, args.filter(a => a !== self && a !== target), ctx);
    // An argument with no name from its uses is "input 2", by its place.
    args.forEach((a, k) => { if (a !== self && a !== target && !named.has(a)) named.set(a, 'input ' + (k + 1)); });
    if (named.size) ctx.subst = named;
    const stmts = dvmStatementList(forest, st);
    const rec = dvmRecoverStructure(stmts);
    const loops = dvmLoopExits(rec.tree, ctx);
    ctx.notes.length = 0;
    const clauses = dvmProseTree(rec.tree, ctx, loops);
    /* The compiler ends every function with `return 0`, reached or not
       (the maintainer asked how Look could return twice: it cannot). A bare
       return straight after another at the top, with nothing jumping to it,
       is never run, so it is not written and not counted in what the function
       returns. */
    {
      const jumped = new Set();
      for (const s of stmts) for (const t of s.targets) jumped.add(t);
      for (let i = 1; i < clauses.length; i++) {
        const c = clauses[i], prev = clauses[i - 1];
        if (prev.returns !== undefined && !prev.kids && c.returns !== undefined && !c.kids && !jumped.has(c.at)) { clauses.splice(i, 1); i--; }
      }
    }
    // The heading gives a named argument as what it is, "a character", and
    // the sentences as "the input character".
    const proseText = args.map((a, k) => a === self ? 'it' : a === target ? ctx.targetName : dvmProseArgHead(named.get(a) || a));
    out.push({ at: st, name, args: proseText, clauses, summary: dvmProseSummary(clauses),
               self: !!self, bad: r.bad || 0, tree: rec.tree, ops: r.ops });
  }
  return out;
}

