// 忘却曲線（FSRS）による出題スケジュール
import { fsrs, generatorParameters, createEmptyCard, Rating, State, type Card as FsrsCard, type Grade } from 'ts-fsrs';

/** IndexedDB に保存する FSRS の状態（日時はミリ秒） */
export interface SrsState {
  due: number;
  stability: number;
  difficulty: number;
  scheduled_days: number;
  reps: number;
  lapses: number;
  learning_steps: number;
  state: number;
  last_review?: number;
}

/** 目標の定着率（思い出せる確率が 90% まで下がったら出題） */
export const TARGET_RETENTION = 0.9;
/** この秒数以内に正解し、語呂も思い出せたら「即答」 */
export const QUICK_SECONDS = 20;

const scheduler = fsrs(generatorParameters({ request_retention: TARGET_RETENTION, enable_fuzz: true, enable_short_term: true }));

const toFsrs = (s: SrsState): FsrsCard => ({
  ...s,
  due: new Date(s.due),
  last_review: s.last_review != null ? new Date(s.last_review) : undefined,
} as unknown as FsrsCard);

const fromFsrs = (c: FsrsCard): SrsState => {
  const x = c as unknown as Record<string, unknown>;
  return {
    due: new Date(x.due as Date).getTime(),
    stability: x.stability as number,
    difficulty: x.difficulty as number,
    scheduled_days: x.scheduled_days as number,
    reps: x.reps as number,
    lapses: x.lapses as number,
    learning_steps: (x.learning_steps as number) ?? 0,
    state: x.state as number,
    last_review: x.last_review ? new Date(x.last_review as Date).getTime() : undefined,
  };
};

export type RatingName = 'again' | 'hard' | 'good' | 'easy';
const RATING: Record<RatingName, Grade> = { again: Rating.Again, hard: Rating.Hard, good: Rating.Good, easy: Rating.Easy };

/**
 * 解答から評価を決める
 * - 不正解 → Again（もう一度）
 * - 正解だが語呂を思い出せなかった（勘・消去法） → Hard
 * - 正解で語呂も思い出せた → Good（20秒以内なら Easy）
 */
export function ratingFor(correct: boolean, recalled: boolean | null, durationMs: number): RatingName {
  if (!correct) return 'again';
  if (recalled === false) return 'hard';
  if (recalled === true && durationMs <= QUICK_SECONDS * 1000) return 'easy';
  return 'good';
}

/**
 * 計算問題の評価（語呂も即答判定も使わない）
 * - 不正解 → Again ／ 正解だが自信なし → Hard ／ 計算で解けた → Good
 */
export function ratingForCalc(correct: boolean, confident: boolean | null): RatingName {
  if (!correct) return 'again';
  return confident === false ? 'hard' : 'good';
}

/** 評価を反映した新しい状態 */
export function review(prev: SrsState | undefined, rating: RatingName, at: number): SrsState {
  const card = prev ? toFsrs(prev) : createEmptyCard(new Date(at));
  const rec = scheduler.next(card, new Date(at), RATING[rating]) as unknown as { card: FsrsCard };
  return fromFsrs(rec.card);
}

/** 今この瞬間に思い出せる確率（0〜1）。未学習は 0 */
export function retrievability(s: SrsState | undefined, now = Date.now()): number {
  if (!s || s.state === State.New) return 0;
  const r = scheduler.retrievability(toFsrs(s), new Date(now));
  return typeof r === 'number' && isFinite(r) ? r : 0;
}

export const isLearning = (s?: SrsState) => !!s && (s.state === State.Learning || s.state === State.Relearning);

/**
 * 今出す問題か
 * - 解き直し中（間違えた直後など、数分〜数十分後に出す問題）は、その時刻が来てから
 * - それ以外は、今日が期限なら
 */
export const isDueNow = (s: SrsState, due = s.due, now = Date.now()) => due <= (isLearning(s) ? now : endOfToday(now));

export function endOfToday(now = Date.now()) {
  const d = new Date(now); d.setHours(23, 59, 59, 999); return d.getTime();
}
export function startOfToday(now = Date.now()) {
  const d = new Date(now); d.setHours(0, 0, 0, 0); return d.getTime();
}

/** 「今日」「明日」「3日後」「12月5日」のような表示 */
export function dueLabel(due: number, now = Date.now()): string {
  const days = Math.round((startOfToday(due) - startOfToday(now)) / 86400000);
  if (days <= 0) return '今日';
  if (days === 1) return '明日';
  if (days < 30) return `${days}日後`;
  const d = new Date(due);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

// 1日に新しく出す問題の数（科目ごとの設定）。まだ決めていない科目は、以前の全科目共通の設定を引き継ぐ
const NEW_KEY = 'newPerDay';
const NEW_BY_SUBJECT_KEY = 'newPerDayBySubject';
const readNewBySubject = (): Record<string, number> => {
  try { return JSON.parse(localStorage.getItem(NEW_BY_SUBJECT_KEY) ?? '{}') ?? {}; } catch { return {}; }
};
export const getNewPerDay = (subject: string): number => readNewBySubject()[subject] ?? Number(localStorage.getItem(NEW_KEY) ?? 10);
export const setNewPerDay = (subject: string, n: number) =>
  localStorage.setItem(NEW_BY_SUBJECT_KEY, JSON.stringify({ ...readNewBySubject(), [subject]: n }));

/** 回の並び順（平成→令和、年、上期→下期） */
export function examSortKeyOf(exam: string): number {
  const m = exam.match(/^([HR])(\d+)/);
  if (!m) return 0;
  const year = (m[1] === 'H' ? 1988 : 2018) + Number(m[2]);
  return year * 10 + (exam.includes('下期') ? 2 : exam.includes('上期') ? 1 : 0);
}

// ---- 受験日（CBT）。科目ごとに設定でき、残り日数を出す ----
const EXAM_DATES_KEY = 'examDates';
const DEFAULT_EXAM_DATES: Record<string, string> = { 理論: '2027-02-13', 機械: '2027-02-20', 法規: '2027-02-27' };
export function getExamDates(): Record<string, string> {
  try { return { ...DEFAULT_EXAM_DATES, ...JSON.parse(localStorage.getItem(EXAM_DATES_KEY) ?? '{}') }; } catch { return { ...DEFAULT_EXAM_DATES }; }
}
export function setExamDate(subject: string, date: string) {
  localStorage.setItem(EXAM_DATES_KEY, JSON.stringify({ ...getExamDates(), [subject]: date }));
}
/** 受験日まであと何日か（今日が試験日なら 0、過ぎていれば負、未設定なら null） */
export function daysUntil(date: string | undefined, now = Date.now()): number | null {
  if (!date) return null;
  const [y, m, d] = date.split('-').map(Number);
  if (!y || !m || !d) return null;
  return Math.round((new Date(y, m - 1, d).getTime() - startOfToday(now)) / 86400000);
}

// ---- 試験日に合わせた前倒しと、進み具合の試算 ----
/** 試験前の仕上げの期間（日）。新しい問題はこの期間の前までに終え、期間中に全問をもう一度見直す */
export const FINAL_DAYS = 14;
/** 仕上げの出題は、前回解いた日から最低この日数はあける */
const FINAL_GAP_DAYS = 7;

const parseDay = (date: string) => { const [y, m, d] = date.split('-').map(Number); return new Date(y, m - 1, d).getTime(); };
const addDays = (t: number, n: number) => { const d = new Date(t); d.setDate(d.getDate() + n); return d.getTime(); };
const dayDiff = (a: number, b: number) => Math.round((startOfToday(b) - startOfToday(a)) / 86400000);
/** 問題ごとに決まった数を作る（毎回同じ日になるように）。(a)(b) は同じ数にする */
function hashOf(cardId: string): number {
  let h = 2166136261;
  for (const ch of cardId.replace(/-[ab]$/, '')) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619);
  return (h ^ (h >>> 15)) >>> 0;
}

/**
 * 次に出す日時。FSRS の予定が試験日以降になる問題は、試験前の FINAL_DAYS 日間に散らして前倒しする。
 * 保存してある予定は書き換えないので、試験日を変えればすぐ計算し直される。
 * すでに仕上げの期間に入ってから解いた問題と、試験が終わった科目は FSRS の予定のまま
 */
export function effectiveDue(s: SrsState, cardId: string, examDate: string | undefined, now = Date.now()): number {
  const left = daysUntil(examDate, now);
  if (left == null || left < 0 || isLearning(s)) return s.due;
  const exam = parseDay(examDate!);
  if (s.due < exam) return s.due;
  const last = s.last_review ?? 0;
  if (last >= addDays(exam, -FINAL_DAYS)) return s.due;
  const from = Math.max(addDays(exam, -FINAL_DAYS), addDays(startOfToday(last), FINAL_GAP_DAYS));
  return addDays(from, hashOf(cardId) % Math.max(1, dayDiff(from, exam)));
}

export interface Plan {
  started: boolean;        // 1問でも解いたか
  diff: number;            // 予定との差（問）。プラスなら進み、マイナスなら遅れ
  diffDays: number;        // 予定との差（日数分）
  remaining: number;       // まだ解いていない問題
  exam: number;            // 試験日
  finalStage: boolean;     // 試験前の仕上げの期間に入っているか
  goal: number;            // 新しい問題を終える期限の日（この日を含む）
  needPerDay: number;      // 期限に間に合わせるのに必要な、1日の新しい問題の数
  pace: number | null;     // 最近（最大7日）の、1日に新しく解いた数。始めて3日たつまでは null
  finish: number | null;   // 今のペースで解き終わる日
}

/**
 * 進み具合の試算。初めて解いた日から、試験の FINAL_DAYS 日前までに全問を同じペースで1周する予定と比べる。
 * 予定は昨日までの分で数える（朝開いたときに、今日の分だけ遅れて見えないように）
 */
export function planFor(total: number, firstAts: number[], examDate: string | undefined, now = Date.now()): Plan | null {
  const left = daysUntil(examDate, now);
  if (left == null || left <= 0 || total === 0) return null;
  const today = startOfToday(now), exam = parseDay(examDate!);
  const begin = firstAts.length ? startOfToday(Math.min(...firstAts)) : today;
  const finalStart = addDays(exam, -FINAL_DAYS);
  const end = begin < finalStart ? finalStart : exam;            // 予定の終わり（この日の前日まで）
  const perDay = total / Math.max(1, dayDiff(begin, end));       // 予定の1日あたり
  const elapsed = dayDiff(begin, today);
  const diff = firstAts.length - Math.min(total, perDay * elapsed);
  const remaining = total - firstAts.length;
  const deadline = today < finalStart ? finalStart : exam;       // 仕上げの期間に入っていたら、試験前日まで
  const span = Math.min(7, elapsed);
  const since = addDays(today, -span);
  // 始めて3日たつまでは、ペースを決めつけない。今日の分は、入れると上がるときだけ入れる（途中で下がって見えないように）
  const recent = firstAts.filter((t) => t >= since && t < today).length;
  const todayCount = firstAts.filter((t) => t >= today).length;
  const pace = span >= 3 ? Math.max(recent / span, (recent + todayCount) / (span + 1)) : null;
  return {
    started: firstAts.length > 0, diff: Math.round(diff), diffDays: diff / perDay, remaining,
    exam, finalStage: today >= finalStart, goal: addDays(deadline, -1),
    needPerDay: Math.ceil(remaining / Math.max(1, dayDiff(today, deadline))),
    pace, finish: pace && remaining ? addDays(today, Math.ceil(remaining / pace) - 1) : null,
  };
}
