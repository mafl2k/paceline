// The accounts conversion (captain accounts spec, Migration): every club's address, in `clubs` and
// `trash`, becomes a person with the Club role in its clubs. Meant as a schema step with a backup
// (db.mjs) and for imported clubs; it runs in the caller's transaction, only through SQL on the
// connection it is given: nothing here opens paceline.db through fs.
//   - one person per address (case ignored): an existing people row with it, else a new one named
//     "Captain" with the oldest club's spelling and createdAt, confirmed when one of its clubs is
//     active or trashed
//   - a Discord link goes to a person: per Discord id the newest link wins (a tie: the lower cid), a
//     person keeps its newest won link; a club whose link went to another person logs
//     'discord-moved' (label: that person's name), one whose person kept another link
//     'discord-replaced'
//   - a club's devices move to its person with `cid` added (a person keeps its 10 newest by
//     usedAt); a trashed club's are dropped
//   - every club gets `members` (its person, Club), `invites: []` and `startedBy`; loses `email`,
//     `discord`, `discordOff`, its address-change tokens (kind 'email', and 'confirm' with
//     action 'email') and its delete confirmations without `by` (all from before accounts: they
//     name nobody, so they could never work); link tokens stay
import {addLog} from './club.mjs';
import {newPerson, personDamage} from './people.mjs';
import {MAX_DEVICES} from './devices.mjs';
import {randomId} from './ids.mjs';

const PREFIX = 'paceline-server: paceline.db: schema 6 (accounts):';

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const iso = ms => new Date(ms).toISOString();
const isDevice = tk => isObject(tk) && tk.kind === 'device';
const isAddressToken = tk => isObject(tk) && (tk.kind === 'email' || (tk.kind === 'confirm' && tk.action === 'email'));
// a delete confirmation from before accounts: it names nobody (`by`), so it could never work again
const isOldDeleteLink = tk => isObject(tk) && tk.kind === 'confirm' && tk.action === 'delete' && (tk.by === undefined || tk.by === null);
// an unreadable time counts as long ago
const msOf = at => Date.parse(at) || 0;
// the oldest first; an unreadable createdAt last
const created = c => {
    const t = Date.parse(c.createdAt);
    return Number.isNaN(t) ? Infinity : t;
};


// The rows to convert: JSON, club-shaped, with an address. Others are left alone and warned; a row
// without `email` is converted already and skipped.
function rowsToConvert(sql, warn) {
    const rows = [];
    for (const table of ['clubs', 'trash']) {
        for (const {cid, json} of sql.prepare(`SELECT cid, json FROM ${table} ORDER BY cid`).all()) {
            let c;
            try {
                c = JSON.parse(json);
            } catch {
                warn(`${PREFIX} ${table} row ${cid} is not JSON; left as it is`);
                continue;
            }
            if (!isObject(c) || !isObject(c.teams) || !isObject(c.sheets)) {
                warn(`${PREFIX} ${table} row ${cid} is not club-shaped; left as it is`);
                continue;
            }
            if (c.email === undefined) {
                continue;
            }
            if (typeof c.email !== 'string') {
                warn(`${PREFIX} ${table} row ${cid} has an address that is no text; left as it is`);
                continue;
            }
            rows.push({table, cid, c});
        }
    }
    return rows;
}


// Converts the rows, in the caller's transaction. `now` is epoch ms. Returns {people, clubs,
// trashed}: the people rows written (inserted or updated) and the club rows rewritten; logs one
// line when anything changed.
export function accountsStep(sql, {now, log = console.log, warn = console.warn}) {
    const rows = rowsToConvert(sql, warn);
    if (!rows.length) {
        return {people: 0, clubs: 0, trashed: 0};
    }

    // the people there are already (an import into a database that has some): by address, the
    // first by pid
    const persons = new Map();      // pid -> {p, isNew, changed}
    const byAddress = new Map();    // lower-cased address -> pid
    const taken = new Set();
    for (const {pid, json} of sql.prepare('SELECT pid, json FROM people ORDER BY pid').all()) {
        taken.add(pid);
        let p;
        try {
            p = JSON.parse(json);
        } catch {
            p = null;
        }
        if (personDamage(p, pid) !== null) {
            warn(`${PREFIX} people row ${pid} is damaged; left as it is`);
            continue;
        }
        persons.set(pid, {p, isNew: false, changed: false});
        if (!byAddress.has(p.email.toLowerCase())) {
            byAddress.set(p.email.toLowerCase(), pid);
        }
    }
    const freshId = () => {
        let id;
        do {
            id = randomId(10);
        } while (taken.has(id));
        taken.add(id);
        return id;
    };

    // 1. one person per address
    const groups = new Map();
    for (const row of rows) {
        const key = row.c.email.toLowerCase();
        if (!groups.has(key)) {
            groups.set(key, []);
        }
        groups.get(key).push(row);
    }
    for (const [key, group] of groups) {
        let pid = byAddress.get(key);
        if (pid === undefined) {
            const oldest = [...group].sort((a, b) => (created(a.c) - created(b.c)) || (a.cid < b.cid ? -1 : 1))[0];
            const confirmed = group.some(r => r.table === 'trash' || r.c.status === 'active');
            const p = newPerson({id: freshId(), name: 'Captain', email: oldest.c.email, now, confirmed});
            if (typeof oldest.c.createdAt === 'string') {
                p.createdAt = oldest.c.createdAt;
            }
            pid = p.id;
            persons.set(pid, {p, isNew: true, changed: true});
            byAddress.set(key, pid);
        }
        persons.get(pid).changed = true;
        for (const row of group) {
            row.pid = pid;
        }
    }

    // 2. Discord: the links on the clubs and on the people there are already
    const candidates = [];
    for (const row of rows) {
        const d = row.c.discord;
        if (isObject(d) && typeof d.id === 'string' && d.id !== '' && typeof d.at === 'string') {
            candidates.push({cid: row.cid, pid: row.pid, id: d.id, at: d.at, row});
        }
    }
    for (const [pid, {p}] of persons) {
        if (p.discord) {
            candidates.push({cid: null, pid, id: p.discord.id, at: p.discord.at, row: null});
        }
    }
    // newer first, then the lower cid (a person's own link before any club's)
    const before = (a, b) => (msOf(b.at) - msOf(a.at)) || ((a.cid ?? '') < (b.cid ?? '') ? -1 : 1);
    const winner = new Map();       // Discord id -> candidate
    for (const x of [...candidates].sort(before)) {
        if (!winner.has(x.id)) {
            winner.set(x.id, x);
        }
    }
    const kept = new Map();         // pid -> candidate
    for (const x of [...winner.values()].sort(before)) {
        if (!kept.has(x.pid)) {
            kept.set(x.pid, x);
        }
    }
    for (const [pid, entry] of persons) {
        if (!entry.changed && !entry.p.discord) {
            continue;
        }
        const k = kept.get(pid);
        const discord = k ? {id: k.id, at: k.at} : null;
        if (JSON.stringify(discord) !== JSON.stringify(entry.p.discord)) {
            entry.p.discord = discord;
            entry.changed = true;
        }
    }
    for (const x of candidates) {
        const w = winner.get(x.id);
        let entry = null;
        if (w.pid !== x.pid) {
            entry = {at: iso(now), what: 'discord-moved', label: persons.get(w.pid).p.name};
        } else if (kept.get(x.pid).id !== x.id) {
            entry = {at: iso(now), what: 'discord-replaced'};
        }
        if (entry === null) {
            continue;
        }
        if (x.row === null) {
            warn(`${PREFIX} person ${x.pid}: its Discord link went to another person's club`);
        } else if (Array.isArray(x.row.c.log)) {
            addLog(x.row.c, entry);
        }
    }

    // 3. devices: from an active or pending club to its person, with the club's id
    for (const row of rows) {
        if (row.table === 'clubs' && Array.isArray(row.c.tokens)) {
            const p = persons.get(row.pid).p;
            for (const tk of row.c.tokens.filter(isDevice)) {
                p.tokens.push({...tk, cid: row.cid});
            }
        }
    }
    for (const [pid, {p, changed}] of persons) {
        const devices = p.tokens.filter(isDevice);
        if (!changed || devices.length <= MAX_DEVICES) {
            continue;
        }
        const keep = new Set([...devices].sort((a, b) => msOf(b.usedAt) - msOf(a.usedAt)).slice(0, MAX_DEVICES));
        p.tokens = p.tokens.filter(tk => !isDevice(tk) || keep.has(tk));
        warn(`${PREFIX} person ${pid}: ${devices.length - MAX_DEVICES} devices over the ${MAX_DEVICES} dropped (the oldest used)`);
    }

    // 4. every club: its member, no address
    for (const {c, pid} of rows) {
        c.members = [{pid, role: 'club', teams: [], at: c.confirmedAt ?? c.createdAt ?? iso(now)}];
        c.invites = [];
        c.startedBy = pid;
        delete c.email;
        delete c.discord;
        delete c.discordOff;
        if (Array.isArray(c.tokens)) {
            c.tokens = c.tokens.filter(tk => !isDevice(tk) && !isAddressToken(tk) && !isOldDeleteLink(tk));
        }
    }

    // 5. the writes
    const counts = {people: 0, clubs: 0, trashed: 0};
    const update = {clubs: sql.prepare('UPDATE clubs SET json = ? WHERE cid = ?'), trash: sql.prepare('UPDATE trash SET json = ? WHERE cid = ?')};
    for (const {table, cid, c} of rows) {
        update[table].run(JSON.stringify(c), cid);
        counts[table === 'clubs' ? 'clubs' : 'trashed']++;
    }
    const insPerson = sql.prepare('INSERT INTO people (pid, json) VALUES (?, ?)');
    const updPerson = sql.prepare('UPDATE people SET json = ? WHERE pid = ?');
    for (const [pid, {p, isNew, changed}] of persons) {
        if (isNew) {
            insPerson.run(pid, JSON.stringify(p));
        } else if (changed) {
            updPerson.run(JSON.stringify(p), pid);
        } else {
            continue;
        }
        counts.people++;
    }
    log(`${PREFIX} ${counts.people} people for ${counts.clubs} clubs and ${counts.trashed} trashed clubs`);
    return counts;
}
