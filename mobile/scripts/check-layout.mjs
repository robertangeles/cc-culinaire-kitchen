// Layout check for the stock lookup: the real screen and stock store in Chromium through react-native-web, with a
// fake server. Browser coverage only: native text scaling is not tested. Build packages/shared first.
/* global window, document, getComputedStyle, console, process, URL */
import { build } from "esbuild";
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";

const entry = `
import { createRoot } from "react-dom/client";
import Items from "./app/(app)/(stock)/items";
import { createStockStore } from "./src/stock/stockStore";
import { createStockApi } from "./src/stock/stockApi";
import { createApiClient } from "./src/api/client";
import { createCatalogue } from "./src/ingredients/catalogue";
import { createOutbox } from "./src/outbox/outbox";
const kv = { get: async (k) => localStorage.getItem(k), set: async (k, v) => localStorage.setItem(k, v), delete: async (k) => localStorage.removeItem(k) };
window.start = async () => {
  const client = createApiClient({ baseUrl: location.origin, appVersion: "layout", tokenStore: { load: async () => ({ accessToken: "fake", refreshToken: "fake" }) } });
  const outbox = createOutbox({ store: { list: async () => [], put: async () => {}, remove: async () => {} }, send: async () => {}, handlers: [], now: Date.now, newId: () => "id", getUserId: () => 1 });
  window.store?.dispose();
  window.store = createStockStore({ api: createStockApi(client), kv, userId: 1, locationId: "k", canSeeQty: false, outbox, catalogue: createCatalogue({ client, kv, key: "catalogue", path: "/api/inventory/ingredients" }), kick: () => {}, now: Date.now, newId: () => "id" });
  await window.store.refresh();
  createRoot(document.body.appendChild(Object.assign(document.createElement("div"), { id: "app" }))).render(<Items />);
  return window.store.getSnapshot().offline;
};`;
const fakes = {
  "expo-router": `export const useRouter = () => ({ push() {}, back() {} });`,
  "react-native-safe-area-context": `export { View as SafeAreaView } from "react-native-web";`,
  StockProvider: `import { useSyncExternalStore } from "react"; export const useStock = () => ({ snap: useSyncExternalStore(window.store.subscribe, window.store.getSnapshot) });`,
};
const cwd = new URL("..", import.meta.url).pathname;
const bundle = (await build({
  absWorkingDir: cwd, stdin: { contents: entry, resolveDir: cwd, loader: "tsx" }, bundle: true, write: false, jsx: "automatic",
  alias: { "react-native": "react-native-web" }, define: { "process.env.NODE_ENV": '"production"', __DEV__: "false" },
  plugins: [{ name: "fakes", setup(b) {
    b.onResolve({ filter: /^(expo-router|react-native-safe-area-context)$|\/StockProvider$/ }, (a) => ({ path: a.path.split("/").pop(), namespace: "fake" }));
    b.onLoad({ filter: /.*/, namespace: "fake" }, (a) => ({ contents: fakes[a.path], resolveDir: cwd }));
  } }],
})).outputFiles[0].text;

const require = createRequire(import.meta.url);
const fonts = ["fraunces/600SemiBold/Fraunces_600SemiBold", "fraunces/400Regular/Fraunces_400Regular", "inter/400Regular/Inter_400Regular", "inter/600SemiBold/Inter_600SemiBold"]
  .map((f) => ({ name: f.split("/")[2], file: require.resolve(`@expo-google-fonts/${f}.ttf`) }));
const html = (scale) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>${fonts.map((f) => `@font-face{font-family:${f.name};src:url(/font/${f.name})}`).join("")}html,body,#app{height:100%;margin:0}#app{display:flex;flex-direction:column}</style><body><script>
const sized = new WeakSet();
new MutationObserver(() => { for (const e of document.querySelectorAll("body [dir], body input")) { if (sized.has(e)) continue; sized.add(e); e.style.fontSize = parseFloat(getComputedStyle(e).fontSize) * ${scale} + "px"; } }).observe(document.body, { subtree: true, childList: true });
</script><script src="/app.js"></script>`;

const item = (ingredientId, ingredientName, ingredientCategory = "dry_goods") => ({ ingredientId, ingredientName, ingredientCategory, itemType: "KITCHEN_INGREDIENT", baseUnit: "kg", activeInd: true });
const items = [item("powder", "Lime powder"), item("zest", "Lime zest"), item("soda", "Soda water", "beverages")];
const here = "/api/inventory/locations/k";
const api = {
  "/api/inventory/ingredients": items,
  [`${here}/ingredients`]: items,
  [`${here}/dashboard`]: { stockLevels: [], stockSummary: {}, activeSession: null, lastCompletedSession: null },
  [`${here}/storage-areas`]: [{ storageAreaId: "z", areaName: "Z Prep Shelf" }, { storageAreaId: "a", areaName: "A Cold Room" }],
  [`${here}/storage-areas/assignments`]: { powder: ["a", "z"] },
};
const server = createServer((req, res) => {
  const { pathname, searchParams } = new URL(req.url, "http://localhost");
  const send = (type, body) => res.writeHead(body === undefined ? 404 : 200, { "content-type": type }).end(body);
  const font = fonts.find((f) => pathname === `/font/${f.name}`);
  if (pathname === "/") send("text/html", html(Number(searchParams.get("scale"))));
  else if (pathname === "/app.js") send("application/javascript", bundle);
  else if (font) send("font/ttf", readFileSync(font.file));
  else send("application/json", pathname.endsWith("/mine") ? '{"data":[],"total":0}' : JSON.stringify(api[pathname]));
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const browser = await chromium.launch();

async function check(width, height, scale, offline) {
  const context = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/?scale=${scale}`);
  await page.evaluate((names) => Promise.all(names.map(async (n) => { if (!(await document.fonts.load(`32px ${n}`)).length) throw new Error(`font ${n}`); })), fonts.map((f) => f.name));
  await page.evaluate(() => window.start());
  if (offline) {
    await context.setOffline(true);
    await page.evaluate(() => { document.getElementById("app").remove(); return window.start(); });
    await page.getByText(/You're offline/).waitFor();
  }
  const search = page.getByRole("textbox", { name: "Search the catalogue" });
  let smallest = Infinity;
  const measureControls = async () => {
    for (const box of await page.locator("[role=button], [role=tab], input").evaluateAll((all) => all.map((e) => e.getBoundingClientRect().toJSON()))) {
      if (box.width && box.height) smallest = Math.min(smallest, box.width, box.height);
    }
  };
  // Where the filter button and first result sit with the screen scrolled to the top, and the scroll the result needs.
  const settle = async (count) => {
    await page.waitForFunction((n) => document.querySelectorAll('[role=button][aria-label*="on hand"]').length === n, count);
    await measureControls();
    return page.evaluate(() => {
      let view = document.querySelector("input");
      while (!["auto", "scroll"].includes(getComputedStyle(view).overflowY)) view = view.parentElement;
      view.scrollTop = 0;
      const row = document.querySelector('[role=button][aria-label*="on hand"]')?.getBoundingClientRect();
      const filters = [...document.querySelectorAll("[role=button]")].find((e) => e.textContent.startsWith("Filters")).getBoundingClientRect();
      return { at: `${filters.top},${row?.top},${row?.height}`, need: row ? Math.max(0, Math.ceil(row.bottom - view.getBoundingClientRect().bottom)) : 0 };
    });
  };
  await search.fill("powder");
  const first = await settle(1);
  const moved = [];
  const compare = async (step) => {
    const now = await settle(1);
    await page.waitForTimeout(500);
    if (now.at !== first.at || (await settle(1)).at !== first.at) moved.push(step);
  };
  await search.fill("lime p");
  await compare("new query");
  for (const [label, reset, count] of [["Beverages", "All categories", 0], ["Used here", "Default", 1]]) {
    for (const [tab, expected] of [[label, count], [reset, 1]]) {
      await page.getByRole("button", { name: /^Filters/ }).click();
      await page.getByRole("tab", { name: tab, exact: true }).click();
      await measureControls();
      await page.getByRole("button", { name: "Done", exact: true }).click();
      await page.getByRole("button", { name: "Done", exact: true }).waitFor({ state: "hidden" });
      await settle(expected);
    }
    await compare(`${label} then ${reset}`);
  }
  await context.close();
  const faults = [
    first.need > 80 && "first result needs more than 80 px of scroll",
    smallest < 44 && "a control is under 44 px",
    moved.length && `results jumped after: ${moved.join(", ")}`,
    errors.length && `page errors: ${errors.join("; ")}`,
  ].filter(Boolean);
  console.log(`${faults.length ? "FAIL" : "PASS"} ${width}x${height} text ${scale * 100}% ${offline ? "offline" : "online"}: first result needs ${first.need} px (limit 80), smallest control ${Math.floor(smallest)} px${faults.length ? `. ${faults.join(". ")}` : ""}`);
  if (faults.length) process.exitCode = 1;
}

try {
  for (const [width, height, scale] of [[320, 700, 2], [390, 844, 1]]) {
    for (const offline of [false, true]) await check(width, height, scale, offline);
  }
} finally {
  await browser.close();
  server.close();
}
