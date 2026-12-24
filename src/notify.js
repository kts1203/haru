import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { addDays, parse, parseTime, timeRange, ymd } from './date';

export const supported = Platform.OS !== 'web';
const CHANNEL = 'haru';
const MAX = 60; // iOS keeps at most 64 pending local notifications.

export async function setupNotifications() {
  if (!supported) return;
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(CHANNEL, {
      name: '하루 알림',
      // Exported at runtime (NotificationChannelManager.types.js); the lint
      // rule can't read that build file's comment-prefixed export.
      // eslint-disable-next-line import/namespace
      importance: Notifications.AndroidImportance.HIGH,
    });
  }
}

export async function permissionState() {
  if (!supported) return 'unsupported';
  const p = await Notifications.getPermissionsAsync();
  return p.granted ? 'granted' : p.canAskAgain === false ? 'denied' : 'undetermined';
}

export async function askPermission() {
  if (!supported) return 'unsupported';
  const p = await Notifications.requestPermissionsAsync();
  return p.granted ? 'granted' : 'denied';
}

const at = (dateStr, time) => {
  const t = parseTime(time);
  if (!t) return null;
  const d = parse(dateStr);
  d.setHours(t[0], t[1], 0, 0);
  return d;
};

// The phone itself holds the schedule, so reminders fire even when the app
// is closed and no computer is on. Rebuilt from scratch after every change:
//  - a daily "what did you do today?" prompt for the next 14 days, skipping
//    days that already have a log;
//  - the day before each upcoming event, at the reminder time.
export async function reschedule({ events, logs, settings }) {
  if (!supported) return 0;
  if ((await permissionState()) !== 'granted') return 0;
  await Notifications.cancelAllScheduledNotificationsAsync();

  const now = new Date();
  const t0 = ymd(now);
  const reqs = [];

  if (settings.dailyOn) {
    for (let i = 0; i < 14; i++) {
      const d = addDays(t0, i);
      const when = at(d, settings.dailyTime);
      if (!when || when <= now || logs[d]) continue;
      reqs.push({
        when,
        title: '오늘 하루 어땠나요?',
        body: '누구를 만나고 무엇을 했는지 기록해 두세요. 나중에 AI가 기억해 드려요.',
        data: { kind: 'log', date: d },
      });
    }
  }

  if (settings.remindOn) {
    const byDate = {};
    const last = addDays(t0, 90);
    for (const e of events) {
      if (e.date > t0 && e.date <= last) (byDate[e.date] ??= []).push(e);
    }
    for (const [d, list] of Object.entries(byDate)) {
      const when = at(addDays(d, -1), settings.remindTime);
      if (!when || when <= now) continue;
      list.sort((a, b) => (a.time || '').localeCompare(b.time || ''));
      reqs.push({
        when,
        title: `내일 일정 ${list.length}개`,
        body: list
          .map((e) => [timeRange(e), e.title, e.place && `@${e.place}`].filter(Boolean).join(' '))
          .join(', '),
        data: { kind: 'event', date: d },
      });
    }
  }

  reqs.sort((a, b) => a.when - b.when);
  for (const r of reqs.slice(0, MAX)) {
    await Notifications.scheduleNotificationAsync({
      content: { title: r.title, body: r.body, data: r.data },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: r.when,
        channelId: CHANNEL,
      },
    });
  }
  return Math.min(reqs.length, MAX);
}

export async function sendTest() {
  if (!supported) return;
  await Notifications.scheduleNotificationAsync({
    content: { title: '하루', body: '알림이 잘 와요. 정해진 시간에 이렇게 알려 드릴게요.', data: { kind: 'test' } },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
      seconds: 5,
      channelId: CHANNEL,
    },
  });
}

export function onTap(cb) {
  if (!supported) return () => {};
  const sub = Notifications.addNotificationResponseReceivedListener((r) => {
    cb(r.notification.request.content.data || {});
  });
  return () => sub.remove();
}
