// A private session's way to the other devices, in a worker of its own: the
// guest of pkm-mesh-web and nothing that could keep anything. This file must
// never import a module that opens storage; a test reads its imports.

import init, { Guest } from "./generated/pkm_mesh_web.js";
import module from "./generated/pkm_mesh_web_bg.wasm?url";
import { hideRelayTokens } from "./mesh-socket.ts";
import type { GuestEvent, GuestRequest } from "./guest-types.ts";

const STATUS_EVERY_MS = 1000;

const tell = (event: GuestEvent, transfer: Transferable[] = []) => self.postMessage(event, { transfer });

hideRelayTokens(self);
let guest: Guest | null = null;

function report() {
  if (guest) tell({ status: JSON.parse(guest.status()) });
}

async function show(name: string, address?: string) {
  // With a query, the app's offline worker does not keep it: a browser that
  // had no use for it before must not have it afterwards.
  await init({ module_or_path: `${module}?private` });
  let due = false;
  const page = {
    files: (news: string) => tell({ news: JSON.parse(news) }),
    // Never from inside the call that says something changed.
    changed: () => { if (!due) { due = true; setTimeout(() => { due = false; report(); }, 0); } },
  };
  const mine = address === undefined ? Guest.show(page, name) : Guest.follow(page, name, address);
  guest = mine;
  const timer = setInterval(report, STATUS_EVERY_MS);
  void mine.run().finally(() => { clearInterval(timer); report(); });
  report();
}

async function answer(request: GuestRequest): Promise<unknown> {
  if (request[0] === "show" || request[0] === "follow") return show(request[1], request[2]);
  if (!guest) throw new Error("unreachable");
  switch (request[0]) {
    case "online": return guest.online();
    case "password": return guest.password(request[1]);
    case "read": {
      const file = await guest.read(request[1]) as [string, Uint8Array] | null;
      return file && { revision: file[0], bytes: file[1] };
    }
    case "load": {
      const [asked, ...rest] = await guest.load(request[1]) as [number, ...unknown[]];
      const files = [];
      for (let at = 0; at < rest.length; at += 3) files.push({ path: rest[at], revision: rest[at + 1], bytes: rest[at + 2] });
      return { asked, files };
    }
    case "change": return JSON.parse(await guest.change(request[1], request[2]));
    case "end": return guest.end();
  }
}

self.onmessage = async (event: MessageEvent<{ id: number; request: GuestRequest }>) => {
  const { id, request } = event.data;
  try {
    tell({ id, value: await answer(request) });
  } catch (error) {
    if (error instanceof WebAssembly.RuntimeError) tell({ crashed: true });
    tell({ id, error: error instanceof Error ? error.message : String(error) });
  }
};

const crashed = (event: Event) => {
  event.preventDefault();
  tell({ crashed: true });
};
self.addEventListener("error", crashed);
self.addEventListener("unhandledrejection", crashed);
