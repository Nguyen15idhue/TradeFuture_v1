export type NavTarget = {
  symbol?: string;
  horizon?: number;
  side?: 1 | -1;
  plan?: unknown;
  refId?: string;
};

export type Navigate = (page: string, target?: NavTarget) => void;
