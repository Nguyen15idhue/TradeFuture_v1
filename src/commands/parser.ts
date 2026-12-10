export type CommandName =
  | 'allsymbol'
  | 'onesymbol'
  | 'plan'
  | 'enter'
  | 'ask'
  | 'status'
  | 'close'
  | 'risk'
  | 'scout'
  | 'help';

export type ParsedCommand =
  | { kind: 'command'; name: CommandName; args: string[]; raw: string }
  | { kind: 'free_text'; text: string }
  | { kind: 'invalid'; reason: string };

interface Spec {
  min: number;
  max: number;
}

const SPEC: Record<CommandName, Spec> = {
  allsymbol: { min: 0, max: 4 },
  onesymbol: { min: 1, max: 2 },
  plan: { min: 2, max: 3 },
  enter: { min: 1, max: 1 },
  ask: { min: 1, max: 99 },
  status: { min: 0, max: 0 },
  close: { min: 1, max: 1 },
  risk: { min: 0, max: 0 },
  scout: { min: 0, max: 4 },
  help: { min: 0, max: 0 }
};

export function isCommandName(value: string): value is CommandName {
  return Object.prototype.hasOwnProperty.call(SPEC, value);
}

/** Free text is intentionally not a command: it must never place an order. */
export function parseCommand(input: string): ParsedCommand {
  const raw = input.trim();
  if (!raw) return { kind: 'invalid', reason: 'tin nhắn rỗng' };
  if (!raw.startsWith('/')) return { kind: 'free_text', text: raw };

  const parts = raw.slice(1).trim().split(/\s+/);
  const name = (parts[0] ?? '').toLowerCase();
  if (!isCommandName(name)) return { kind: 'invalid', reason: `không hỗ trợ /${name || '?'}` };

  const args = parts.slice(1);
  const spec = SPEC[name];
  if (args.length < spec.min || args.length > spec.max) {
    return { kind: 'invalid', reason: `/${name} cần ${spec.min}-${spec.max} tham số` };
  }
  return { kind: 'command', name, args, raw };
}
