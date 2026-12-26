import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  LayoutAnimation,
  Easing,
  Linking,
  AppState,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
  useColorScheme,
  useWindowDimensions,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import DateTimePicker from '@react-native-community/datetimepicker';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { WD, addDays, dateSpan, daysBetween, fmtDay, fmtShort, lastDay, parse, parseTime, timeRange, today, ymd } from './src/date';
import { DEFAULT_SETTINGS, getApiKey, loadAll, saveEvents, saveLogs, saveSettings, setApiKey } from './src/storage';
import * as N from './src/notify';
import { ask, errorText, tagLog } from './src/ai';
import * as Sync from './src/sync';

const LIGHT = {
  bg: '#ffffff', side: '#f7f7f5', hover: '#efefed', ink: '#37352f', strong: '#1a1a1a', muted: '#8b8a85',
  line: '#ebebea', btn: '#111111', btnInk: '#ffffff', blue: '#2383e2', tag: '#e3f0fb', tagInk: '#1d64a8',
  red: '#eb5757', warm: '#fbf3db', warmInk: '#8a6409',
};
const DARK = {
  bg: '#191919', side: '#202020', hover: '#2a2a2a', ink: '#e6e6e4', strong: '#f5f5f4', muted: '#8f8f8c',
  line: '#2f2f2f', btn: '#f2f2f2', btnInk: '#111111', blue: '#4a9ff0', tag: '#1c3347', tagInk: '#8cc4f5',
  red: '#eb5757', warm: '#3a311b', warmInk: '#e7c76e',
};

const SUGS = [
  ['최근 만난 사람', '최근에 누구 만났지?'],
  ['이번 주 일정', '이번 주에 무슨 일정 있어?'],
  ['지난달 돌아보기', '지난달에 뭐 했는지 정리해 줘'],
  ['자주 간 장소', '요즘 자주 가는 장소가 어디야?'],
];

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export default function App() {
  return (
    <SafeAreaProvider>
      <Main />
    </SafeAreaProvider>
  );
}

function Main() {
  const dark = useColorScheme() === 'dark';
  const c = dark ? DARK : LIGHT;
  const s = useMemo(() => makeStyles(c), [c]);
  const insets = useSafeAreaInsets();

  const [loaded, setLoaded] = useState(false);
  const [events, setEvents] = useState([]);
  const [logs, setLogs] = useState({});
  const [settings, setSettingsState] = useState(DEFAULT_SETTINGS);
  const [apiKey, setKey] = useState('');
  const [perm, setPerm] = useState('undetermined');
  const [tab, setTab] = useState('cal');
  const tabIn = useRef(new Animated.Value(1)).current;
  const [sel, setSel] = useState(today());
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [now, setNow] = useState(today());
  const [toast, setToast] = useState('');
  const toastT = useRef();
  const logRef = useRef(null);
  const [user, setUser] = useState(null);
  const [syncInfo, setSyncInfo] = useState({ busy: false, at: null, error: false });
  const dataRef = useRef({ events, logs, settings });
  dataRef.current = { events, logs, settings };
  const syncT = useRef();

  const flash = useCallback((t) => {
    setToast(t);
    clearTimeout(toastT.current);
    toastT.current = setTimeout(() => setToast(''), 2600);
  }, []);

  // ---- load ----
  useEffect(() => {
    (async () => {
      await N.setupNotifications().catch(() => {});
      const [d, k, p] = await Promise.all([loadAll(), getApiKey(), N.permissionState().catch(() => 'undetermined')]);
      setEvents(d.events);
      setLogs(d.logs);
      setSettingsState(d.settings);
      setKey(k);
      setPerm(p);
      setLoaded(true);
      const [u, at] = await Promise.all([Sync.currentUser().catch(() => null), Sync.lastSyncAt()]);
      setSyncInfo((x) => ({ ...x, at }));
      setUser(u);
    })();
  }, []);

  // ---- sync ----
  // Server changes merge into whatever is on screen now, item by item.
  const applyRemote = useCallback((changes) => {
    ease();
    const ev = changes.filter(([k]) => k.startsWith('event:'));
    const lg = changes.filter(([k]) => k.startsWith('log:'));
    const st = changes.find(([k]) => k === 'settings:main');
    if (ev.length)
      setEvents((prev) => {
        const m = new Map(prev.map((e) => [e.id, e]));
        for (const [k, v] of ev) { const id = k.slice(6); if (v === undefined) m.delete(id); else m.set(id, v); }
        const next = [...m.values()];
        saveEvents(next).catch(() => {});
        return next;
      });
    if (lg.length)
      setLogs((prev) => {
        const next = { ...prev };
        for (const [k, v] of lg) { const d = k.slice(4); if (v === undefined) delete next[d]; else next[d] = v; }
        saveLogs(next).catch(() => {});
        return next;
      });
    if (st?.[1]) {
      const next = { ...DEFAULT_SETTINGS, ...st[1] };
      setSettingsState(next);
      saveSettings(next).catch(() => {});
    }
  }, []);

  const runSync = useCallback(async () => {
    if (!Sync.enabled) return;
    setSyncInfo((x) => ({ ...x, busy: true }));
    const r = await Sync.syncNow(() => dataRef.current, applyRemote).catch(() => ({ ok: false, reason: 'error' }));
    setSyncInfo((x) => ({ busy: false, at: r.ok ? r.at : x.at, error: !r.ok && r.reason !== 'out' }));
    return r;
  }, [applyRemote]);

  // Upload shortly after each change, so several quick edits go up together.
  const syncSoon = () => {
    clearTimeout(syncT.current);
    syncT.current = setTimeout(runSync, 1500);
  };

  useEffect(() => Sync.onAuth((u) => setUser(u)), []);

  // The sign-in link in the email opens the app at haru://auth.
  useEffect(() => {
    const handle = (url) =>
      Sync.handleAuthUrl(url)
        .then((ok) => { if (ok) { setTab('set'); flash('로그인했어요. 기록을 동기화할게요'); } })
        .catch((e) => flash(Sync.authErrorText(e)));
    Linking.getInitialURL().then(handle).catch(() => {});
    const sub = Linking.addEventListener('url', ({ url }) => handle(url));
    return () => sub.remove();
  }, [flash]);
  useEffect(() => { if (loaded && user) runSync(); }, [loaded, user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Tapping a notification opens that day.
  useEffect(
    () =>
      N.onTap((data) => {
        setTab('cal');
        if (data.date) openDay(data.date);
        if (data.kind === 'log') setTimeout(() => logRef.current?.focus(), 400);
      }),
    []
  );

  // Coming back to the app refreshes "today" and the schedule.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active') {
        setNow(today());
        N.permissionState().then(setPerm).catch(() => {});
        runSync();
      }
    });
    return () => sub.remove();
  }, [runSync]);

  // Rebuild the phone's notification schedule whenever anything changes.
  useEffect(() => {
    if (!loaded || perm !== 'granted') return;
    const t = setTimeout(() => N.reschedule({ events, logs, settings }).catch(() => {}), 600);
    return () => clearTimeout(t);
  }, [loaded, perm, events, logs, settings, now]);

  // ---- mutations ----
  const putEvents = (next) => {
    ease();
    Sync.markChanged({ events }, { events: next }).then(syncSoon);
    setEvents(next);
    saveEvents(next).catch(() => flash('저장하지 못했어요'));
  };
  const putLogs = (fn) =>
    setLogs((prev) => {
      const next = fn(prev);
      if (next !== prev) Sync.markChanged({ logs: prev }, { logs: next }).then(syncSoon);
      saveLogs(next).catch(() => flash('저장하지 못했어요'));
      return next;
    });
  const putSettings = (patch) => {
    const next = { ...settings, ...patch };
    Sync.markChanged({ settings }, { settings: next }).then(syncSoon);
    setSettingsState(next);
    saveSettings(next).catch(() => {});
  };

  const switchTab = (k) => {
    if (k === tab) return;
    tabIn.setValue(0);
    setTab(k);
    Animated.timing(tabIn, { toValue: 1, duration: 260, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  };

  const openDay = (d) => {
    // Picking another day of the month on screen: let the day's list settle in smoothly.
    if (d.slice(0, 7) === ymd(month).slice(0, 7)) ease(200);
    setSel(d);
    const p = parse(d);
    setMonth(new Date(p.getFullYear(), p.getMonth(), 1));
  };

  const byDate = useMemo(() => {
    const g = {};
    // A multi-day event shows on every day it covers.
    for (const e of events) {
      const end = lastDay(e);
      for (let d = e.date, i = 0; d <= end && i < 62; d = addDays(d, 1), i++) (g[d] ??= []).push(e);
    }
    // Multi-day events (the trip itself) first, then the day's own events by time.
    const rank = (e) => (lastDay(e) !== e.date ? '0' : '1') + (e.time || '24');
    for (const k in g) g[k].sort((a, b) => rank(a).localeCompare(rank(b)));
    return g;
  }, [events]);

  if (!loaded) {
    return (
      <View style={[s.fill, s.center]}>
        <ActivityIndicator color={c.muted} />
      </View>
    );
  }

  return (
    <View style={[s.fill, { paddingTop: insets.top, backgroundColor: c.bg }]}>
      <StatusBar style={dark ? 'light' : 'dark'} />
      <Animated.View style={[s.fill, { opacity: tabIn, transform: [{ translateY: tabIn.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) }] }]}>
        {tab === 'cal' && (
          <CalendarTab
            {...{ s, c, events, logs, byDate, sel, setSel, month, setMonth, openDay, now, settings, perm, apiKey, flash, putEvents, putLogs, logRef }}
            goSettings={() => switchTab('set')}
          />
        )}
        {tab === 'chat' && <ChatTab {...{ s, c, events, logs, apiKey }} goSettings={() => switchTab('set')} />}
        {tab === 'set' && (
          <SettingsTab
            {...{ s, c, settings, putSettings, perm, setPerm, apiKey, setKey, flash, events, logs, user, syncInfo, runSync }}
          />
        )}
      </Animated.View>

      <View style={[s.tabbar, { paddingBottom: Math.max(insets.bottom, 6) }]}>
        {[
          ['cal', '캘린더', 'calendar-clear-outline', 'calendar-clear'],
          ['chat', 'AI', 'chatbubble-outline', 'chatbubble'],
          ['set', '설정', 'options-outline', 'options'],
        ].map(([k, label, icon, iconOn]) => (
          <Pressable key={k} style={s.tabbtn} onPress={() => switchTab(k)} accessibilityRole="tab" accessibilityState={{ selected: tab === k }}>
            <Ionicons name={tab === k ? iconOn : icon} size={23} color={tab === k ? c.strong : c.muted} />
            <Text style={[s.tablabel, tab === k && { color: c.strong }]}>{label}</Text>
          </Pressable>
        ))}
      </View>

      {!!toast && (
        <View pointerEvents="none" style={[s.toast, { bottom: 78 + insets.bottom }]}>
          <Text style={s.toastText}>{toast}</Text>
        </View>
      )}
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* Calendar                                                            */
/* ------------------------------------------------------------------ */

function CalendarTab({ s, c, events, logs, byDate, sel, setSel, month, setMonth, openDay, now, settings, perm, apiKey, flash, putEvents, putLogs, logRef, goSettings }) {
  const [sheet, setSheet] = useState(null); // null | {} | event
  const [draft, setDraft] = useState('');
  const [feel, setFeel] = useState('');
  const [dirty, setDirty] = useState(false);
  const [editing, setEditing] = useState(!logs[sel]);
  const [tagging, setTagging] = useState(false);
  const [armed, setArmed] = useState(null);

  const log = logs[sel];
  const resetDraft = () => { setDraft(log?.text || ''); setFeel(log?.feel || ''); setDirty(false); };
  useEffect(resetDraft, [sel, log?.text, log?.feel]); // eslint-disable-line react-hooks/exhaustive-deps
  // A saved day opens read-only, with an edit button; an empty day opens ready to write.
  useEffect(() => { setEditing(!logs[sel]); }, [sel]); // eslint-disable-line react-hooks/exhaustive-deps

  // Swipe the calendar sideways to change month. Last, this and next month sit
  // side by side in one strip, so the neighbour month is right there as you drag.
  // calX is the strip's offset from centre; while a sideways drag is on, the page
  // stops scrolling up and down so the two don't fight.
  const [scrollOn, setScrollOn] = useState(true);
  const [calW, setCalW] = useState(0);
  const calWRef = useRef(0);
  const calX = useRef(new Animated.Value(0)).current;
  const calH = useRef(new Animated.Value(weeksIn(month) * CELL_H)).current;
  useEffect(() => {
    Animated.timing(calH, { toValue: weeksIn(month) * CELL_H, duration: 260, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
  }, [month, calH]);
  const shifted = useRef(false);
  const slideMonth = useCallback(
    (dir, from = 0, target) => {
      const w = calWRef.current || 360;
      calX.setValue(from);
      Animated.timing(calX, { toValue: -dir * w, duration: 280, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start(() => {
        shifted.current = true;
        setMonth((p) => (target ? new Date(parse(target).getFullYear(), parse(target).getMonth(), 1) : new Date(p.getFullYear(), p.getMonth() + dir, 1)));
      });
    },
    [calX, setMonth]
  );
  // Re-centre the strip in the same commit that swaps in the new months, so nothing flickers.
  useLayoutEffect(() => {
    if (shifted.current) { shifted.current = false; calX.setValue(0); }
  }, [month, calX]);
  const swipe = useMemo(() => {
    const settle = () => { setScrollOn(true); Animated.spring(calX, { toValue: 0, damping: 22, stiffness: 220, useNativeDriver: false }).start(); };
    return PanResponder.create({
      onMoveShouldSetPanResponderCapture: (_, g) => Math.abs(g.dx) > 8 && Math.abs(g.dx) > Math.abs(g.dy),
      onPanResponderGrant: () => setScrollOn(false),
      onPanResponderMove: (_, g) => calX.setValue(g.dx),
      onPanResponderTerminationRequest: () => false,
      onPanResponderRelease: (_, g) => {
        setScrollOn(true);
        if (Math.abs(g.dx) > calWRef.current * 0.2 || Math.abs(g.vx) > 0.4) slideMonth(g.dx < 0 ? 1 : -1, g.dx);
        else settle();
      },
      onPanResponderTerminate: settle,
    });
  }, [calX, slideMonth]);

  const future = sel > now;
  const people = [
    ...new Set([
      ...(byDate[sel] || []).flatMap((e) => (e.people || '').split(/[,，、/]+|\s+및\s+|\s+/)),
      ...(log?.tags?.people || []),
    ].map((p) => p.trim().replace(/님$/, '')).filter(Boolean)),
  ];
  const feelHint = people.length
    ? `${people.slice(0, 2).map((p) => p + '님').join(', ')}과 어떤 대화를 나눴나요? 그때 든 생각이나 감정도 좋아요.`
    : sel === now ? '오늘 든 생각이나 느낀 감정을 적어 보세요.' : '그날 든 생각이나 느낀 감정을 적어 보세요.';

  const y = month.getFullYear();
  const m = month.getMonth();

  const tomorrow = addDays(now, 1);
  const tmrEvents = events.filter((e) => e.date === tomorrow);
  const needLog = !logs[now] && settings.dailyOn && hhmm() >= settings.dailyTime;

  // Upcoming events in date order. A one-day event that falls inside a multi-day
  // event (a train during a trip) is listed under that trip, with its own date.
  const sortKey = (e) => `${e.date < now ? '' : e.date}|${lastDay(e) !== e.date ? '0' : e.time ? '2' + e.time : '1'}`;
  const soon = events
    .filter((e) => lastDay(e) >= now && e.date <= addDays(now, 14))
    .sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  const trips = soon.filter((e) => lastDay(e) !== e.date);
  const parentOf = (e) => (lastDay(e) === e.date ? trips.find((t) => t.date <= e.date && e.date <= lastDay(t)) : null);
  const upcoming = soon
    .filter((e) => !parentOf(e))
    .slice(0, 6)
    .map((e) => ({ e, kids: soon.filter((k) => parentOf(k) === e) }));

  const saveLog = async () => {
    const text = draft.trim();
    const fl = feel.trim();
    const date = sel;
    setDirty(false);
    Keyboard.dismiss();
    if (!text && !fl) {
      if (logs[date]) {
        putLogs((p) => { const n = { ...p }; delete n[date]; return n; });
        flash('기록을 비웠어요');
      }
      ease();
      setEditing(true);
      return;
    }
    const prev = logs[date];
    const same = prev && prev.text === text && (prev.feel || '') === fl;
    const keep = same ? prev.tags || null : null;
    putLogs((p) => ({ ...p, [date]: { date, text, feel: fl, tags: keep, updatedAt: Date.now() } }));
    ease();
    setEditing(false);
    flash('기록을 저장했어요');
    if (keep || !apiKey) return;
    setTagging(true);
    try {
      const tags = await tagLog({ apiKey, date, text, feel: fl, events });
      if (tags) {
        putLogs((p) => (p[date]?.text === text && (p[date]?.feel || '') === fl ? { ...p, [date]: { ...p[date], tags } } : p));
        flash('AI가 이 날을 기억했어요');
      }
    } catch (e) {
      flash(errorText(e));
    } finally {
      setTagging(false);
    }
  };

  const del = (id) => {
    if (armed !== id) {
      setArmed(id);
      setTimeout(() => setArmed((a) => (a === id ? null : a)), 3000);
      return;
    }
    setArmed(null);
    putEvents(events.filter((e) => e.id !== id));
    flash('일정을 삭제했어요');
  };

  return (
    <KeyboardAvoidingView style={s.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={s.page} keyboardShouldPersistTaps="handled" scrollEnabled={scrollOn}>
        <View style={s.ph}>
          <Text style={s.h1}>{`${y}년 ${m + 1}월`}</Text>
          <View style={s.row}>
            <IconBtn s={s} c={c} name="chevron-back" label="이전 달" onPress={() => slideMonth(-1)} />
            <Pressable style={s.pill} onPress={() => {
              const t = today();
              const diff = (parse(t).getFullYear() - y) * 12 + parse(t).getMonth() - m;
              if (diff) slideMonth(diff > 0 ? 1 : -1, 0, t);
              setSel(t);
            }}><Text style={s.pillText}>오늘</Text></Pressable>
            <IconBtn s={s} c={c} name="chevron-forward" label="다음 달" onPress={() => slideMonth(1)} />
          </View>
        </View>

        {perm !== 'granted' && N.supported && (
          <Callout s={s} c={c} icon="notifications-outline" text="알림을 켜면 기록 시간과 하루 전 일정을 알려 드려요." action="켜기" onPress={goSettings} />
        )}
        {tmrEvents.length > 0 && (
          <Callout s={s} c={c} icon="notifications-outline" bold="내일 일정"
            text={tmrEvents.map((e) => (e.time ? e.time + ' ' : '') + e.title).join(', ')}
            action="보기" onPress={() => openDay(tomorrow)} />
        )}
        {needLog && (
          <Callout s={s} c={c} warm icon="create-outline" bold="오늘 기록" text="오늘 하루는 어땠나요?" action="기록하기"
            onPress={() => { openDay(now); setTimeout(() => logRef.current?.focus(), 200); }} />
        )}

        <View style={s.wd}>
          {WD.map((w) => <Text key={w} style={s.wdText}>{w}</Text>)}
        </View>
        <Animated.View
          style={{ overflow: 'hidden', height: calH }}
          onLayout={(e) => { const w = e.nativeEvent.layout.width; calWRef.current = w; setCalW(w); }}
          {...swipe.panHandlers}
        >
          <Animated.View style={{ flexDirection: 'row', alignItems: 'flex-start', width: calW * 3 || '300%', transform: [{ translateX: Animated.subtract(calX, calW) }] }}>
            {[-1, 0, 1].map((k) => (
              <MonthGrid
                key={`${y}-${m + k}`}
                {...{ s, c, sel, now, byDate, logs, openDay }}
                first={new Date(y, m + k, 1)}
                width={calW || undefined}
              />
            ))}
          </Animated.View>
        </Animated.View>

        <Text style={s.h2}>{(sel === now ? '오늘, ' : '') + fmtShort(sel)}</Text>

        <View style={s.sh}>
          <Text style={s.label}>일정</Text>
          <Pressable style={s.shBtn} onPress={() => setSheet({})}>
            <Ionicons name="add" size={16} color={c.muted} />
            <Text style={s.muted}>새 일정</Text>
          </Pressable>
        </View>
        {(byDate[sel] || []).length === 0 ? (
          <Text style={[s.muted, s.empty]}>일정이 없어요.</Text>
        ) : (
          byDate[sel].map((e) => {
            // On a multi-day event the start time belongs to the first day and the end time to the last.
            const multi = lastDay(e) !== e.date;
            const isFirst = sel === e.date;
            const isLast = sel === lastDay(e);
            const top = multi ? (isFirst && e.time) || (isLast && e.endTime ? '~' + e.endTime : '종일') : e.time || '종일';
            const sub = [
              multi && `${dateSpan(e)} · ${daysBetween(e.date, sel) + 1}/${daysBetween(e.date, lastDay(e)) + 1}일째`,
              e.people && '함께 ' + e.people,
              e.place,
              e.note,
            ].filter(Boolean).join(' · ');
            return (
            <Pressable key={e.id} style={s.item} onPress={() => setSheet(e)}>
              <View style={{ width: 50 }}>
                <Text style={s.itemTime}>{top}</Text>
                {!multi && !!e.endTime && <Text style={[s.itemTime, { fontSize: 12 }]}>~{e.endTime}</Text>}
              </View>
              <View style={s.fill}>
                <Text style={s.body}>{e.title}</Text>
                {!!sub && <Text style={s.small}>{sub}</Text>}
              </View>
              <Pressable onPress={() => del(e.id)} hitSlop={8} style={s.delBtn}>
                <Text style={[s.small, armed === e.id && { color: c.red, fontWeight: '600' }]}>{armed === e.id ? '정말 삭제' : '삭제'}</Text>
              </Pressable>
            </Pressable>
            );
          })
        )}

        {!future && (
          <>
            <View style={s.hr} />
            <View style={s.sh}>
              <Text style={s.label}>{sel === now ? '오늘 한 일' : '이 날 한 일'}</Text>
            </View>
            {editing ? (
              <TextInput
                ref={logRef}
                style={s.logInput}
                multiline
                value={draft}
                onChangeText={(t) => { setDraft(t); setDirty(true); }}
                placeholder="누구를 만났고, 어디에 갔고, 무엇을 했는지 편하게 적어 보세요."
                placeholderTextColor={c.muted}
                textAlignVertical="top"
              />
            ) : (
              <Text style={[s.logText, !log?.text && { color: c.muted }]}>{log?.text || '적지 않았어요.'}</Text>
            )}

            <View style={s.hr} />
            <View style={s.sh}>
              <Text style={s.label}>{sel === now ? '오늘의 생각·감정' : '그날의 생각·감정'}</Text>
            </View>
            {editing ? (
              <>
                {people.length > 0 && <Text style={[s.small, { marginBottom: 6 }]}>{feelHint}</Text>}
                <TextInput
                  style={[s.logInput, { minHeight: 100 }]}
                  multiline
                  value={feel}
                  onChangeText={(t) => { setFeel(t); setDirty(true); }}
                  placeholder={people.length ? '나눈 대화, 든 생각, 느낀 감정…' : feelHint}
                  placeholderTextColor={c.muted}
                  textAlignVertical="top"
                />
              </>
            ) : (
              <Text style={[s.logText, !log?.feel && { color: c.muted }]}>{log?.feel || '적지 않았어요.'}</Text>
            )}

            <View style={[s.row, s.between, { marginTop: 10 }]}>
              <Text style={[s.small, s.fill]}>
                {tagging
                  ? 'AI가 읽고 기억하는 중…'
                  : editing
                    ? dirty ? '저장 안 됨' : ''
                    : log ? `✓ ${new Date(log.updatedAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' })}에 저장됨` : ''}
              </Text>
              {editing ? (
                <View style={[s.row, { gap: 8 }]}>
                  {!!log && (
                    <Pressable style={s.ghost} onPress={() => { ease(); resetDraft(); setEditing(false); Keyboard.dismiss(); }}>
                      <Text style={s.body}>취소</Text>
                    </Pressable>
                  )}
                  <Pressable style={s.btn} onPress={saveLog}><Text style={s.btnText}>기록 저장</Text></Pressable>
                </View>
              ) : (
                <Pressable style={[s.ghostLine, s.row, { gap: 4 }]} onPress={() => { ease(); setEditing(true); }}>
                  <Ionicons name="create-outline" size={16} color={c.ink} />
                  <Text style={s.body}>수정</Text>
                </Pressable>
              )}
            </View>
            {log?.tags && !editing && (
              <View style={s.tags}>
                {log.tags.people.map((t) => <Text key={'p' + t} style={[s.tag, s.tagP]}>{t}</Text>)}
                {[...log.tags.places, ...log.tags.activities].map((t, i) => <Text key={'o' + i} style={s.tag}>{t}</Text>)}
              </View>
            )}
          </>
        )}

        <View style={s.hr} />
        <View style={s.sh}>
          <Text style={s.label}>다가오는 일정</Text>
        </View>
        {upcoming.length === 0 ? (
          <Text style={[s.muted, s.empty]}>2주 안에 잡힌 일정이 없어요.</Text>
        ) : (
          upcoming.map(({ e, kids }) => {
            const md = (d) => { const q = parse(d); return `${q.getMonth() + 1}/${q.getDate()} ${WD[q.getDay()]}`; };
            const multi = lastDay(e) !== e.date;
            const lbl = e.date < now ? '진행 중' : e.date === now ? '오늘' : e.date === tomorrow ? '내일' : md(e.date);
            return (
              <View key={e.id}>
                <Pressable style={s.item} onPress={() => openDay(e.date < now ? now : e.date)}>
                  <View style={{ width: 68, alignSelf: 'flex-start', paddingTop: 2 }}>
                    <Text style={s.itemTime}>{multi && e.date >= now ? md(e.date) : lbl}</Text>
                    {multi && <Text style={[s.itemTime, { fontSize: 12 }]}>~{md(lastDay(e))}</Text>}
                  </View>
                  <View style={s.fill}>
                    <Text style={s.body}>{e.title}</Text>
                    {!!(e.time || e.people || e.place) && <Text style={s.small}>{[timeRange(e), e.people, e.place].filter(Boolean).join(' · ')}</Text>}
                  </View>
                </Pressable>
                {kids.length > 0 && (
                  <View style={s.kids}>
                    {kids.map((k) => (
                      <Pressable key={k.id} style={s.kid} onPress={() => openDay(k.date)}>
                        <Text style={[s.itemTime, { width: 48 }]}>{k.date === now ? '오늘' : k.date === tomorrow ? '내일' : md(k.date)}</Text>
                        <View style={s.fill}>
                          <Text style={s.body}>{k.title}</Text>
                          {!!(k.time || k.people || k.place) && <Text style={s.small}>{[timeRange(k), k.people, k.place].filter(Boolean).join(' · ')}</Text>}
                        </View>
                      </Pressable>
                    ))}
                  </View>
                )}
              </View>
            );
          })
        )}
      </ScrollView>

      <EventSheet
        s={s} c={c} open={!!sheet} ev={sheet} date={sel}
        onClose={() => setSheet(null)}
        onSave={(ev) => {
          const exists = events.some((e) => e.id === ev.id);
          putEvents(exists ? events.map((e) => (e.id === ev.id ? ev : e)) : [...events, ev]);
          setSheet(null);
          flash(exists ? '일정을 고쳤어요' : '일정을 추가했어요');
        }}
      />
    </KeyboardAvoidingView>
  );
}

// One month of the calendar: only the weeks that hold its days. The strip around it
// is clipped to the current month's height, so a taller neighbour doesn't add a gap.
const CELL_H = 54;
// Smooth out the next layout change (lists growing, sections appearing).
const ease = (ms = 240) =>
  LayoutAnimation.configureNext({
    duration: ms,
    create: { type: 'easeInEaseOut', property: 'opacity' },
    update: { type: 'easeInEaseOut' },
    delete: { type: 'easeInEaseOut', property: 'opacity' },
  });
const weeksIn = (first) => Math.ceil((first.getDay() + new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()) / 7);
function MonthGrid({ s, c, first, width, sel, now, byDate, logs, openDay }) {
  const y = first.getFullYear();
  const m = first.getMonth();
  const lead = first.getDay();
  const cells = Array.from({ length: weeksIn(first) * 7 }, (_, i) => ymd(new Date(y, m, 1 - lead + i)));
  return (
    <View style={[s.grid, { width: width || '33.333%' }]}>
      {cells.map((d) => {
        const inMonth = parse(d).getMonth() === m;
        const isSel = d === sel && inMonth;
        const isToday = d === now;
        const has = !!byDate[d];
        const lg = !!logs[d];
        return (
          <Pressable key={d} style={s.cell} onPress={() => openDay(d)} accessibilityLabel={`${fmtShort(d)}${has ? ', 일정 있음' : ''}${lg ? ', 기록 있음' : ''}`}>
            <View style={[s.num, isSel && { backgroundColor: c.btn }, isToday && { backgroundColor: c.red }]}>
              <Text style={[s.numText, !inMonth && { color: c.muted, opacity: 0.5 }, (isSel || isToday) && { color: isToday ? '#fff' : c.btnInk, fontWeight: '700' }]}>
                {parse(d).getDate()}
              </Text>
            </View>
            <View style={s.dots}>
              {has && <View style={[s.dot, { backgroundColor: c.blue }]} />}
              {lg && <View style={[s.dot, { backgroundColor: c.muted }]} />}
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

function EventSheet({ s, c, open, ev, date, onClose, onSave }) {
  const insets = useSafeAreaInsets();
  const blank = { title: '', date, endDate: '', time: '', end: '', people: '', place: '', note: '' };
  const [f, setF] = useState(blank);
  const [err, setErr] = useState('');
  const [pick, setPick] = useState(null); // null | 'date' | 'endDate' | 'start' | 'end'
  // The sheet is absolutely positioned, so KeyboardAvoidingView can't lift it:
  // track the keyboard height ourselves and sit the sheet right on top of it.
  const [kb, setKb] = useState(0);
  const { height: screenH } = useWindowDimensions();
  useEffect(() => {
    const ios = Platform.OS === 'ios';
    const show = Keyboard.addListener(ios ? 'keyboardWillShow' : 'keyboardDidShow', (e) => setKb(e.endCoordinates.height));
    const hide = Keyboard.addListener(ios ? 'keyboardWillHide' : 'keyboardDidHide', () => setKb(0));
    return () => { show.remove(); hide.remove(); };
  }, []);

  // Drag the top bar up to make the sheet full height; drag it down (or tap it)
  // to shrink it back, and down again to put it away.
  const drag = useRef(new Animated.Value(0)).current;
  const [full, setFull] = useState(false);
  const fullRef = useRef(false);
  const grow = (v) => {
    LayoutAnimation.configureNext({ duration: 340, update: { type: 'spring', springDamping: 0.86 } });
    fullRef.current = v;
    setFull(v);
  };
  const closeRef = useRef(onClose);
  closeRef.current = () => { Keyboard.dismiss(); onClose(); };
  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dy) > 4,
        // Upward drags get a little rubber-band give; the real growth happens on release.
        onPanResponderMove: (_, g) => drag.setValue(g.dy > 0 ? g.dy : g.dy / 4),
        onPanResponderRelease: (_, g) => {
          const tap = Math.abs(g.dy) < 6 && Math.abs(g.dx) < 6;
          if (!tap && (g.dy < -30 || g.vy < -0.5)) {
            Animated.spring(drag, { toValue: 0, useNativeDriver: true }).start();
            if (!fullRef.current) grow(true);
          } else if (fullRef.current && !tap && (g.dy > 60 || g.vy > 0.8)) {
            Animated.spring(drag, { toValue: 0, useNativeDriver: true }).start();
            grow(false);
          } else if (tap || g.dy > 80 || g.vy > 0.8) {
            Animated.timing(drag, { toValue: 700, duration: 220, easing: Easing.in(Easing.cubic), useNativeDriver: true }).start(() => closeRef.current());
          } else {
            Animated.spring(drag, { toValue: 0, useNativeDriver: true }).start();
          }
        },
        onPanResponderTerminate: () => Animated.spring(drag, { toValue: 0, useNativeDriver: true }).start(),
      }),
    [drag]
  );

  useEffect(() => {
    if (open) {
      drag.setValue(0);
      fullRef.current = false;
      setFull(false);
      setPick(null);
      setF({
        title: ev?.title || '', date: ev?.date || date, endDate: ev?.endDate || '', time: ev?.time || '', end: ev?.endTime || '',
        people: ev?.people || '', place: ev?.place || '', note: ev?.note || '',
      });
      setErr('');
    }
  }, [open, ev, date, drag]);
  const set = (k) => (v) => setF((p) => ({ ...p, [k]: v }));

  const openPick = (k) => {
    Keyboard.dismiss();
    if (pick === k) return setPick(null);
    // Opening an empty time fills in a starting value, so what the wheel shows is what gets saved.
    if (k === 'endDate' && !f.endDate) set('endDate')(addDays(f.date, 1));
    if (k === 'start' && !f.time) set('time')('19:00');
    if (k === 'end' && !f.end) {
      const p = parseTime(f.time) || [19, 0];
      set('end')(`${String(Math.min(p[0] + 1, 23)).padStart(2, '0')}:${String(p[1]).padStart(2, '0')}`);
    }
    setPick(k);
  };

  const submit = () => {
    if (!f.title.trim()) return setErr('제목을 적어 주세요.');
    const multi = !!f.endDate && f.endDate > f.date;
    if (multi && daysBetween(f.date, f.endDate) > 60) return setErr('일정은 최대 60일까지 이어서 잡을 수 있어요.');
    if (f.end && !f.time) return setErr('시작 시간을 먼저 정해 주세요.');
    if (!multi && f.end && f.end <= f.time) return setErr('끝나는 시간이 시작 시간보다 늦어야 해요.');
    onSave({
      id: ev?.id || newId(),
      title: f.title.trim(),
      date: f.date,
      endDate: multi ? f.endDate : '',
      time: f.time,
      endTime: f.end,
      people: f.people.trim(),
      place: f.place.trim(),
      note: f.note.trim(),
      updatedAt: Date.now(),
    });
  };

  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={() => closeRef.current()}>
      <View style={s.fill}>
        <Pressable style={s.scrim} onPress={() => closeRef.current()} />
        <Animated.View style={[s.sheet, { bottom: kb, maxHeight: screenH - kb - insets.top - 12, ...(full && { height: screenH - kb - insets.top - 12 }), transform: [{ translateY: drag }] }]}>
          <View {...pan.panHandlers} style={s.sheetTop} accessibilityRole="button" accessibilityLabel="닫기">
            <View style={s.grab} />
            <Text style={[s.h2, { marginTop: 0, marginBottom: 0 }]}>{ev?.id ? '일정 수정' : '새 일정'}</Text>
          </View>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingBottom: 18 + (kb ? 0 : insets.bottom) }}
          >
            <Field s={s} c={c} label="제목" value={f.title} onChangeText={set('title')} placeholder="예: 민지랑 저녁 약속" autoFocus={!ev?.id} />
            <View style={s.row2}>
              <TimeButton s={s} c={c} label="날짜" value={fmtDay(f.date)} placeholder="" active={pick === 'date'}
                icon="calendar-outline" onPress={() => openPick('date')} />
              <TimeButton s={s} c={c} label="며칠까지 (선택)" value={f.endDate ? fmtDay(f.endDate) : ''} placeholder="하루만" active={pick === 'endDate'}
                icon="calendar-outline" onPress={() => openPick('endDate')} onClear={() => { set('endDate')(''); setPick(null); }} />
            </View>
            {(pick === 'date' || pick === 'endDate') && (
              <Wheel
                s={s}
                mode="date"
                value={pick === 'date' ? f.date : f.endDate}
                fallback={f.date}
                min={pick === 'endDate' ? addDays(f.date, 1) : undefined}
                onChange={(d) =>
                  pick === 'date'
                    ? setF((p) => ({ ...p, date: d, endDate: p.endDate && p.endDate <= d ? '' : p.endDate }))
                    : set('endDate')(d)
                }
                onDone={() => setPick(null)}
              />
            )}
            <View style={s.row2}>
              <TimeButton s={s} c={c} label={f.endDate ? '첫날 시작 (선택)' : '시작 (선택)'} value={f.time} placeholder="종일" active={pick === 'start'}
                onPress={() => openPick('start')} onClear={() => { setF((p) => ({ ...p, time: '', end: '' })); setPick(null); }} />
              <TimeButton s={s} c={c} label={f.endDate ? '마지막 날 종료 (선택)' : '종료 (선택)'} value={f.end} placeholder="없음" active={pick === 'end'}
                onPress={() => openPick('end')} onClear={() => { set('end')(''); setPick(null); }} />
            </View>
            {(pick === 'start' || pick === 'end') && (
              <Wheel
                s={s}
                value={pick === 'start' ? f.time : f.end}
                fallback="19:00"
                onChange={pick === 'start' ? set('time') : set('end')}
                onDone={() => setPick(null)}
              />
            )}
            <View style={s.row2}>
              <Field s={s} c={c} label="함께하는 사람" value={f.people} onChangeText={set('people')} placeholder="민지, 준호" onFocus={() => setPick(null)} />
              <Field s={s} c={c} label="장소" value={f.place} onChangeText={set('place')} placeholder="성수동" onFocus={() => setPick(null)} />
            </View>
            <Field s={s} c={c} label="메모" value={f.note} onChangeText={set('note')} placeholder="선택" onFocus={() => setPick(null)} />
            {!!err && <Text style={[s.small, { color: c.red, marginTop: 6 }]}>{err}</Text>}
            <View style={[s.row, { justifyContent: 'flex-end', gap: 8, marginTop: 14 }]}>
              <Pressable style={s.ghost} onPress={() => closeRef.current()}><Text style={s.body}>취소</Text></Pressable>
              <Pressable style={s.btn} onPress={submit}><Text style={s.btnText}>{ev?.id ? '저장' : '추가'}</Text></Pressable>
            </View>
          </ScrollView>
        </Animated.View>
      </View>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Chat                                                                */
/* ------------------------------------------------------------------ */

function ChatTab({ s, c, events, logs, apiKey, goSettings }) {
  const [msgs, setMsgs] = useState([]);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const scroller = useRef(null);

  const send = async (text) => {
    const t = (text ?? q).trim();
    if (!t || busy) return;
    setQ('');
    const hist = [...msgs, { role: 'user', content: t }];
    setMsgs(hist);
    setBusy(true);
    try {
      const a = await ask({ apiKey, history: hist, events, logs });
      setMsgs([...hist, { role: 'assistant', content: a }]);
    } catch (e) {
      setMsgs([...hist, { role: 'assistant', content: errorText(e), error: true }]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView style={s.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={0}>
      <ScrollView
        ref={scroller}
        contentContainerStyle={[s.page, { flexGrow: 1 }]}
        onContentSizeChange={() => scroller.current?.scrollToEnd({ animated: true })}
        keyboardShouldPersistTaps="handled"
      >
        {msgs.length === 0 ? (
          <View style={s.hero}>
            <Text style={[s.h1, { textAlign: 'center' }]}>무엇이 궁금하세요?</Text>
            <Text style={[s.muted, { textAlign: 'center', marginTop: 6, marginBottom: 22 }]}>
              {apiKey
                ? '남겨 둔 일정과 하루 기록을 기억하고 있어요.\n"준호 만난 날 언제였고 뭐 했지?"처럼 물어보세요.'
                : 'AI 대화를 쓰려면 설정에서 Claude API 키를 넣어 주세요.'}
            </Text>
            {apiKey ? (
              <View style={s.sugs}>
                {SUGS.map(([label, text]) => (
                  <Pressable key={label} style={s.sug} onPress={() => send(text)}>
                    <Text style={[s.body, { fontWeight: '600' }]}>{label}</Text>
                    <Text style={s.small}>{text}</Text>
                  </Pressable>
                ))}
              </View>
            ) : (
              <Pressable style={s.btn} onPress={goSettings}><Text style={s.btnText}>설정으로 가기</Text></Pressable>
            )}
          </View>
        ) : (
          msgs.map((m, i) =>
            m.role === 'user' ? (
              <View key={i} style={s.userMsg}><Text style={s.msgText} selectable>{m.content}</Text></View>
            ) : (
              <View key={i} style={s.botRow}>
                <View style={s.av}><Ionicons name="sparkles-outline" size={14} color={c.ink} /></View>
                <Text style={[s.msgText, s.fill, m.error && { color: c.muted }]} selectable>{m.content}</Text>
              </View>
            )
          )
        )}
        {busy && (
          <View style={s.botRow}>
            <View style={s.av}><Ionicons name="sparkles-outline" size={14} color={c.ink} /></View>
            <Text style={[s.msgText, { color: c.muted }]}>생각하는 중…</Text>
          </View>
        )}
      </ScrollView>

      <View style={s.composerWrap}>
        <View style={s.composer}>
          <TextInput
            style={s.composerInput}
            value={q}
            onChangeText={setQ}
            placeholder="기록에 대해 무엇이든 물어보세요"
            placeholderTextColor={c.muted}
            multiline
            editable={!!apiKey}
            onSubmitEditing={() => send()}
            blurOnSubmit={false}
          />
          <Pressable
            style={[s.send, (!q.trim() || busy) && { opacity: 0.3 }]}
            onPress={() => send()}
            disabled={!q.trim() || busy}
            accessibilityLabel="보내기"
          >
            <Ionicons name="arrow-up" size={20} color={c.btnInk} />
          </Pressable>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

function AccountSection({ s, c, user, syncInfo, runSync, flash }) {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => { if (user) setSent(false); }, [user]);

  if (!Sync.enabled) return null;

  const send = async () => {
    const e = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return flash('이메일 주소를 확인해 주세요');
    setBusy(true);
    try {
      await Sync.sendLink(e);
      ease();
      setSent(true);
      flash('로그인 링크를 보냈어요. 메일함을 확인해 주세요');
    } catch (err) {
      flash(Sync.authErrorText(err));
    }
    setBusy(false);
  };

  const at = syncInfo.at ? new Date(syncInfo.at) : null;
  const atText = at
    ? `${ymd(at) === today() ? '오늘' : fmtShort(ymd(at))} ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
    : '';

  return (
    <>
      <Text style={s.gl}>계정 · 동기화</Text>
      <View style={s.grp}>
        {user ? (
          <>
            <View style={s.setItem}>
              <View style={s.fill}>
                <Text style={s.setTitle} numberOfLines={1}>{user.email}</Text>
                <Text style={s.small}>
                  {syncInfo.busy
                    ? '동기화하는 중…'
                    : syncInfo.error
                      ? '동기화하지 못했어요. 인터넷 연결을 확인해 주세요. 기록은 휴대폰에 안전하게 있어요.'
                      : at
                        ? `자동으로 저장되고 있어요 · 마지막 동기화 ${atText}`
                        : '자동으로 저장되고 있어요'}
                </Text>
              </View>
              {syncInfo.busy ? (
                <ActivityIndicator color={c.muted} />
              ) : (
                <Pressable style={s.ghostLine} onPress={() => runSync().then((r) => r?.ok && flash('동기화했어요'))}>
                  <Text style={s.body}>지금</Text>
                </Pressable>
              )}
            </View>
            <View style={[s.setItem, s.topLine]}>
              <Text style={[s.small, s.fill]}>로그아웃해도 이 휴대폰의 기록은 그대로 남아요.</Text>
              <Pressable style={s.ghostLine} onPress={async () => { await Sync.signOut().catch(() => {}); flash('로그아웃했어요'); }}>
                <Text style={s.body}>로그아웃</Text>
              </Pressable>
            </View>
          </>
        ) : (
          <View style={[s.setItem, { alignItems: 'flex-start', flexDirection: 'column', gap: 10 }]}>
            <View>
              <Text style={s.setTitle}>로그인하고 자동 저장</Text>
              <Text style={s.small}>
                {sent
                  ? `${email.trim()}로 로그인 링크를 보냈어요. 이 아이폰의 메일 앱에서 링크를 누르면 하루가 열리면서 로그인돼요. 메일이 안 보이면 스팸함도 확인해 주세요.`
                  : '로그인하면 기록이 서버에 자동으로 저장돼요. 휴대폰을 바꾸거나 앱을 다시 깔아도 같은 이메일로 로그인하면 그대로 불러와요.'}
              </Text>
            </View>
            {!sent && (
              <TextInput
                style={[s.input, { alignSelf: 'stretch' }]}
                value={email}
                onChangeText={setEmail}
                placeholder="이메일 주소"
                placeholderTextColor={c.muted}
                keyboardType="email-address"
                textContentType="emailAddress"
                autoComplete="email"
                autoCapitalize="none"
                autoCorrect={false}
              />
            )}
            <View style={[s.row, { gap: 8 }]}>
              {sent ? (
                <>
                  <Pressable style={[s.btn, busy && { opacity: 0.35 }]} disabled={busy} onPress={send}>
                    {busy ? <ActivityIndicator color={c.btnInk} /> : <Text style={s.btnText}>다시 보내기</Text>}
                  </Pressable>
                  <Pressable style={s.ghostLine} onPress={() => { ease(); setSent(false); }}>
                    <Text style={s.body}>이메일 바꾸기</Text>
                  </Pressable>
                </>
              ) : (
                <Pressable style={[s.btn, (busy || !email.trim()) && { opacity: 0.35 }]} disabled={busy || !email.trim()} onPress={send}>
                  {busy ? <ActivityIndicator color={c.btnInk} /> : <Text style={s.btnText}>로그인 링크 받기</Text>}
                </Pressable>
              )}
            </View>
          </View>
        )}
      </View>
    </>
  );
}

function SettingsTab({ s, c, settings, putSettings, perm, setPerm, apiKey, setKey, flash, events, logs, user, syncInfo, runSync }) {
  const [pick, setPick] = useState(null); // null | 'dailyTime' | 'remindTime'
  const [keyDraft, setKeyDraft] = useState('');
  const [count, setCount] = useState(null);
  const togglePick = (k) => setPick((p) => (p === k ? null : k));
  const wheelFor = (k) =>
    pick === k && (
      <View style={{ paddingHorizontal: 14, paddingBottom: 8 }}>
        <Wheel s={s} value={settings[k]} fallback="21:00" onChange={(t) => putSettings({ [k]: t })} onDone={() => setPick(null)} />
      </View>
    );

  const enable = async () => {
    const p = await N.askPermission().catch(() => 'denied');
    setPerm(p);
    if (p === 'granted') {
      const n = await N.reschedule({ events, logs, settings }).catch(() => 0);
      setCount(n);
      flash('알림을 켰어요');
    } else flash('알림이 허용되지 않았어요. 휴대폰 설정에서 켜 주세요.');
  };

  return (
    <KeyboardAvoidingView style={s.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={s.page} keyboardShouldPersistTaps="handled">
        <Text style={[s.h1, { marginBottom: 18 }]}>설정</Text>

        <AccountSection {...{ s, c, user, syncInfo, runSync, flash }} />

        <Text style={s.gl}>알림</Text>
        <View style={s.grp}>
          <View style={s.setItem}>
            <View style={s.fill}>
              <Text style={s.setTitle}>매일 하루 기록 알림</Text>
              <Text style={s.small}>이 시간에 "오늘 뭐 했어요?" 하고 물어봐요. 이미 적었으면 건너뛰어요.</Text>
            </View>
            <TimeButton s={s} c={c} compact label="기록 알림 시간" value={settings.dailyTime} active={pick === 'dailyTime'} onPress={() => togglePick('dailyTime')} />
            <Switch value={settings.dailyOn} onValueChange={(v) => putSettings({ dailyOn: v })} />
          </View>
          {wheelFor('dailyTime')}
          <View style={[s.setItem, s.topLine]}>
            <View style={s.fill}>
              <Text style={s.setTitle}>하루 전 일정 리마인드</Text>
              <Text style={s.small}>내일 일정이 있으면 오늘 이 시간에 알려 드려요.</Text>
            </View>
            <TimeButton s={s} c={c} compact label="리마인드 시간" value={settings.remindTime} active={pick === 'remindTime'} onPress={() => togglePick('remindTime')} />
            <Switch value={settings.remindOn} onValueChange={(v) => putSettings({ remindOn: v })} />
          </View>
          {wheelFor('remindTime')}
          <View style={[s.setItem, s.topLine]}>
            <View style={s.fill}>
              <Text style={s.setTitle}>휴대폰 알림</Text>
              <Text style={s.small}>
                {!N.supported
                  ? '웹 미리보기에서는 알림을 쓸 수 없어요. 휴대폰에서 열어 주세요.'
                  : perm === 'granted'
                    ? `켜져 있어요. 앱을 닫아도 휴대폰이 정해진 시간에 알려 줘요.${count != null ? ` (예약된 알림 ${count}개)` : ''}`
                    : perm === 'denied'
                      ? '꺼져 있어요. 휴대폰 설정 > 알림에서 이 앱을 허용해 주세요.'
                      : '알림을 켜면 위 시간에 알려 드려요.'}
              </Text>
            </View>
            {N.supported && perm !== 'granted' && perm !== 'denied' && (
              <Pressable style={s.btn} onPress={enable}><Text style={s.btnText}>켜기</Text></Pressable>
            )}
            {N.supported && perm === 'granted' && (
              <Pressable style={s.ghostLine} onPress={() => N.sendTest().then(() => flash('5초 뒤에 테스트 알림이 와요'))}>
                <Text style={s.body}>테스트</Text>
              </Pressable>
            )}
          </View>
        </View>

        <Text style={s.gl}>AI</Text>
        <View style={s.grp}>
          <View style={[s.setItem, { alignItems: 'flex-start', flexDirection: 'column', gap: 10 }]}>
            <View>
              <Text style={s.setTitle}>Claude API 키</Text>
              <Text style={s.small}>
                {apiKey
                  ? `저장됨 (…${apiKey.slice(-4)}). 휴대폰의 보안 저장소에만 보관돼요.`
                  : 'AI 대화와 기록 정리에 필요해요. platform.claude.com의 API Keys에서 만들 수 있고, 사용한 만큼 요금이 나가요.'}
              </Text>
            </View>
            <TextInput
              style={[s.input, { alignSelf: 'stretch' }]}
              value={keyDraft}
              onChangeText={setKeyDraft}
              placeholder={apiKey ? '새 키로 바꾸려면 입력' : 'sk-ant-…'}
              placeholderTextColor={c.muted}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
            />
            <View style={[s.row, { gap: 8 }]}>
              <Pressable
                style={[s.btn, !keyDraft.trim() && { opacity: 0.35 }]}
                disabled={!keyDraft.trim()}
                onPress={async () => { const k = keyDraft.trim(); await setApiKey(k); setKey(k); setKeyDraft(''); flash('API 키를 저장했어요'); }}
              >
                <Text style={s.btnText}>저장</Text>
              </Pressable>
              {!!apiKey && (
                <Pressable style={s.ghostLine} onPress={async () => { await setApiKey(''); setKey(''); flash('API 키를 지웠어요'); }}>
                  <Text style={s.body}>지우기</Text>
                </Pressable>
              )}
            </View>
          </View>
        </View>

        <Text style={s.gl}>기록</Text>
        <View style={s.grp}>
          <View style={s.setItem}>
            <Text style={s.small}>일정 {events.length}개 · 하루 기록 {Object.keys(logs).length}일.{' '}
              {user
                ? '휴대폰에 저장되고, 내 계정 서버에도 자동으로 백업돼요. 내 계정으로만 볼 수 있어요. AI에게 물을 때 Claude API로 보내져요.'
                : '지금은 이 휴대폰 안에만 저장돼요. 위에서 로그인하면 자동으로 백업돼요. AI에게 물을 때만 Claude API로 보내져요.'}
            </Text>
          </View>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/* ------------------------------------------------------------------ */
/* Small pieces                                                        */
/* ------------------------------------------------------------------ */

function hhmm() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function IconBtn({ s, c, name, label, onPress }) {
  return (
    <Pressable style={s.iconBtn} onPress={onPress} accessibilityLabel={label} hitSlop={6}>
      <Ionicons name={name} size={20} color={c.ink} />
    </Pressable>
  );
}

function Callout({ s, c, icon, bold, text, action, onPress, warm }) {
  return (
    <View style={[s.callout, warm && { backgroundColor: c.warm }]}>
      <Ionicons name={icon} size={18} color={warm ? c.warmInk : c.muted} />
      <Text style={[s.body, s.fill, { fontSize: 14 }]} numberOfLines={2}>
        {bold ? <Text style={{ fontWeight: '700', color: c.strong }}>{bold} · </Text> : null}
        {text}
      </Text>
      <Pressable style={s.calloutBtn} onPress={onPress}><Text style={[s.body, { fontSize: 13 }]}>{action}</Text></Pressable>
    </View>
  );
}

const hm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
const asDate = (t, fallback) => {
  const p = parseTime(t) || parseTime(fallback) || [9, 0];
  const d = new Date();
  d.setHours(p[0], p[1], 0, 0);
  return d;
};

// A tappable time value. Tapping it opens a scroll wheel (see Wheel).
function TimeButton({ s, c, label, value, placeholder, active, onPress, onClear, compact, icon = 'time-outline' }) {
  const box = (
    <Pressable
      style={[compact ? s.timePill : s.input, s.row, { borderWidth: 1, borderColor: 'transparent' }, active && { borderColor: c.blue }]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${label || '시간'} ${value || placeholder}`}
    >
      <Text style={[s.timeText, !value && { color: c.muted }, s.fill]}>{value || placeholder}</Text>
      {!!value && onClear ? (
        <Pressable onPress={onClear} hitSlop={10} accessibilityLabel="시간 지우기">
          <Ionicons name="close-circle" size={18} color={c.muted} />
        </Pressable>
      ) : (
        !compact && <Ionicons name={icon} size={17} color={c.muted} />
      )}
    </Pressable>
  );
  if (compact) return box;
  return (
    <View style={[s.fill, { marginTop: 10 }]}>
      <Text style={s.fieldLabel}>{label}</Text>
      {box}
    </View>
  );
}

// Scroll-wheel date or time picker. iOS shows it inline; Android opens its own dialog.
function Wheel({ s, value, fallback, onChange, onDone, mode = 'time', min }) {
  const dark = useColorScheme() === 'dark';
  const ios = Platform.OS === 'ios';
  return (
    <View style={ios && s.wheel}>
      <DateTimePicker
        value={mode === 'date' ? parse(value || fallback) : asDate(value, fallback)}
        mode={mode}
        display="spinner"
        locale="ko-KR"
        minimumDate={min ? parse(min) : undefined}
        themeVariant={dark ? 'dark' : 'light'}
        onChange={(e, d) => {
          if (!ios) onDone();
          if (e.type === 'dismissed' || !d) return;
          onChange(mode === 'date' ? ymd(d) : hm(d));
        }}
        style={ios ? { height: 190 } : undefined}
      />
      {ios && (
        <Pressable style={[s.ghostLine, { alignSelf: 'flex-end', marginTop: 2 }]} onPress={onDone}>
          <Text style={s.body}>완료</Text>
        </Pressable>
      )}
    </View>
  );
}

function Field({ s, c, label, ...props }) {
  return (
    <View style={[s.fill, { marginTop: 10 }]}>
      <Text style={s.fieldLabel}>{label}</Text>
      <TextInput style={s.input} placeholderTextColor={c.muted} {...props} />
    </View>
  );
}

function makeStyles(c) {
  return StyleSheet.create({
    fill: { flex: 1, backgroundColor: 'transparent' },
    center: { alignItems: 'center', justifyContent: 'center', backgroundColor: c.bg },
    page: { padding: 18, paddingBottom: 40, backgroundColor: c.bg, maxWidth: 720, width: '100%', alignSelf: 'center' },
    row: { flexDirection: 'row', alignItems: 'center' },
    row2: { flexDirection: 'row', gap: 10 },
    between: { justifyContent: 'space-between' },
    h1: { fontSize: 26, fontWeight: '700', color: c.strong, letterSpacing: -0.5 },
    h2: { fontSize: 20, fontWeight: '700', color: c.strong, marginTop: 22, marginBottom: 10, letterSpacing: -0.4 },
    body: { fontSize: 15, color: c.ink, lineHeight: 22 },
    muted: { fontSize: 14, color: c.muted },
    small: { fontSize: 13, color: c.muted, lineHeight: 19 },
    label: { fontSize: 13, fontWeight: '600', color: c.muted },
    empty: { paddingVertical: 8, paddingHorizontal: 8 },
    ph: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 },
    iconBtn: { width: 40, height: 40, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
    pill: { borderWidth: 1, borderColor: c.line, borderRadius: 8, paddingHorizontal: 12, height: 36, justifyContent: 'center' },
    pillText: { fontSize: 14, color: c.ink, fontWeight: '500' },

    callout: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: c.side, borderRadius: 10, paddingVertical: 10, paddingLeft: 14, paddingRight: 10, marginBottom: 8 },
    calloutBtn: { backgroundColor: c.bg, borderWidth: 1, borderColor: c.line, borderRadius: 8, paddingHorizontal: 12, height: 34, justifyContent: 'center' },

    wd: { flexDirection: 'row', marginTop: 6 },
    wdText: { width: `${100 / 7}%`, textAlign: 'center', fontSize: 12, color: c.muted, paddingVertical: 6 },
    grid: { flexDirection: 'row', flexWrap: 'wrap' },
    cell: { width: `${100 / 7}%`, height: CELL_H, alignItems: 'center', paddingTop: 4 },
    num: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
    numText: { fontSize: 15, color: c.ink },
    dots: { flexDirection: 'row', gap: 3, height: 8, alignItems: 'center', marginTop: 2 },
    dot: { width: 5, height: 5, borderRadius: 3 },

    sh: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 },
    shBtn: { flexDirection: 'row', alignItems: 'center', gap: 2, paddingHorizontal: 8, height: 32 },
    kids: { marginLeft: 86, marginBottom: 6, borderLeftWidth: 2, borderLeftColor: c.line, paddingLeft: 12 },
    kid: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingVertical: 6 },
    item: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, paddingHorizontal: 8, borderRadius: 8 },
    itemTime: { width: 46, fontSize: 13, color: c.muted, fontVariant: ['tabular-nums'] },
    delBtn: { paddingHorizontal: 6, paddingVertical: 4 },

    // No lineHeight here: on iOS a text field's caret is as tall as its line height.
    logInput: { minHeight: 140, backgroundColor: c.side, borderRadius: 10, padding: 14, paddingTop: 14, fontSize: 16, color: c.ink },
    tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 12 },
    tag: { fontSize: 12, color: c.ink, borderWidth: 1, borderColor: c.line, backgroundColor: c.side, borderRadius: 99, paddingHorizontal: 10, paddingVertical: 3, overflow: 'hidden' },
    tagP: { backgroundColor: c.tag, color: c.tagInk, borderColor: 'transparent' },

    btn: { backgroundColor: c.btn, borderRadius: 8, paddingHorizontal: 16, height: 40, alignItems: 'center', justifyContent: 'center' },
    btnText: { color: c.btnInk, fontWeight: '600', fontSize: 15 },
    ghost: { borderRadius: 8, paddingHorizontal: 16, height: 40, justifyContent: 'center' },
    ghostLine: { borderRadius: 8, paddingHorizontal: 14, height: 38, justifyContent: 'center', borderWidth: 1, borderColor: c.line },

    scrim: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(15,15,15,0.35)' },
    sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: c.bg, borderTopLeftRadius: 16, borderTopRightRadius: 16, paddingHorizontal: 18, paddingTop: 10 },
    grab: { width: 40, height: 5, borderRadius: 3, backgroundColor: c.line, alignSelf: 'center', marginBottom: 12 },
    sheetTop: { paddingTop: 2, paddingBottom: 6 },
    timePill: { backgroundColor: c.side, borderRadius: 8, paddingHorizontal: 12, height: 36, minWidth: 74, gap: 6, borderWidth: 1, borderColor: 'transparent' },
    timeText: { fontSize: 16, color: c.ink, fontVariant: ['tabular-nums'] },
    wheel: { marginTop: 8, paddingBottom: 4 },
    hr: { height: StyleSheet.hairlineWidth, backgroundColor: c.line, marginTop: 18, marginBottom: 14 },
    logText: { fontSize: 16, lineHeight: 25, color: c.ink, paddingVertical: 2 },
    fieldLabel: { fontSize: 13, color: c.muted, marginBottom: 4 },
    input: { backgroundColor: c.side, borderRadius: 8, paddingHorizontal: 12, height: 44, fontSize: 16, color: c.ink },

    hero: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingVertical: 40 },
    sugs: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, width: '100%' },
    sug: { flexGrow: 1, flexBasis: '45%', borderWidth: 1, borderColor: c.line, borderRadius: 12, padding: 12, gap: 2 },
    userMsg: { alignSelf: 'flex-end', maxWidth: '82%', backgroundColor: c.hover, borderRadius: 20, paddingVertical: 10, paddingHorizontal: 16, marginBottom: 18 },
    botRow: { flexDirection: 'row', gap: 12, alignItems: 'flex-start', marginBottom: 22 },
    av: { width: 28, height: 28, borderRadius: 14, borderWidth: 1, borderColor: c.line, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
    msgText: { fontSize: 15.5, lineHeight: 25, color: c.ink },
    composerWrap: { paddingHorizontal: 14, paddingTop: 6, paddingBottom: 10, backgroundColor: c.bg },
    composer: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, backgroundColor: c.side, borderWidth: 1, borderColor: c.line, borderRadius: 26, paddingLeft: 18, padding: 6, maxWidth: 720, width: '100%', alignSelf: 'center' },
    composerInput: { flex: 1, fontSize: 16, color: c.ink, maxHeight: 140, paddingTop: 9, paddingBottom: 9 },
    send: { width: 38, height: 38, borderRadius: 19, backgroundColor: c.btn, alignItems: 'center', justifyContent: 'center' },

    gl: { fontSize: 13, fontWeight: '600', color: c.muted, marginBottom: 8, marginLeft: 4 },
    grp: { borderWidth: 1, borderColor: c.line, borderRadius: 12, marginBottom: 22, overflow: 'hidden' },
    setItem: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14 },
    topLine: { borderTopWidth: 1, borderTopColor: c.line },
    setTitle: { fontSize: 15, fontWeight: '600', color: c.strong, marginBottom: 2 },
    time: { width: 64, height: 38, borderRadius: 8, backgroundColor: c.side, textAlign: 'center', fontSize: 15, color: c.ink, fontVariant: ['tabular-nums'] },

    tabbar: { flexDirection: 'row', borderTopWidth: 1, borderTopColor: c.line, backgroundColor: c.bg, paddingTop: 6 },
    tabbtn: { flex: 1, alignItems: 'center', gap: 2, paddingVertical: 2 },
    tablabel: { fontSize: 11, color: c.muted },
    toast: { position: 'absolute', alignSelf: 'center', backgroundColor: c.btn, borderRadius: 99, paddingHorizontal: 16, paddingVertical: 9 },
    toastText: { color: c.btnInk, fontSize: 14 },
  });
}
