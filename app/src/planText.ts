// 進み・遅れの試算を文章にする。見出しと説明が食い違わないよう、判定はここにまとめる
import type { Plan } from './srs';

/** 1日に新しく解く数の選択肢 */
export const NEW_CHOICES = [5, 10, 15, 20, 30];
/** 期限からこの日数までのずれは、間に合うとみなす（見込みなので細かく騒がない） */
const SLACK_MS = 3 * 86400000;

export interface PlanText { tone: 'done' | 'new' | 'even' | 'ahead' | 'behind' | 'risk'; title: string; lines: string[]; warn: string | null }

const md = (t: number) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()}`; };

export function planText(p: Plan, late: number, newPerDay: number): PlanText {
  const lateLine = late > 0 ? [`昨日までにやる予定だった復習が、${late}問残っています。`] : [];
  if (p.remaining === 0) return { tone: 'done', title: '新しい問題は全部解きました', lines: lateLine, warn: null };

  const n = Math.abs(p.diff), days = Math.round(Math.abs(p.diffDays));
  const now = !p.started ? 'new' : days < 1 ? 'even' : p.diff > 0 ? 'ahead' : 'behind';
  // 最近のペースで間に合うか（まだ分からなければ null）
  const paceOk = p.pace == null ? null : p.finish != null && p.finish < p.exam && p.finish <= p.goal + SLACK_MS;
  // ペースが分からないうちは、設定の数で足りるかを見る
  const settingShort = p.needPerDay > newPerDay && paceOk !== true;
  const goal = p.finalStage ? `試験前日の${md(p.goal)}` : `試験の2週間前（${md(p.goal)}）`;
  const enough = NEW_CHOICES.find((c) => c >= p.needPerDay);

  const lines = [`まだ解いていない問題は${p.remaining}問です。${goal}までに終えるには、1日${p.needPerDay}問解く必要があります。`];
  if (p.pace === 0) lines.push('最近は新しい問題を解いていません。');
  else if (p.pace != null && p.finish != null) {
    // 端数の丸めで「必要な数」と逆の大小に見えないようにする
    const r = Math.round(p.pace);
    const shown = paceOk && p.finish <= p.goal ? Math.max(r, p.needPerDay) : r >= p.needPerDay ? Math.floor(p.pace) : r;
    const rate = shown < 1 || p.pace < 1 && !paceOk ? '1問未満' : `約${shown}問`;
    lines.push(paceOk && p.finish > p.goal ? `最近は1日${rate}なので、${md(p.finish)}ごろに終わる見込みです。期限とほぼ同じなので、このペースで大丈夫です。`
      : paceOk ? `最近は1日${rate}解いているので、このままで間に合います（${md(p.finish)}ごろに終わります）。`
      : p.finish >= p.exam ? `最近は1日${rate}なので、このままだと試験日までに終わりません。`
      : `最近は1日${rate}なので、このままだと終わるのは${md(p.finish)}ごろになり、試験前の復習の時間が減ります。`);
  }
  const warn = !settingShort ? null
    : enough ? `今の設定は1日${newPerDay}問です。${enough}問に増やしてください。`
    : `1日${NEW_CHOICES.at(-1)}問に増やしても、${goal}までには終わりません。`;

  const risk = (now === 'even' || now === 'ahead') && (paceOk === false || settingShort);
  const nowText = now === 'ahead' ? `今は予定より${n}問進んでいます` : '今はほぼ予定どおりです';
  const title = now === 'new' ? 'まだ始めていません'
    : now === 'behind' ? `予定より${n}問遅れています（約${days}日分）`
    : risk ? `${nowText}が、${paceOk === false ? '最近のペース' : '今の設定'}のままだと遅れます`
    : now === 'ahead' ? `予定より${n}問進んでいます（約${days}日分）` : '予定どおりです';
  return { tone: risk ? 'risk' : now, title, lines: [...lines, ...lateLine], warn };
}
