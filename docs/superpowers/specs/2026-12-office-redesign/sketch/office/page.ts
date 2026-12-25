import { createContext } from "react";

export interface Said {
  words: string;
  good: boolean;
  heard: boolean;
}

export interface Trouble {
  what: string;
  depth: number;
  shown: boolean;
  signedOut: boolean;
  again: () => Promise<unknown>;
}

export interface Page {
  depth: number;
  say: (said: Said | null) => void;
  report: (id: string, trouble: Trouble | null) => void;
}

export const PageContext = createContext<Page | null>(null);
