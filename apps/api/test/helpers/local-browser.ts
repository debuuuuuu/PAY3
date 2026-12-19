import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

export async function checkRecoveryBrowser(origin: string, cookies: string[], purchaseId: string) {
  const profile = await mkdtemp(join(tmpdir(), "pay3-chrome-test-"));
  const chrome = spawn(process.env.PAY3_CHROME_BIN ?? "/usr/bin/google-chrome", [
    "--headless", "--no-sandbox", "--disable-gpu", "--no-first-run", "--window-size=1440,900",
    "--disable-background-networking", "--disable-component-update", "--disable-sync",
    "--no-default-browser-check", "--no-proxy-server",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0",
    "--user-data-dir=" + profile, "about:blank",
  ], { stdio: "ignore" });
  let chromeError: Error | undefined;
  chrome.on("error", error => { chromeError = error; });
  let socket: WebSocket | undefined;
  try {
    let port = "";
    for (let i = 0; i < 100; i++) {
      if (chromeError) throw chromeError;
      if (chrome.exitCode !== null) throw new Error("Chrome exited before startup");
      try { port = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]; break; }
      catch { await new Promise(resolve => setTimeout(resolve, 100)); }
    }
    assert.ok(port, "Chrome debugging port unavailable");
    const pages = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json() as Array<{ type: string; webSocketDebuggerUrl: string }>;
    const page = pages.find(p => p.type === "page");
    assert.ok(page);
    socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => {
      socket!.addEventListener("open", () => resolve(), { once: true });
      socket!.addEventListener("error", () => reject(new Error("Chrome connection failed")), { once: true });
    });
    let nextId = 0;
    const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
    socket.addEventListener("message", event => {
      const message = JSON.parse(String(event.data));
      const item = pending.get(message.id);
      if (!item) return;
      pending.delete(message.id);
      if (message.error) item.reject(new Error(message.error.message));
      else item.resolve(message.result);
    });
    function send(method: string, params: Record<string, unknown> = {}) {
      const id = ++nextId;
      return new Promise<any>((resolve, reject) => {
        const timeout = setTimeout(() => { pending.delete(id); reject(new Error("Chrome command timed out")); }, 20000);
        pending.set(id, {
          resolve: value => { clearTimeout(timeout); resolve(value); },
          reject: error => { clearTimeout(timeout); reject(error); },
        });
        socket!.send(JSON.stringify({ id, method, params }));
      });
    }
    await send("Network.enable");
    for (const cookie of cookies) {
      const pair = cookie.split(";")[0];
      const index = pair.indexOf("=");
      if (index < 1) continue;
      const result = await send("Network.setCookie", {
        url: origin, name: pair.slice(0, index), value: pair.slice(index + 1),
        httpOnly: true, sameSite: "Lax", secure: false,
      });
      assert.ok(result.success);
    }
    await send("Page.enable");
    await send("Page.navigate", { url: origin + "/dashboard/recovery" });
    const expression = 'document.body && document.body.innerText.includes("Payment recovery") && document.body.innerText.includes(' +
      JSON.stringify(purchaseId) + ') && document.body.innerText.includes("COMPLETE")';
    let rendered = false;
    for (let i = 0; i < 150; i++) {
      const result = await send("Runtime.evaluate", { expression, returnByValue: true });
      if (result.result?.value === true) { rendered = true; break; }
      await new Promise(resolve => setTimeout(resolve, 300));
    }
    assert.ok(rendered, "Authenticated recovery dashboard did not render the completed purchase");
    const refresh = await send("Runtime.evaluate", {
      expression: '(() => { const b = Array.from(document.querySelectorAll("button")).find(b => b.textContent?.trim() === "Refresh"); if (!b) return false; b.click(); return true; })()',
      returnByValue: true,
    });
    assert.equal(refresh.result?.value, true);
    await new Promise(resolve => setTimeout(resolve, 750));
    const after = await send("Runtime.evaluate", { expression, returnByValue: true });
    assert.equal(after.result?.value, true);
    if (process.env.PAY3_TEST_SCREENSHOT) {
      await send("Runtime.evaluate", { expression: 'Array.from(document.querySelectorAll("li")).find(li => li.innerText.includes(' + JSON.stringify(purchaseId) + '))?.scrollIntoView({block:"center"})' });
      await new Promise(resolve => setTimeout(resolve, 300));
      const image = await send("Page.captureScreenshot", { format: "png" });
      await writeFile(process.env.PAY3_TEST_SCREENSHOT, Buffer.from(image.data, "base64"));
    }
  } finally {
    socket?.close();
    if (chrome.pid && chrome.exitCode === null) {
      const exited = once(chrome, "exit");
      chrome.kill("SIGTERM");
      await exited;
    }
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
