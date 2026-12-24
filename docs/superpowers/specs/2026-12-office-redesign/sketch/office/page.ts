import { createContext } from "react";

// An answer whose button has gone, handed to the Load above it.
export interface Said {
  words: string;
  good: boolean;
  // Read out at the button already, so it is not read out twice.
  heard: boolean;
}

// A read that did not work and may work if it is asked again.
export interface Trouble {
  what: string;
  // How many Loads stand above it, so the notice names the outer one first.
  depth: number;
  // An older answer is still on screen.
  shown: boolean;
  signedOut: boolean;
  again: () => Promise<unknown>;
}

// What a Load gives to the Loads and Saves inside it. Apart from Load.tsx
// because fast refresh wants a component file to export components only.
export interface Page {
  depth: number;
  // Null takes the last words away.
  say: (said: Said | null) => void;
  report: (id: string, trouble: Trouble | null) => void;
}

export const PageContext = createContext<Page | null>(null);
