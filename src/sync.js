// Account login and automatic sync with Supabase.
//
// The phone stays the source the app reads from (it works offline). Every
// event, every day's log and the settings are one row each on the server,
// keyed by kind + key. Each local change gets a timestamp and goes into a
// "dirty" queue that is pushed shortly after; pulling fetches rows changed
// since the last pull and applies the ones newer than what the phone has.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';
import { createClient } from '@supabase/supabase-js';
import { SUPABASE_KEY, SUPABASE_URL } from './config';

export const enabled = !!(SUPABASE_URL && SUPABASE_KEY);

export const supabase = enabled
  ? createClient(SUPABASE_URL, SUPABASE_KEY, {
      auth: { storage: AsyncStorage, autoRefreshToken: true, persistSession: true, detectSessionInUrl: false },
    })
  : null;

if (supabase) {
  AppState.addEventListener('change', (st) => {
    if (st === 'active') supabase.auth.startAutoRefresh();
    else supabase.auth.stopAutoRefresh();
  });
}

const TABLE = 'haru_items';
const META = 'haru.sync.v1';

/* ---------------- auth ---------------- */

export async function currentUser() {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.user ?? null;
}

export function onAuth(cb) {
  if (!supabase) return () => {};
  const { data } = supabase.auth.onAuthStateChange((_e, session) => cb(session?.user ?? null));
  return () => data.subscription.unsubscribe();
}

// The email holds a sign-in link. Tapping it on the iPhone opens
// haru://auth with the session in the URL, which handleAuthUrl picks up.
export const REDIRECT = 'haru://auth';

export async function sendLink(email) {
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: { shouldCreateUser: true, emailRedirectTo: REDIRECT },
  });
  if (error) throw error;
}

// Returns true when the URL was a sign-in link and the login worked.
export async function handleAuthUrl(url) {
  if (!supabase || !url || !url.startsWith(REDIRECT)) return false;
  const params = {};
  const tail = url.slice(REDIRECT.length).replace(/^[/?#]+/, '');
  for (const part of tail.split(/[?#&]/)) {
    const i = part.indexOf('=');
    if (i > 0) params[decodeURIComponent(part.slice(0, i))] = decodeURIComponent(part.slice(i + 1).replace(/\+/g, ' '));
  }
  if (params.error || params.error_description) throw new Error(params.error_description || params.error);
  if (params.access_token && params.refresh_token) {
    const { error } = await supabase.auth.setSession({ access_token: params.access_token, refresh_token: params.refresh_token });
    if (error) throw error;
    return true;
  }
  if (params.code) {
    const { error } = await supabase.auth.exchangeCodeForSession(params.code);
    if (error) throw error;
    return true;
  }
  return false;
}

export async function signOut() {
  meta = { stamps: {}, dirty: {} };
  await AsyncStorage.removeItem(META).catch(() => {});
  await supabase?.auth.signOut();
}

export function authErrorText(e) {
  const m = String(e?.message || e || '');
  if (/rate|security purposes|too many/i.test(m)) return '잠시 뒤에 다시 시도해 주세요. 인증 메일은 몇 분에 한 번만 보낼 수 있어요.';
  if (/expired|invalid|token|otp/i.test(m)) return '로그인 링크가 만료됐거나 이미 쓰였어요. 링크를 다시 받아 주세요.';
  if (/email/i.test(m)) return '이메일 주소를 확인해 주세요.';
  if (/network|fetch/i.test(m)) return '인터넷 연결을 확인해 주세요.';
  return '로그인하지 못했어요. 잠시 뒤에 다시 시도해 주세요.';
}

/* ---------------- local bookkeeping ---------------- */

// { user, stamps: { key: ms }, dirty: { key: 1 }, lastPull: iso, lastSync: ms }
let meta = null;

async function getMeta() {
  if (!meta) {
    try { meta = JSON.parse(await AsyncStorage.getItem(META)); } catch { meta = null; }
    meta = meta && typeof meta === 'object' ? meta : {};
    meta.stamps ??= {};
    meta.dirty ??= {};
  }
  return meta;
}
const saveMeta = () => AsyncStorage.setItem(META, JSON.stringify(meta)).catch(() => {});

export async function lastSyncAt() {
  return (await getMeta()).lastSync || null;
}

function flatten({ events, logs, settings }) {
  const m = {};
  for (const e of events || []) if (e?.id) m['event:' + e.id] = e;
  for (const d in logs || {}) m['log:' + d] = logs[d];
  if (settings) m['settings:main'] = settings;
  return m;
}

// Record which items changed between two versions of the local data.
export async function markChanged(prev, next) {
  if (!enabled) return;
  await getMeta();
  const a = flatten(prev);
  const b = flatten(next);
  const t = Date.now();
  let any = false;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (a[k] === b[k]) continue;
    if (JSON.stringify(a[k]) === JSON.stringify(b[k])) continue;
    meta.stamps[k] = t;
    meta.dirty[k] = 1;
    any = true;
  }
  if (any) saveMeta();
}

/* ---------------- sync ---------------- */

let running = null;
let again = false;

// getData(): the phone's current { events, logs, settings }.
// apply(changes): changes is a list of [key, value | undefined (deleted)].
export function syncNow(getData, apply) {
  if (!enabled) return Promise.resolve({ ok: false, reason: 'off' });
  if (running) { again = true; return running; }
  running = (async () => {
    try {
      let r;
      do {
        again = false;
        r = await syncOnce(getData, apply);
      } while (again && r.ok);
      return r;
    } finally {
      running = null;
    }
  })();
  return running;
}

async function syncOnce(getData, apply) {
  const user = await currentUser();
  if (!user) return { ok: false, reason: 'out' };
  await getMeta();

  // First sync for this account on this phone: start fresh bookkeeping.
  const first = meta.user !== user.id;
  if (first) {
    meta = { user: user.id, stamps: {}, dirty: {}, lastPull: null, lastSync: null };
  }

  try {
    // ---- pull ----
    const changes = [];
    let from = 0;
    let maxSynced = meta.lastPull;
    for (;;) {
      let q = supabase
        .from(TABLE)
        .select('kind,key,data,deleted,updated_at,synced_at')
        .eq('user_id', user.id)
        .order('synced_at', { ascending: true })
        .order('kind', { ascending: true })
        .order('key', { ascending: true })
        .range(from, from + 999);
      if (meta.lastPull) q = q.gt('synced_at', meta.lastPull);
      const { data, error } = await q;
      if (error) throw error;
      for (const row of data) {
        const k = `${row.kind}:${row.key}`;
        const ts = Date.parse(row.updated_at) || 0;
        if (!maxSynced || row.synced_at > maxSynced) maxSynced = row.synced_at;
        if (meta.stamps[k] && meta.stamps[k] >= ts) continue; // the phone's copy is as new or newer
        meta.stamps[k] = ts;
        delete meta.dirty[k];
        changes.push([k, row.deleted ? undefined : row.data]);
      }
      if (data.length < 1000) break;
      from += 1000;
    }
    if (changes.length) apply(changes);

    // On first sync, everything the phone has that the server didn't send goes up.
    if (first) {
      const flat = flatten(getData());
      const pulled = new Set(changes.map(([k]) => k));
      const t = Date.now();
      for (const k in flat) {
        if (pulled.has(k)) continue;
        meta.stamps[k] = t;
        meta.dirty[k] = 1;
      }
    }
    meta.lastPull = maxSynced;

    // ---- push ----
    const keys = Object.keys(meta.dirty);
    if (keys.length) {
      // Apply pulled changes to the snapshot so pushed values are current.
      const flat = flatten(getData());
      for (const [k, v] of changes) { if (v === undefined) delete flat[k]; else flat[k] = v; }
      const sent = {};
      const rows = keys.map((k) => {
        const i = k.indexOf(':');
        const v = flat[k];
        sent[k] = meta.stamps[k];
        return {
          user_id: user.id,
          kind: k.slice(0, i),
          key: k.slice(i + 1),
          data: v === undefined ? null : v,
          deleted: v === undefined,
          updated_at: new Date(meta.stamps[k] || Date.now()).toISOString(),
        };
      });
      for (let i = 0; i < rows.length; i += 400) {
        const { error } = await supabase.from(TABLE).upsert(rows.slice(i, i + 400), { onConflict: 'user_id,kind,key' });
        if (error) throw error;
      }
      // Only clear items that weren't changed again while uploading.
      for (const k of keys) if (meta.stamps[k] === sent[k]) delete meta.dirty[k];
    }

    meta.lastSync = Date.now();
    return { ok: true, at: meta.lastSync, pulled: changes.length, pushed: keys.length };
  } finally {
    saveMeta();
  }
}
