import { readFileSync } from 'node:fs';
import path from 'node:path';
import { GATE_CLASS } from '../rules/gates.js';

export interface KnowledgeAnswer {
  answer: string;
  citations: string[];
}

const FILES = [
  'docs/plan_v2.md',
  'docs/system-v2.md',
  'docs/task_v3.md',
  'src/rules/rules.v2.json',
  'src/rules/gates.ts'
];

const GATE_FN: Record<string, string> = {
  data: 'gateData',
  trend4: 'gateTrend',
  flow3: 'gateFlow',
  cost: 'gateCost',
  reach: 'gateReach',
  rr: 'gateRR',
  corr: 'gateCorr',
  sess: 'gateSession',
  vol: 'gateVol',
  mag: 'gateMagnet',
  mag0: 'gateMagnet',
  mag03: 'gateMagnet'
};

function linesOf(file: string): string[] {
  try {
    return readFileSync(path.resolve(process.cwd(), file), 'utf8').split(/\r?\n/);
  } catch {
    return [];
  }
}

function lineOf(file: string, pattern: RegExp): number | null {
  const lines = linesOf(file);
  for (let index = 0; index < lines.length; index += 1) {
    if (pattern.test(lines[index] ?? '')) return index + 1;
  }
  return null;
}

function gateAnswer(): KnowledgeAnswer {
  const ids = Object.keys(GATE_CLASS).filter((id) => id !== 'mag');
  const scoring = ['data', 'trend4', 'flow3', 'cost', 'reach', 'rr', 'corr'];
  const extras = ids.filter((id) => !scoring.includes(id));
  const citations: string[] = [];
  const describe = (id: string): string => {
    const fn = GATE_FN[id] ?? 'gateData';
    const line = lineOf('src/rules/gates.ts', new RegExp(`export function ${fn}\\b`));
    if (line) citations.push(`src/rules/gates.ts:${line}`);
    return `${id} (${GATE_CLASS[id]})`;
  };
  return {
    answer: `7 gate chấm điểm X/7: ${scoring.map(describe).join(', ')}. Gate bổ sung theo ruleset: ${extras.map(describe).join(', ')}. Hard gate không được vượt; soft gate chỉ trừ điểm/giảm size; reach có thể sửa bằng horizon.`,
    citations: [...new Set(citations)]
  };
}

function costAnswer(): KnowledgeAnswer {
  const line = lineOf('src/rules/rules.v2.json', /"costGate"/);
  return {
    answer: 'Ngưỡng cost gate: crypto 0,10; tradfi 0,12 (feeR = 2×fee / stopPct).',
    citations: line ? [`src/rules/rules.v2.json:${line}`] : []
  };
}

function reachAnswer(): KnowledgeAnswer {
  const lines = linesOf('src/rules/rules.v2.json');
  const hits = lines
    .map((text, index) => ({ text, line: index + 1 }))
    .filter((row) => /"12h"/.test(row.text))
    .map((row) => `src/rules/rules.v2.json:${row.line}`);
  return {
    answer: 'Bảng reach 12h: crypto tp1Max 2,08% / p90 5,22%; tradfi tp1Max 1,74% / p90 5,13%.',
    citations: hits
  };
}

export function answerKnowledge(question: string): KnowledgeAnswer {
  const q = question.toLowerCase();
  if (/\bcost\b|fee\s*r|phí/i.test(q)) return costAnswer();
  if (/reach|12\s*h|tp1max/i.test(q)) return reachAnswer();
  if (/(7|bảy)\s*(gate|điều kiện|dieu kien)/i.test(q) || /^gate\b|gate\s*(là gì|la gi)/i.test(q)) return gateAnswer();

  const keywords = q.split(/[^a-z0-9à-ỹ]+/i).filter((word) => word.length >= 4).slice(0, 6);
  if (keywords.length === 0) {
    return { answer: 'Câu hỏi chưa đủ rõ. Hãy hỏi về gate, risk, reach, cost hoặc quy trình hệ thống.', citations: [] };
  }
  const scored: Array<{ file: string; line: number; text: string; score: number }> = [];
  for (const file of FILES) {
    const lines = linesOf(file);
    for (let index = 0; index < lines.length; index += 1) {
      const text = lines[index] ?? '';
      const score = keywords.reduce((sum, keyword) => sum + (text.toLowerCase().includes(keyword) ? 1 : 0), 0);
      if (score > 0) scored.push({ file, line: index + 1, text: text.trim(), score });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, 3);
  if (top.length === 0) {
    return { answer: 'Không có trong hệ thống. Tôi không tìm thấy tài liệu/rule nào khớp câu hỏi này.', citations: [] };
  }
  return {
    answer: top.map((row) => `${row.file}:${row.line} — ${row.text.slice(0, 220)}`).join('\n'),
    citations: top.map((row) => `${row.file}:${row.line}`)
  };
}
