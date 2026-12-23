/**
 * state.js — reduces the gateway's live slots to one indicator state. Pure
 * JavaScript, covered by tests/test-state.js.
 *
 * States, highest priority first: stopped (on purpose), auth (token
 * rejected), offline, error (critical notice or an MCP server that failed),
 * attention (a question, an approval, or an MCP sign-in waits on you), busy,
 * idle.
 */

export const STATE = Object.freeze({
    STOPPED: 'stopped',
    OFFLINE: 'offline',
    AUTH: 'auth',
    ERROR: 'error',
    ATTENTION: 'attention',
    BUSY: 'busy',
    IDLE: 'idle'
});

const PRIORITY = {
    stopped: 7,
    offline: 6,
    auth: 5,
    error: 4,
    attention: 3,
    busy: 2,
    idle: 1
};

export const ICON_NAME = Object.freeze({
    stopped: 'kiro-crew-stopped-symbolic',
    offline: 'kiro-crew-error-symbolic',
    auth: 'kiro-crew-error-symbolic',
    error: 'kiro-crew-error-symbolic',
    attention: 'kiro-crew-attention-symbolic',
    busy: 'kiro-crew-busy-symbolic',
    idle: 'kiro-crew-idle-symbolic'
});

export const STYLE_CLASS = Object.freeze({
    stopped: 'kiro-crew-icon kiro-crew-stopped',
    offline: 'kiro-crew-icon kiro-crew-error',
    auth: 'kiro-crew-icon kiro-crew-auth',
    error: 'kiro-crew-icon kiro-crew-error',
    attention: 'kiro-crew-icon kiro-crew-attention',
    busy: 'kiro-crew-icon kiro-crew-busy',
    idle: 'kiro-crew-icon kiro-crew-idle'
});

function nonEmptyList(value) {
    return Array.isArray(value) && value.length > 0;
}

/** Did an MCP server of this session fail to start? `failed` lists their names. */
function reportHasError(report) {
    return nonEmptyList(report?.failed);
}

/** Does an MCP server of this session wait for you to sign in? */
function reportAwaitsAuth(report) {
    return nonEmptyList(report?.awaiting_auth);
}

/**
 * Why a slot waits on you, when the menu should say so: 'mcp-auth',
 * 'sign-in' (a turn was cut short because the Kiro sign-in lapsed) or null.
 */
export function slotHint(slot) {
    if (!slot || reportHasError(slot.mcp_report) || slot.pending_approval || slot.needs_input) return null;
    if (reportAwaitsAuth(slot.mcp_report)) return 'mcp-auth';
    return slot.interrupted_by_sign_in ? 'sign-in' : null;
}
/**
 * What a pending tool approval asks for, from the slot's pending_approval_info.
 * `tool` is empty when the gateway gave no description; `irreversible` marks a
 * cloud command the gateway holds for you (soft_confirm).
 * @returns {?{id: string, tool: string, irreversible: boolean, why: string}} null when nothing is pending
 */
export function approvalInfo(slot) {
    if (!slot?.pending_approval) return null;
    const raw = slot.pending_approval_info;
    const info = raw && typeof raw === 'object' ? raw : {};
    const str = v => (typeof v === 'string' ? v.trim() : '');
    return {
        id: str(info.request_id) || `${slot.key ?? ''}:${slot.turn_gen ?? ''}`,
        tool: str(info.tool) || str(info.tool_input),
        irreversible: Boolean(str(info.soft_confirm)),
        why: str(info.soft_confirm_why)
    };
}
/** Should this slot's events stay off the desktop (a chat the dashboard muted)? */
export function slotMuted(slot) {
    return Boolean(slot?.muted);
}
/** Milliseconds the slot's current run has lasted at `now` (epoch ms), or null when it has none. */
export function slotElapsedMs(slot, now) {
    const t = slot?.run_started_ts;
    if (!slotIsWorking(slot ?? {}) || typeof t !== 'number' || !Number.isFinite(t)) return null;
    const ms = now - t * 1000;
    return ms >= 0 ? ms : null;
}
/** A short duration: "45s", "3m", "1h 05m". */
export function formatElapsed(ms) {
    const s = Math.floor(ms / 1000);
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m`;
    return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}
/** 'failed' (the newest unread turn ended in an error), 'unread' or null. */
export function slotUnread(slot) {
    if (!slot || slotIsWorking(slot)) return null;
    if (slot.unread_failed) return 'failed';
    return slot.unread_ts ? 'unread' : null;
}
/**
 * Credits spent today from a GET /api/usage/kiro body, or null when the
 * gateway has no figure for the day.
 */
export function creditsToday(usage) {
    const day = usage?.local_day;
    const hist = usage?.sessions?.daily_history;
    if (typeof day !== 'string' || !Array.isArray(hist)) return null;
    const entry = hist.find(h => h?.date === day);
    const c = Number(entry?.credits);
    return Number.isFinite(c) ? c : null;
}

/**
 * Is this slot working? Its own turn, background subagents running or queued,
 * queued prompts, or a compaction holding the session — `running` alone is
 * only the main agent's turn.
 */
function slotIsWorking(slot) {
    return Boolean(
        slot.running ||
        slot.subagents_running ||
        slot.compacting ||
        (Number(slot.subagents_queued) || 0) > 0 ||
        (Number(slot.queue_depth) || 0) > 0
    );
}

/**
 * One slot's own state. The menu dots and the ghost share this rule, so the
 * ghost is always the worst dot. Attention means the session is blocked on
 * you: a question, a tool approval, or an MCP server waiting for your sign-in.
 * `has_options` (quick-reply chips left on finished turns) and `interrupted`
 * don't count.
 */
export function slotState(slot) {
    if (!slot || typeof slot !== 'object') return STATE.IDLE;
    if (reportHasError(slot.mcp_report)) return STATE.ERROR;
    // A conductor's ledger can hold an item that waits on you (a worker's
    // approval or a question) while no live turn shows it.
    if (
        slot.pending_approval ||
        slot.needs_input ||
        reportAwaitsAuth(slot.mcp_report) ||
        (Number(slot.crew_work?.person) || 0) > 0
    )
        return STATE.ATTENTION;
    // A conductor between turns, still looping over its workers, is working.
    if (slotIsWorking(slot) || slot.crew_work?.conductor_looping === true) return STATE.BUSY;
    return STATE.IDLE;
}

/** The live key of the session that created this one (a conductor's worker), or ''. */
function parentKey(slot) {
    const p = slot?.parent?.key ?? slot?.parent?.slot ?? (slot?.lineage_minted ? slot?.created_by : '');
    return typeof p === 'string' ? slotName(p) : '';
}

/**
 * Every session below `root` (workers, and the workers of sub-conductors), in
 * the order the slots arrive, each with its depth (1 = created by root).
 * @returns {Array<{slot: object, depth: number}>}
 */
export function descendants(root, slots = []) {
    const kids = new Map();
    for (const s of slots) {
        const p = parentKey(s);
        if (!p) continue;
        if (!kids.has(p)) kids.set(p, []);
        kids.get(p).push(s);
    }
    const out = [];
    const seen = new Set([slotName(root?.key)]);
    const walk = (key, depth) => {
        for (const s of kids.get(key) ?? []) {
            const name = slotName(s.key);
            if (seen.has(name)) continue;
            seen.add(name);
            out.push({slot: s, depth});
            walk(name, depth + 1);
        }
    };
    walk(slotName(root?.key), 1);
    return out;
}

/**
 * Aggregate the whole picture into one state.
 * @param {object} o
 * @param {boolean} o.online          gateway reachable
 * @param {Array}   o.slots           live slot dicts from the ws "slots" frame
 * @param {boolean} o.criticalNotice  a critical notification is active
 * @param {boolean} o.authError       last connect/request got 401/403
 * @param {boolean} o.stopped         the gateway was stopped on purpose
 * @returns {string} one of STATE.*
 */
export function aggregateState({
    online,
    slots = [],
    criticalNotice = false,
    authError = false,
    stopped = false
}) {
    // Stopped on purpose is not a fault, whatever the dead socket left behind.
    if (stopped) return STATE.STOPPED;
    // A rejected token reads as "fix your token", not as an outage.
    if (authError) return STATE.AUTH;
    if (!online) return STATE.OFFLINE;
    let best = STATE.IDLE;
    const bump = s => {
        if (PRIORITY[s] > PRIORITY[best]) best = s;
    };
    if (criticalNotice) bump(STATE.ERROR);
    for (const slot of slots) bump(slotState(slot));
    return best;
}

/**
 * The dashboard's `sid` for a session key. /api/sessions returns history
 * stems where the surface prefix's ":" became "_", and /chat?sid= accepts
 * only the bare slot id:
 *   "dashboard:chat-8-1"            -> "chat-8-1"   (live key, ":" form)
 *   "dashboard_chat-8-1"            -> "chat-8-1"   (history stem, "_" form)
 *   "dashboard_dashboard_chat-8-1"  -> "chat-8-1"   (resume round-trip stem)
 *   "slack:1712793600.1"            -> "1712793600.1"
 * A key with no known prefix is returned unchanged.
 */
const SURFACES = 'dashboard|slack|cron|discord|telegram|webex|teams|whatsapp|imessage|feishu';
export function slotName(key) {
    let s = String(key ?? '');
    // Collapse a doubled resume stem first.
    s = s.replace(/^dashboard_dashboard_/, '');
    // Strip a "<surface>:" prefix (live key form).
    s = s.replace(/^[a-z]+:/, '');
    // Strip a single "<surface>_" safe-key stem (history file form).
    s = s.replace(new RegExp(`^(${SURFACES})_`), '');
    return s;
}

/** Last activity in epoch ms (the gateway sends ISO-8601); unknown sorts last. */
export function slotRecency(slot) {
    for (const v of [slot?.last_activity_ts, slot?.last_turn_ts, slot?.last_ts]) {
        if (typeof v === 'number' && Number.isFinite(v)) return v;
        if (typeof v === 'string' && v) {
            const t = Date.parse(v);
            if (Number.isFinite(t)) return t;
        }
    }
    return -Infinity;
}

/** Key of the slot a left click opens for this aggregate, or null for the dashboard. */
export function targetSlotKey(aggregate, slots = []) {
    const want = {
        [STATE.ERROR]: s => slotState(s) === STATE.ERROR,
        [STATE.ATTENTION]: s => slotState(s) === STATE.ATTENTION,
        [STATE.BUSY]: s => slotState(s) === STATE.BUSY
    }[aggregate];
    if (!want) return null;
    const matches = slots.filter(want);
    if (matches.length === 0) return null;
    // Most recently active wins.
    let best = matches[0];
    for (const s of matches) {
        if (slotRecency(s) > slotRecency(best)) best = s;
    }
    return best.key ?? null;
}

/** Sessions a stop or restart would interrupt: working or waiting on you. */
export function activeSessionCount(slots = []) {
    let n = 0;
    for (const s of slots) {
        const st = slotState(s);
        if (st === STATE.BUSY || st === STATE.ATTENTION) n++;
    }
    return n;
}

// Most worker rows shown under one conductor.
const MAX_NESTED_ROWS = 10;

/**
 * Menu rows from the recent sessions and the live slots. A busy live slot
 * missing from the recent list is pinned on top, so the ghost's state always
 * matches a visible dot.
 * @param {number} now epoch ms, for the elapsed time of a working row
 * @returns {Array<{key: string, title: string, state: string, hint: ?string,
 *   elapsed: ?string, unread: ?string, depth: number, workers: ?object}>}
 *   hint: see slotHint(); elapsed: formatElapsed() of a working row;
 *   unread: see slotUnread(); depth: 0 for a listed session, 1+ for a worker
 *   shown under it; workers: {busy, attention, error, total} of a conductor.
 *   A conductor's state is the worst of its own and its workers'.
 */
export function menuRows(sessions = [], slots = [], now = Date.now()) {
    const extra = live => {
        const ms = live ? slotElapsedMs(live, now) : null;
        return {elapsed: ms === null ? null : formatElapsed(ms), unread: live ? slotUnread(live) : null};
    };
    const rowOf = (live, key, title) => ({
        key,
        title: live?.title || title || slotName(key),
        state: live ? slotState(live) : STATE.IDLE,
        hint: live ? slotHint(live) : null,
        depth: 0,
        workers: null,
        ...extra(live)
    });
    const liveByKey = new Map(slots.map(s => [slotName(s.key), s]));
    const listed = new Set(sessions.map(s => slotName(s.key)));
    const top = [
        ...slots
            .filter(s => !listed.has(slotName(s.key)) && slotState(s) !== STATE.IDLE)
            .sort((a, b) => slotRecency(b) - slotRecency(a))
            .map(s => rowOf(s, s.key, s.title)),
        // The live title is current (renames land there first), and
        // /api/sessions echoes the raw storage key for an untitled chat.
        ...sessions.map(sess => rowOf(liveByKey.get(slotName(sess.key)), sess.key, sess.title))
    ];
    // Working or waiting sessions below a listed one move under it, so a
    // conductor's workers show their own dots next to the conductor's.
    const below = new Map();
    const nested = new Set();
    for (const row of top) {
        const live = liveByKey.get(slotName(row.key));
        const all = live ? descendants(live, slots) : [];
        if (all.length === 0) continue;
        const active = all.filter(d => slotState(d.slot) !== STATE.IDLE);
        below.set(row.key, {all, active});
        for (const d of active) nested.add(slotName(d.slot.key));
    }
    const rows = [];
    for (const row of top) {
        if (nested.has(slotName(row.key))) continue;
        const found = below.get(row.key);
        if (found) {
            const counts = {busy: 0, attention: 0, error: 0, total: found.all.length};
            for (const {slot} of found.all) {
                const st = slotState(slot);
                if (st === STATE.BUSY) counts.busy++;
                else if (st === STATE.ATTENTION) counts.attention++;
                else if (st === STATE.ERROR) counts.error++;
                if (PRIORITY[st] > PRIORITY[row.state]) row.state = st;
            }
            row.workers = counts;
        }
        rows.push(row);
        for (const {slot, depth} of (found?.active ?? []).slice(0, MAX_NESTED_ROWS)) {
            rows.push({...rowOf(slot, slot.key, slot.title), depth: Math.min(depth, 3)});
        }
    }
    return rows;
}

// Default-priority channels the dashboard already announces itself, per turn.
const QUIET_CHANNELS = new Set(['system.turn']);
/**
 * Should a gateway note reach the desktop? Critical notes do, except a tool
 * approval (announced from its slot, see approvalInfo()). Default-priority
 * notes do too, bar the per-turn "done" notes. Passive notes stay in the
 * dashboard's bell, as do silenced ones.
 * @returns {boolean}
 */
export function noteReachesDesktop(note) {
    if (!note || note.silenced || note.channel === 'system.approval') return false;
    if (note.priority === 'critical') return true;
    return note.priority === 'default' && !QUIET_CHANNELS.has(note.channel);
}
/** The note's buttons: `{label, path}` for each action with a label and an internal path, at most 2. */
export function noteActions(note) {
    if (!Array.isArray(note?.actions)) return [];
    return note.actions
        .filter(
            a =>
                a &&
                typeof a.label === 'string' &&
                a.label &&
                typeof a.url === 'string' &&
                a.url.startsWith('/')
        )
        .slice(0, 2)
        .map(a => ({label: a.label, path: a.url}));
}
