import { useSyncExternalStore } from "react";
import { onlineManager } from "@tanstack/react-query";

const watch = (changed: () => void) => onlineManager.subscribe(changed);
const read = () => onlineManager.isOnline();

export const useSignal = (): boolean => useSyncExternalStore(watch, read);
