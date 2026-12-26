import type { TreadGranularityMm } from "./captureContext";

export const TREAD_CEILING_MM = 35;
export const PRESSURE_CEILING_KPA = 1200;

export interface EntryOptions {
  treadReadingCount: number;
  granularityMm: TreadGranularityMm;
}

export interface EntryState {
  treads: (number | null)[];
  pressureKpa: number | null;
  field: number;
  buffer: string;
  advancedFrom: number | null;
  touched: boolean;
}

export type EntryKey =
  | { type: "digit"; digit: string }
  | { type: "half" }
  | { type: "delete" }
  | { type: "next" }
  | { type: "focus"; field: number };

export interface EntryResult {
  state: EntryState;
  settled: boolean;
  stayed?: boolean;
}

export function newEntryState(treadReadingCount: number): EntryState {
  return {
    treads: Array<number | null>(treadReadingCount).fill(null),
    pressureKpa: null,
    field: 0,
    buffer: "",
    advancedFrom: null,
    touched: false,
  };
}

const isPressure = (state: EntryState, opts: EntryOptions) => state.field >= opts.treadReadingCount;

function valueOf(buffer: string, state: EntryState, opts: EntryOptions): number {
  const n = parseInt(buffer, 10);
  if (isPressure(state, opts)) return n;
  switch (opts.granularityMm) {
    case 0.1:
      return n / 10;
    case 0.5:
    case 1:
      return n;
  }
}

const ceilingFor = (state: EntryState, opts: EntryOptions) =>
  isPressure(state, opts) ? PRESSURE_CEILING_KPA : TREAD_CEILING_MM;

function write(state: EntryState, buffer: string, opts: EntryOptions): EntryState {
  const value = buffer === "" ? null : valueOf(buffer, state, opts);
  const touched = buffer !== "";
  if (isPressure(state, opts)) {
    return { ...state, buffer, pressureKpa: value, advancedFrom: null, touched };
  }
  const treads = [...state.treads];
  treads[state.field] = value;
  return { ...state, buffer, treads, advancedFrom: null, touched };
}

const halfPassesCeiling = (mm: number) => Math.floor(mm) + 0.5 > TREAD_CEILING_MM;

export function applyKey(state: EntryState, key: EntryKey, opts: EntryOptions): EntryResult {
  switch (key.type) {
    case "focus":
      return {
        state: { ...state, field: key.field, buffer: "", advancedFrom: null, touched: false },
        settled: false,
      };

    case "next": {
      const empty = state.treads.findIndex((t) => t === null);
      const here = isPressure(state, opts) ? state.pressureKpa : state.treads[state.field];
      if (here === null && (!isPressure(state, opts) || empty < 0)) {
        return { state, settled: false, stayed: true };
      }
      const field = isPressure(state, opts) ? (empty < 0 ? state.field : empty) : state.field + 1;
      if (field === state.field) return { state, settled: false };
      return {
        state: {
          ...state,
          field,
          buffer: "",
          advancedFrom: state.touched && !isPressure(state, opts) ? state.field : null,
          touched: false,
        },
        settled: false,
      };
    }

    case "delete":
      return { state: write(state, "", opts), settled: false };

    case "half": {
      if (opts.granularityMm !== 0.5) return { state, settled: false };
      const from = state.advancedFrom;
      if (from !== null) {
        const left = state.treads[from];
        if (left === null || !Number.isInteger(left) || halfPassesCeiling(left)) {
          return { state, settled: false };
        }
        const treads = [...state.treads];
        treads[from] = left + 0.5;
        return { state: { ...state, treads }, settled: false };
      }
      if (isPressure(state, opts)) return { state, settled: false };
      const current = state.treads[state.field];
      if (current === null || halfPassesCeiling(current)) return { state, settled: false };
      const treads = [...state.treads];
      treads[state.field] = Math.floor(current) + 0.5;
      return { state: { ...state, treads, buffer: "", touched: true }, settled: true };
    }

    case "digit": {
      const ceiling = ceilingFor(state, opts);
      const grown = state.buffer + key.digit;
      const buffer = valueOf(grown, state, opts) > ceiling ? key.digit : grown;
      const next = write(state, buffer, opts);
      const settled = valueOf(buffer + "0", state, opts) > ceiling;
      return { state: next, settled };
    }
  }
}
