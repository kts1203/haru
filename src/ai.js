import Anthropic from '@anthropic-ai/sdk';
import { fmtLong, lastDay, timeRange, today } from './date';

const MODEL = 'claude-opus-5-5';

// The key is typed by the user on their own phone and kept in its secure
// store; the app talks to the API directly, so the browser-environment guard
// is turned off on purpose.
const client = (apiKey) => new Anthropic({ apiKey, dangerouslyAllowBrowser: true });

// Server-side refusal fallback: on a policy decline the API reruns the
// request on a fallback model inside the same call.
const base = {
  model: MODEL,
  betas: ['server-side-fallback-2026-07-01'],
  fallbacks: 'default',
};

const textOf = (res) =>
  res.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('')
    .trim();

export function recordLines(events, logs) {
  const rows = [];
  for (const l of Object.values(logs)) {
    const t = l.tags;
    rows.push({
      d: l.date,
      s: `[${fmtLong(l.date)} 하루 기록] ${l.text || '-'}${l.feel ? ` / 생각·감정: ${l.feel}` : ''}${
        t ? ` (사람: ${(t.people || []).join(', ') || '-'} / 장소: ${(t.places || []).join(', ') || '-'})` : ''
      }`,
    });
  }
  for (const e of events) {
    rows.push({
      d: e.date,
      s: `[${fmtLong(e.date)}${lastDay(e) !== e.date ? ' ~ ' + fmtLong(e.endDate) : ''}${e.time ? ' ' + timeRange(e) : ''} 일정] ${e.title}${e.people ? ` / 함께: ${e.people}` : ''}${
        e.place ? ` / 장소: ${e.place}` : ''
      }${e.note ? ` / 메모: ${e.note}` : ''}`,
    });
  }
  rows.sort((a, b) => a.d.localeCompare(b.d));
  return rows.map((r) => r.s).join('\n');
}

export async function ask({ apiKey, history, events, logs }) {
  const system = [
    {
      type: 'text',
      text:
        '너는 사용자의 개인 비서다. 아래는 사용자가 직접 남긴 캘린더 일정과 하루 기록이다.\n' +
        '규칙: 기록에 근거해서만 답한다. 날짜는 "2026년 12월 20일 (일)"처럼 요일까지 말한다. ' +
        '해당 기록이 없으면 없다고 솔직히 말하고 지어내지 않는다. 한국어로 짧고 다정하게, 마크다운 기호 없이 답한다.\n\n' +
        `=== 기록 ===\n${recordLines(events, logs) || '(아직 기록이 없음)'}\n=== 끝 ===`,
      cache_control: { type: 'ephemeral' },
    },
  ];
  const msgs = history.slice(-16);
  while (msgs.length && msgs[0].role !== 'user') msgs.shift();
  // Today's date goes with the newest question, after the cached prefix.
  const last = msgs[msgs.length - 1];
  const messages = [
    ...msgs.slice(0, -1),
    { role: 'user', content: `(오늘은 ${fmtLong(today())})\n${last.content}` },
  ];

  const res = await client(apiKey).beta.messages.create({
    ...base,
    max_tokens: 4000,
    output_config: { effort: 'low' },
    system,
    messages,
  });
  if (res.stop_reason === 'refusal') return '이 질문에는 답할 수 없어요.';
  return textOf(res) || '(답을 받지 못했어요)';
}

// Pulls people, places and activities out of a day's log so they can be
// shown as tags and searched later.
export async function tagLog({ apiKey, date, text, feel, events }) {
  const ev = events
    .filter((e) => e.date <= date && lastDay(e) >= date)
    .map((e) => [timeRange(e), e.title, e.people, e.place].filter(Boolean).join(' '))
    .join('; ');
  const res = await client(apiKey).beta.messages.create({
    ...base,
    max_tokens: 1000,
    output_config: { effort: 'low' },
    messages: [
      {
        role: 'user',
        content:
          `다음은 사용자가 ${fmtLong(date)}에 쓴 하루 기록이다. 나중에 검색할 수 있도록 정리해라.\n` +
          `그날 캘린더 일정: ${ev || '없음'}\n한 일:\n"""${text || '-'}"""\n` +
          (feel ? `생각·감정:\n"""${feel}"""\n` : '') +
          '\n' +
          'JSON 하나만 답하라, 다른 말은 쓰지 말 것: {"people":[만난 사람 이름들],"places":[간 장소들],' +
          '"activities":[한 일, 각 2~6단어],"summary":"한 문장 요약(40자 이내)"}. 기록에 없는 내용은 지어내지 말 것.',
      },
    ],
  });
  const raw = textOf(res);
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return null;
  const j = JSON.parse(m[0]);
  const arr = (v) => (Array.isArray(v) ? v.map(String).filter(Boolean).slice(0, 12) : []);
  return {
    people: arr(j.people),
    places: arr(j.places),
    activities: arr(j.activities),
    summary: String(j.summary || '').slice(0, 120),
  };
}

export function errorText(err) {
  if (err instanceof Anthropic.AuthenticationError) return 'API 키가 올바르지 않아요. 설정에서 다시 넣어 주세요.';
  if (err instanceof Anthropic.RateLimitError) return '요청이 많아요. 잠시 후 다시 물어봐 주세요.';
  if (err instanceof Anthropic.APIConnectionError) return '인터넷 연결을 확인해 주세요.';
  if (err instanceof Anthropic.APIError) {
    if (/credit/i.test(err.message)) return 'API 크레딧이 부족해요. Claude Console에서 충전해 주세요.';
    return `답을 받지 못했어요 (${err.status ?? '오류'}).`;
  }
  return '답을 받지 못했어요.';
}
