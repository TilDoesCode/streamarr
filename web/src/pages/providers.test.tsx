import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/test/render";
import { setSession } from "@/api/token";
import { ProvidersPage } from "./providers";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));

const providers = [
  {
    id: "provider-1",
    name: "Primary",
    host: "news.primary.test",
    port: 563,
    useSsl: true,
    username: "streamarr",
    hasPassword: true,
    maxConnections: 12,
    retentionDays: 1800,
    priority: 0,
    enabled: true,
    isBackupOnly: false,
  },
  {
    id: "provider-2",
    name: "Block account",
    host: "news.block.test",
    port: 563,
    useSsl: true,
    username: "streamarr",
    hasPassword: true,
    maxConnections: 4,
    priority: 1,
    enabled: true,
    isBackupOnly: true,
  },
];

let providerBodies: Array<Record<string, unknown>> = [];
let orderBodies: Array<Record<string, unknown>> = [];
let speedBodies: Array<Record<string, unknown>> = [];
let speedExtra: Record<string, unknown> = {};

function installFetch() {
  orderBodies = [];
  providerBodies = [];
  speedBodies = [];
  speedExtra = {};
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.endsWith("/config/providers") && method === "GET") {
        return jsonResponse(200, providers);
      }
      if (url.endsWith("/config/providers/provider-1") && method === "PUT") {
        const body = JSON.parse(init?.body as string);
        providerBodies.push(body);
        return jsonResponse(200, { ...providers[0], ...body });
      }
      if (url.endsWith("/config/providers/order") && method === "PUT") {
        orderBodies.push(init?.body ? JSON.parse(init.body as string) : {});
        return jsonResponse(204, {});
      }
      if (url.endsWith("/config/providers/provider-1/speedtest") && method === "POST") {
        speedBodies.push(init?.body ? JSON.parse(init.body as string) : {});
        return jsonResponse(200, {
          success: true,
          megabitsPerSecond: 420.5,
          megabytesPerSecond: 52.56,
          bytesDownloaded: 440_926_208,
          durationMilliseconds: 8_000,
          setupMilliseconds: 640,
          firstByteMilliseconds: 42,
          connectionsUsed: 12,
          requestedConnections: 12,
          connectionsGranted: 12,
          connectionsInUse: 0,
          activeStreams: 0,
          ...speedExtra,
          recommendedVideoBitrateMbps: 294.35,
          estimated4KStreams: 5,
          estimated1080pStreams: 19,
          streamingTier: "4k",
          articleSource: "automatic",
        });
      }
      return jsonResponse(404, { error: { code: "not_found", message: "no" } });
    }),
  );
}

function jsonResponse(status: number, body: unknown): Promise<Response> {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    statusText: "",
    headers: new Headers({ "content-type": "application/json" }),
    text: () => Promise.resolve(JSON.stringify(body)),
    clone: () => ({ json: () => Promise.resolve(body) }),
  } as unknown as Response);
}

describe("ProvidersPage", () => {
  beforeEach(() => {
    setSession({
      username: "admin",
      role: "admin",
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    installFetch();
  });

  afterEach(() => vi.restoreAllMocks());

  it("shows advertised retention and sends null when the operator clears it", async () => {
    const user = userEvent.setup();
    renderWithProviders(<ProvidersPage />);
    expect(await screen.findByText("1,800 days retention")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Edit Primary" }));
    const field = screen.getByRole("spinbutton", { name: "Advertised retention (days)" });
    expect(field).toHaveValue(1800);
    await user.clear(field);
    await user.type(field, "20001");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Enter a whole number from 1 to 20000.")).toBeInTheDocument();
    expect(providerBodies).toHaveLength(0);

    await user.clear(field);
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(providerBodies).toEqual([expect.objectContaining({ retentionDays: null })]));
  });

  it("reorders providers with one atomic order request", async () => {
    const user = userEvent.setup();
    renderWithProviders(<ProvidersPage />);
    await screen.findByText("Primary");

    await user.click(screen.getByRole("button", { name: /move primary down/i }));

    await waitFor(() =>
      expect(orderBodies).toEqual([{ ids: ["provider-2", "provider-1"] }]),
    );
  });

  it("says why fewer connections were used next to active streams", async () => {
    const user = userEvent.setup();
    renderWithProviders(<ProvidersPage />);
    await screen.findByText("Primary");
    speedExtra = {
      connectionsUsed: 2,
      connectionsGranted: 2,
      connectionsInUse: 3,
      activeStreams: 2,
      notice: "Measured with 2 of 12 connections (3 in use, 2 active streams); the rest stays free for playback, so the result reads low.",
    };

    await user.click(screen.getByRole("button", { name: "Speed test Primary" }));
    await user.click(screen.getByRole("button", { name: "Run 8-second test" }));

    expect(await screen.findByText(/Measured with 2 of 12 connections/)).toBeInTheDocument();
    expect(screen.getByText("2/12")).toBeInTheDocument();
  });

  it("runs a real-throughput speed test and presents streaming headroom", async () => {
    const user = userEvent.setup();
    renderWithProviders(<ProvidersPage />);
    await screen.findByText("Primary");

    await user.click(screen.getByRole("button", { name: "Speed test Primary" }));
    expect(screen.getByRole("dialog", { name: "Streaming speed test" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Run 8-second test" }));

    expect(await screen.findByText("420.5")).toBeInTheDocument();
    expect(screen.getByText("4K ready")).toBeInTheDocument();
    expect(screen.getByText(/5 4K or 19 1080p/)).toBeInTheDocument();
    expect(speedBodies).toEqual([{ durationSeconds: 8 }]);
  });
});
