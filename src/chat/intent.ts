export type ChatIntent = 'knowledge' | 'data' | 'external' | 'refuse' | 'clarify';

export interface IntentResult {
  intent: ChatIntent;
  reason: string;
}

const WEATHER = /(thời tiết|thoi tiet|nhiệt độ|nhiet do|mưa|nắng|nang nóng|dự báo thời tiết)/i;
const TRAFFIC = /(giao thông|giao thong|tắc đường|tac duong|vé tàu|ve tau|vé máy bay|ve may bay)/i;
const POLITICS = /(bầu cử|bau cu|chính trị|chinh tri|tổng thống|tong thong|quốc hội|quoc hoi|đảng phái|dang phai|chiến tranh|chien tranh)/i;
const DAILY = /(nấu ăn|nau an|phim ảnh|phim anh|bóng đá|bong da|sức khỏe|suc khoe|du lịch|du lich|thời trang|thoi trang)/i;
const PREDICTION = /(1 tháng nữa|1 thang nua|tuần sau|tuan sau|dự đoán giá|du doan gia|sẽ tăng bao nhiêu|se tang bao nhieu|liệu có tăng|lieu co tang|giá cuối năm|gia cuoi nam)/i;
const CRYPTO = /(crypto|bitcoin|btc|eth|binance|coin|token|blockchain|tiền số|tien so)/i;
const NEWS = /(tin|news|sự kiện|su kien|ảnh hưởng|anh huong|tác động|tac dong)/i;
const KNOWLEDGE = /(gate|hệ thống|he thong|risk|rule|quy tắc|quy tac|là gì|la gi|cách|quy trình|quy trinh|horizon|reach|funding|checkpoint)/i;
const DATA = /(quét|quet|lệnh tốt nhất|lenh tot nhat|vào không|vao khong|đủ tốt|du tot|vị thế|vi the|pnl|lời lỗ|loi lo|symbol|btcusdt|ethusdt|bnbusdt|xrpusdt|solusdt)/i;
const SYMBOL = /\b[A-Z]{2,10}USDT\b/i;

export const REFUSAL_ANSWER = [
  'Câu này nằm ngoài phạm vi của Market Copilot.',
  'Tôi chỉ trả lời: (1) kiến thức hệ thống (gate/risk/reach), (2) dữ liệu thị trường của hệ thống, (3) tin tức có nguồn.',
  'Ví dụ câu đúng: "7 gate là gì?", "Lệnh tốt nhất giữ 12h?", "Tin gì đang tác động BTC?", "BNB có đủ tốt để vào không?"'
].join('\n');

export function classifyIntent(message: string): IntentResult {
  const text = message.trim();
  if (!text) return { intent: 'clarify', reason: 'tin nhắn rỗng' };

  // A political headline that is explicitly about crypto is external news, not a refusal.
  if (POLITICS.test(text) && CRYPTO.test(text) && NEWS.test(text)) {
    return { intent: 'external', reason: 'chính trị ảnh hưởng crypto → tin có nguồn, không dự báo giá' };
  }
  if (PREDICTION.test(text)) return { intent: 'refuse', reason: 'dự báo giá viễn vông' };
  if (WEATHER.test(text) || TRAFFIC.test(text) || POLITICS.test(text) || DAILY.test(text)) {
    return { intent: 'refuse', reason: 'ngoài phạm vi (thời tiết/giao thông/chính trị/đời sống)' };
  }
  if (SYMBOL.test(text) || DATA.test(text)) return { intent: 'data', reason: 'dữ liệu hệ thống' };
  if (NEWS.test(text)) return { intent: 'external', reason: 'tin tức có nguồn' };
  if (KNOWLEDGE.test(text)) return { intent: 'knowledge', reason: 'kiến thức hệ thống' };

  return { intent: 'clarify', reason: 'chưa đủ rõ để phân loại' };
}
