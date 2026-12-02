import "katex/dist/katex.min.css";
import "./styles/tokens.css";
import "./styles/app.css";
import "./styles/editor.css";
import "./styles/reading.css";
import { api } from "./api.ts";
import { StarbloomAppImpl } from "./app.ts";

const root = document.getElementById("app")!;

async function boot() {
  root.textContent = "";
  root.classList.add("booting");
  try {
    const snap = await api.vault();
    root.classList.remove("booting");
    const app = new StarbloomAppImpl(snap, root);
    (window as unknown as { starbloom: StarbloomAppImpl }).starbloom = app;
    await app.start();
  } catch (e) {
    root.classList.remove("booting");
    root.innerHTML = "";
    const box = document.createElement("div");
    box.className = "boot-error";
    const h1 = document.createElement("div");
    h1.className = "label";
    h1.textContent = "Starbloom could not load the vault";
    const p = document.createElement("p");
    p.textContent = e instanceof Error ? e.message : String(e);
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = "Is the server running? Try: node server/cli.ts <vault-folder>";
    const btn = document.createElement("button");
    btn.className = "btn btn-primary";
    btn.textContent = "Retry";
    btn.onclick = () => void boot();
    box.append(h1, p, hint, btn);
    root.append(box);
    console.error(e);
  }
}
void boot();
