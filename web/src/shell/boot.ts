export interface BootSteps {
  loadConfig(): Promise<void>;
  completeRedirect(): Promise<unknown>;
  render(): void;
  renderFailure(retry: () => void, busy: boolean): void;
  onOnline(listener: () => void): () => void;
}

export function boot(steps: BootSteps): Promise<void> {
  return new Promise((resolve) => {
    let inFlight = false;
    let failed = false;
    let unsubscribe: (() => void) | null = null;
    const attempt = (): void => {
      if (inFlight) return;
      inFlight = true;
      if (failed) steps.renderFailure(attempt, true);
      steps.loadConfig().then(
        async () => {
          unsubscribe?.();
          unsubscribe = null;
          try {
            await steps.completeRedirect();
          } catch {
            console.error("sign-in callback failed");
          }
          steps.render();
          resolve();
        },
        () => {
          inFlight = false;
          failed = true;
          console.error("the app could not load config.json");
          steps.renderFailure(attempt, false);
          unsubscribe ??= steps.onOnline(attempt);
        },
      );
    };
    attempt();
  });
}
