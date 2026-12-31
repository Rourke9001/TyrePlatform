export function notShown(still: boolean, noSignal = false): string {
  if (noSignal) return "You have no signal, so this page could not be shown.";
  return still ? "This page still cannot be shown." : "This page could not be shown.";
}
