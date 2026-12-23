import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { AppRoutes } from "../App";
import { ToastProvider } from "../components/ui/Toast";
import { createQueryClient } from "../lib/query-client";

function Location() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname + location.search}</output>;
}

/** `realRetries` keeps the app's own retry policy (only the delay between attempts is removed). */
export function renderApp(entry: string | { pathname: string; state?: unknown }, options: { realRetries?: boolean } = {}) {
  const client = createQueryClient();
  const queries = client.getDefaultOptions().queries;
  client.setDefaultOptions({ queries: options.realRetries ? { ...queries, retryDelay: 0, staleTime: 0 } : { ...queries, retry: false, staleTime: 0 } });
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter initialEntries={[entry]}>
          <AppRoutes />
          <Location />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { client, user };
}

export const currentUrl = () => document.querySelector("[data-testid=location]")?.textContent ?? "";

/** Opens a section of the messwala sidebar (no-op if it is already open), as a user would before using its links. */
/**
 * The sidebar used to fold its links into sections that had to be opened first. It now lists every group at once
 * (pages of a group are tabs above the page), so this only waits for the sidebar. Kept so older tests read the same.
 */
export async function openSection(_user: ReturnType<typeof userEvent.setup>, _name: string) {
  await screen.findByRole("navigation", { name: "Main" });
}
