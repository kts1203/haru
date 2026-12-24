export const WD = ['일', '월', '화', '수', '목', '금', '토'];
export const pad = (n) => String(n).padStart(2, '0');

// Local calendar date as "YYYY-MM-DD" (never toISOString, which is UTC).
export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export const parse = (s) => {
  const [y, m, d] = String(s).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
};

export const addDays = (s, n) => {
  const d = parse(s);
  d.setDate(d.getDate() + n);
  return ymd(d);
};

export const today = () => ymd(new Date());

export const fmtLong = (s) => {
  const d = parse(s);
  return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 (${WD[d.getDay()]})`;
};

export const fmtShort = (s) => {
  const d = parse(s);
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${WD[d.getDay()]}요일`;
};

// "HH:MM" -> [h, m], or null when it isn't a valid time.
export const parseTime = (t) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  return [h, mi];
};

export const normTime = (t) => {
  const p = parseTime(t);
  return p ? `${pad(p[0])}:${pad(p[1])}` : '';
};

// An event's time as "19:00" or "19:00~21:00"; '' for all-day events.
export const timeRange = (e) => (e.time ? e.time + (e.endTime ? '~' + e.endTime : '') : '');

// Multi-day events carry endDate ("YYYY-MM-DD"); single-day ones leave it empty.
export const lastDay = (e) => (e.endDate && e.endDate > e.date ? e.endDate : e.date);

export const fmtDay = (s) => {
  const d = parse(s);
  return `${d.getMonth() + 1}월 ${d.getDate()}일 (${WD[d.getDay()]})`;
};

// "12월 4일~6일" or "12월 30일~1월 2일"; '' for a single day.
export const dateSpan = (e) => {
  if (lastDay(e) === e.date) return '';
  const a = parse(e.date);
  const b = parse(e.endDate);
  const sameMonth = a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth();
  return `${a.getMonth() + 1}월 ${a.getDate()}일~${sameMonth ? '' : b.getMonth() + 1 + '월 '}${b.getDate()}일`;
};

export const daysBetween = (a, b) => Math.round((parse(b) - parse(a)) / 86400000);
