import { onlineManager } from "@tanstack/react-query";

export async function withoutSignal(act: () => Promise<void>): Promise<void> {
  onlineManager.setOnline(false);
  try {
    await act();
  } finally {
    onlineManager.setOnline(true);
  }
}
