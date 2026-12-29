// Bundled CSS follows import order, so base.css is imported first.
import "./ui/base.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter } from "react-router";
import { officeQueryClient } from "./api/queryClient";
import { loadRuntimeConfig } from "./api/runtimeConfig";
import { completeRedirect } from "./auth/callback";
import { ActorProvider } from "./auth/ActorProvider";
import { ThemeProvider } from "./theme/ThemeProvider";
import { appStyles } from "./shell/appStyles";
import { boot } from "./shell/boot";
import { ConfigFailure } from "./shell/ConfigFailure";
import { installThemeStyle } from "./theme/themeStyle";
import { startAppearance } from "./theme/appearance";
import { startInstallOffer } from "./driver/installOffer";
import { App } from "./App.tsx";

startInstallOffer();

const queryClient = officeQueryClient();

const root = createRoot(document.getElementById("root")!);

function start(): void {
  document.getElementById("slow")?.remove();
  installThemeStyle();
  startAppearance();
  void boot({
    loadConfig: loadRuntimeConfig,
    completeRedirect,
    render: () => {
      root.render(
        <StrictMode>
          <QueryClientProvider client={queryClient}>
            <BrowserRouter>
              <ActorProvider>
                <ThemeProvider>
                  <App />
                </ThemeProvider>
              </ActorProvider>
            </BrowserRouter>
          </QueryClientProvider>
        </StrictMode>,
      );
    },
    renderFailure: (retry, busy) => {
      root.render(
        <StrictMode>
          <ConfigFailure onRetry={retry} busy={busy} />
        </StrictMode>,
      );
    },
    onOnline: (listener) => {
      window.addEventListener("online", listener);
      return () => {
        window.removeEventListener("online", listener);
      };
    },
  });
}

void appStyles().then(start);
