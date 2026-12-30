"""Builds src/shared/npc-spells.ts from a Quarm database dump (and the quest scripts, if given).

Usage: python scripts/build-npc-spells.py <quarm.sql> [quests-dir]

- NPC_CAST_TIMES: in-combat cast times per NPC name. The log only says "X begins to cast a spell."
- TANK_DEBUFFS: NPC spells that cut your threat, slow your attacks or strip a lot of armor, keyed by
  the message you see when one lands.
- TANK_DEBUFF_SPELLS: the same debuffs by spell name, for Zeal's buff list.
"""
import collections, json, os, re, sys


s=open(sys.argv[1],encoding='utf8',errors='replace').read()
def cols(t):
    m=re.search(r'CREATE TABLE `%s` \((.*?)\n\)'%t,s,re.S);return re.findall(r'^\s*`(\w+)`',m[1],re.M)
def rows(t):
    out=[];c=cols(t)
    for m in re.finditer(r'INSERT INTO `%s`(?: \([^)]*\))? VALUES'%t,s):
        i=m.end();cur=None
        n=len(s)
        while True:
            ch=s[i]
            if ch in ' \n\r,': i+=1;continue
            if ch==';': break
            assert ch=='(',(t,s[i:i+50])
            i+=1;cur=[]
            while True:
                if s[i]=="'":
                    j=i+1;b=[]
                    while s[j]!="'" or s[j+1]=="'":
                        if s[j]=='\\' or s[j]=="'": j+=1
                        b.append(s[j]);j+=1
                    cur.append(''.join(b));i=j+1
                else:
                    j=i
                    while s[j] not in ',)': j+=1
                    v=s[i:j].strip()
                    cur.append(None if v=='NULL' else float(v) if '.' in v else int(v));i=j
                if s[i]==')': i+=1;break
                i+=1
                while s[i]==' ': i+=1
            assert len(cur)==len(c),(t,len(cur),len(c))
            out.append(dict(zip(c,cur)))
    return out
d={t:rows(t) for t in ('npc_types','npc_spells','npc_spells_entries','spells_new')}

SPELL = {x['id']: x for x in d['spells_new']}
LISTS = {x['id']: x for x in d['npc_spells']}
ENTRIES = collections.defaultdict(list)
for e in d['npc_spells_entries']:
    ENTRIES[e['npc_spells_id']].append(e)
TYPE_BUFF = 8          # out-of-combat buffs
# Rejuvenation (a heal) also says "You slow down.", but so do the enchanter slows NPCs use.
IGNORE_HARMLESS = {'You slow down.'}
LEVEL = 60             # typical raid caster, for level-scaled values

def norm(n):
    return re.sub(r'\d+$', '', n.replace('#', '').replace('_', ' ')).strip().lower()

# ── cast times ──
times = collections.defaultdict(set)
for n in d['npc_types']:
    sid, seen = n['npc_spells_id'], set()
    while sid in LISTS and sid not in seen:
        seen.add(sid)
        for e in ENTRIES[sid]:
            x = SPELL.get(e['spellid'])
            if x and e['minlevel'] <= n['level'] <= e['maxlevel'] and e['type'] != TYPE_BUFF:
                times[norm(n['name'])].add(x['cast_time'])
        sid = LISTS[sid]['parent_list']
groups = collections.defaultdict(list)
for name, t in times.items():
    groups[tuple(sorted(t))].append(name)

# ── debuffs ──
used = {e['spellid'] for e in d['npc_spells_entries']}
for n in LISTS.values():
    used |= {n['attack_proc'], n['range_proc'], n['defensive_proc']}
if len(sys.argv) > 2:
    for r, _, fs in os.walk(sys.argv[2]):
        for f in fs:
            if f.endswith(('.lua', '.pl')):
                txt = open(os.path.join(r, f), encoding='utf8', errors='replace').read()
                used |= {int(m) for m in re.findall(r'(?:CastSpell|SpellFinished)\s*\(\s*(\d+)', txt, re.I)}

def value(x, i):
    """Mob::CalcSpellEffectValue_formula, for the formulas these spells use."""
    b, mx, f = x[f'effect_base_value{i}'], x[f'max{i}'], x[f'formula{i}']
    add = {101: LEVEL // 2, 102: LEVEL, 103: LEVEL * 2, 104: LEVEL * 3, 105: LEVEL * 4, 108: LEVEL // 3,
           109: LEVEL // 4, 110: LEVEL // 6, 119: LEVEL // 8, 121: LEVEL // 3}.get(f, 0)
    down = mx != 0 and mx < b
    v = (b - add) if down or b < 0 else b + add
    return (max(v, mx) if down else min(v, mx) if mx and b > 0 else v)

def effects(x):
    fx = {}
    for i in range(1, 13):
        e, v = x[f'effectid{i}'], value(x, i)
        if e in (11, 98, 119) and 0 < v < 100:
            fx['slow'] = max(fx.get('slow', 0), 100 - v)
        elif e in (114, 130) and v < 0:
            fx['threat'] = max(fx.get('threat', 0), -v)
        elif e == 1 and v <= -200:
            fx['armor'] = max(fx.get('armor', 0), -v)
    return fx if x['goodEffect'] == 0 and max(fx.get('slow', 0), fx.get('threat', 0), fx.get('armor', 0)) >= 5 else {}

def duration_sec(x):
    """CalcBuffDuration_formula at LEVEL, in seconds. Only a fallback for when no fade message arrives."""
    f, n, L = x['buffdurationformula'], x['buffduration'], LEVEL
    t = {1: L // 2, 2: L // 2 + 5, 3: L * 30, 4: 50, 5: 2, 6: L // 2 + 2, 7: L, 8: L + 10, 9: L * 2 + 10, 10: L * 3 + 10,
         11: L * 30 + 90}.get(f, n)
    return (min(t, n) if n else t) * 6

by_text = collections.defaultdict(list)
for x in SPELL.values():
    if x['cast_on_you'].strip() and (x['id'] in used or x['goodEffect']):
        by_text[x['cast_on_you'].strip()].append(x)
harmless_fades = {x['spell_fades'].strip() for x in SPELL.values()}
debuffs = []
for text, xs in sorted(by_text.items()):
    fx = [effects(x) for x in xs]
    if not any(fx):
        continue
    if text in IGNORE_HARMLESS:
        xs, fx = zip(*[(x, f) for x, f in zip(xs, fx) if f])
    if not all(fx):
        print('dropped, harmless spells share the message:', text, [(x['name'], f) for x, f in zip(xs, fx)])
        continue
    out = {'text': text, 'spells': sorted({x['name'] for x in xs}), 'fades': sorted({x['spell_fades'].strip() for x in xs if x['spell_fades'].strip()}),
           'sec': max(map(duration_sec, xs))}
    if text in harmless_fades:
        out['needsCast'] = True     # e.g. Selo's run speed song wearing off: "You slow down."
    for k in ('threat', 'slow', 'armor'):
        vals = [f.get(k, 0) for f in fx]
        if max(vals):
            out[k] = max(vals)
            if min(vals) != max(vals):
                out['upTo'] = True      # several spells share the message; the value is the worst of them
    debuffs.append(out)
print('dropped, no message:', [x['name'] for x in SPELL.values() if x['id'] in used and effects(x) and not x['cast_on_you'].strip()])

# By name: every variant of the spell that can end up in the buff list, harmless ones included.
by_name = collections.defaultdict(list)
for x in SPELL.values():
    if x['id'] in used or x['goodEffect']:
        by_name[x['name']].append(effects(x))
named = {}
for name, fx in sorted(by_name.items()):
    if any(fx):
        named[name] = {k: max(f.get(k, 0) for f in fx) for k in ('threat', 'slow', 'armor') if any(k in f for f in fx)}
        if any(f != fx[0] for f in fx):
            named[name]['upTo'] = True

js = lambda v: json.dumps(v, ensure_ascii=False)
with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), '../src/shared/npc-spells.ts'), 'w', encoding='utf8', newline='\n') as o:
    o.write('// Generated by scripts/build-npc-spells.py from the Quarm database. Do not edit by hand.\n\n')
    o.write('/** [cast times in ms, NPC names (lower case)]. 0 = instant. */\n')
    o.write('const CAST_GROUPS: [number[], string[]][] = [\n')
    for t, names in sorted(groups.items()):
        o.write(f'  [{js(list(t))}, {js(sorted(names))}],\n')
    o.write(''']

export const NPC_CAST_TIMES: ReadonlyMap<string, readonly number[]> =
  new Map(CAST_GROUPS.flatMap(([times, names]) => names.map(n => [n, times] as [string, number[]])))

export interface DebuffEffects {
  /** Percent less threat / percent slower attacks / armor class removed. */
  threat?: number
  slow?: number
  armor?: number
  /** Several spells share the message or name, so the numbers are the worst case. */
  upTo?: boolean
}

export interface TankDebuff extends DebuffEffects {
  /** Message shown when it lands on you. */
  text: string
  /** Spells with this message. */
  spells: string[]
  fades: string[]
  /** Longest it can last, for when no fade message arrives. */
  sec: number
  /** A harmless spell wearing off prints the same line: only trust it right after an NPC's cast. */
  needsCast?: boolean
}

export const TANK_DEBUFFS: TankDebuff[] = [
''')
    for b in debuffs:
        o.write(f'  {js(b)},\n')
    o.write(']\n\nexport const TANK_DEBUFF_SPELLS: ReadonlyMap<string, DebuffEffects> = new Map<string, DebuffEffects>([\n')
    for name, fx in named.items():
        o.write(f'  {js([name, fx])},\n')
    o.write('])\n')
print(len(times), 'casters,', len(debuffs), 'debuff messages,', len(named), 'debuff spells')
