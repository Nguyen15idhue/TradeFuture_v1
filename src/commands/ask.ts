import type { FactPack } from '../factpack.js';

export interface AskResult {
  ok: boolean;
  code?: string;
  answer: string;
}

export function resolveSymbol(text: string): string | null {
  const match = text.toUpperCase().match(/\b[A-Z0-9]{2,15}USDT\b/);
  return match?.[0] ?? null;
}

const trend = (price: number, fast: number | null, slow: number | null): string => {
  if (fast === null || slow === null) return 'n/a';
  if (price > fast && fast > slow) return 'up';
  if (price < fast && fast < slow) return 'down';
  return 'mixed';
};

/** Deterministic, fact-only answer. No AI and no invented numbers. */
export function answerFromPack(pack: FactPack, question: string): AskResult {
  const symbol = resolveSymbol(question);
  if (!symbol) {
    return { ok: false, code: 'OUT_OF_SCOPE', answer: 'Câu hỏi ngoài dữ liệu. Hãy nêu symbol dạng BTCUSDT.' };
  }
  if (symbol !== pack.symbol) {
    return { ok: false, code: 'SYMBOL_MISMATCH', answer: `Fact pack là ${pack.symbol}, không phải ${symbol}.` };
  }

  const price = pack.price.last;
  const atr = pack.structure.atr1hPct;
  const flow = pack.flow.taker3;
  const parts = [
    `${pack.symbol}: giá ${price}`,
    `trend 4h ${trend(price, pack.structure.ema20_4h, pack.structure.ema50_4h)}`,
    `trend 1h ${trend(price, pack.structure.ema20_1h, pack.structure.ema50_1h)}`,
    `taker3 ${flow === null ? 'n/a' : (flow * 100).toFixed(1) + '%'}`,
    `ATR1h ${atr === null ? 'n/a' : atr.toFixed(2) + '%'}`,
    `phiên ${pack.context.session.session}`
  ];
  if (/\/(plan|enter)|\b(vào|mua|bán|long|short)\b/i.test(question)) {
    parts.push('Tôi không tự đặt lệnh; dùng /plan <symbol> <giờ> <long|short>.');
  }
  return { ok: true, answer: parts.join(' | ') };
}
