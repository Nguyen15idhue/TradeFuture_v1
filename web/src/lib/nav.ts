export type NavTarget = {
  symbol?: string;
  horizon?: number;
  side?: 1 | -1;
  plan?: unknown;
};

export type Navigate = (page: string, target?: NavTarget) => void;
