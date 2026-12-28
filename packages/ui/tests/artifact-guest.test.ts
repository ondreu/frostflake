import assert from "node:assert/strict";
import { test } from "node:test";
import { el, runGuest } from "./fixtures/artifact-guest.ts";
import { loadArtifactProfile } from "../src/artifact-profile.ts";

const tags = (node: any): string => node.tag === "#text" ? node.text : `<${node.tag}>${node.children.map(tags).join("")}</${node.tag}>`;

test("innerHTML makes elements, not their source as text", async () => {
  const guest = await runGuest(`document.getElementById("app").innerHTML = '<ul><li class="a">One &amp; two<li data-x="1">Three</ul><br><input id="f" value="v">';`);
  assert.equal(guest.error, null);
  assert.equal(tags(guest.byId("app")), "<main><ul><li>One & two</li><li>Three</li></ul><br></br><input></input></main>");
  assert.equal(guest.byId("f").attrs.value, "v");
});

test("console, timers, animation frames and load handlers work", async () => {
  const guest = await runGuest(`
    console.log("hello", { a: 1 }); console.error("bad");
    const app = document.getElementById("app"); let n = 0;
    window.addEventListener("load", () => { app.dataset.loaded = "yes"; });
    const id = setInterval(() => { app.textContent = String(++n); if (n === 3) clearInterval(id); }, 1);
    requestAnimationFrame(() => { app.setAttribute("title", "frame"); });
    setTimeout((word) => console.log(word), 1, "later");`);
  assert.equal(guest.error, null);
  await guest.wait(400);
  assert.equal(guest.text(), "3", "the interval ran three times and stopped");
  assert.equal(guest.byId("app").attrs.title, "frame");
  assert.equal(guest.byId("app").attrs["data-loaded"], "yes");
  assert.deepEqual(guest.logs, ['log: hello {"a":1}', "error: bad", "log: later"]);
  const before = guest.snapshots;
  await guest.wait(150);
  assert.equal(guest.snapshots, before, "nothing is sent when nothing changed");
});

test("the usual ways to build and find elements work", async () => {
  const guest = await runGuest(`
    const app = document.querySelector("main#app");
    const list = document.createElement("div");
    list.append("a", document.createElement("b"), "c");
    list.prepend(document.createElement("i"));
    app.replaceChildren(list);
    list.insertAdjacentHTML("afterend", '<section class="box wide" data-kind="x"><p>in</p></section>');
    const box = app.querySelector("main > .box.wide[data-kind='x']:not(.none)");
    box.querySelector("p").closest(".box").classList.replace("wide", "small");
    const copy = box.cloneNode(true); copy.id = "copy"; app.append(copy);
    list.lastChild.remove();
    console.log(app.children.length, app.firstElementChild === list, document.querySelectorAll("section p, b").length, box.matches("section"), app.contains(copy), box.nextElementSibling === copy);
    list.style.cssText = "color: red; margin-top: 4px"; list.style.backgroundColor = "blue"; list.style.color = "";
    list.hidden = true;`);
  assert.equal(guest.error, null);
  assert.deepEqual(guest.logs, ["log: 3 true 3 true true true"]);
  const [list, box] = guest.byId("app").children;
  assert.equal(tags(list), "<div><i></i>a<b></b></div>");
  assert.equal(list.attrs.style, "margin-top:4px;background-color:blue");
  assert.equal(list.attrs.hidden, "");
  assert.equal(box.attrs.class, "box small");
});

test("handlers in the markup, forms, ticks and choices behave like in a browser", async () => {
  const guest = await runGuest(`
    let n = 0; function add() { document.getElementById("out").textContent = String(++n); }
    const form = document.getElementById("form");
    form.addEventListener("submit", (event) => { event.preventDefault(); const data = new FormData(event.target); console.log("sent", data.get("name"), data.get("size"), document.getElementById("tick").checked, form.querySelector("select").value); });
    document.getElementById("name").addEventListener("keydown", (event) => console.log("key", event.key));`, [
    el("button", { id: "plus", onclick: "add()" }, "+"), el("output", { id: "out" }, "0"),
    el("form", { id: "form" }, el("input", { id: "name", name: "name" }), el("input", { id: "tick", type: "checkbox" }),
      el("input", { id: "s", type: "radio", name: "size", value: "s", checked: "" }), el("input", { id: "l", type: "radio", name: "size", value: "l" }),
      el("select", {}, el("option", { value: "a" }, "A"), el("option", { value: "b", selected: "" }, "B")), el("button", { id: "go" }, "Go"))]);
  await guest.send("plus", "click"); await guest.send("plus", "click");
  assert.equal(guest.byId("out").children[0].text, "2");
  assert.equal(guest.byId("plus").attrs.onclick, undefined, "the host never sees the code");
  await guest.send("name", "input", { value: "Ada" });
  await guest.send("tick", "change", { checked: true });
  await guest.send("l", "change", { checked: true });
  await guest.send("go", "click");
  await guest.send("name", "submit");
  assert.deepEqual(guest.logs, ["log: sent Ada l true b", "log: key Enter", "log: sent Ada l true b"]);
  assert.equal(guest.byId("s").attrs.checked, "false");
});

test("an error names itself and its line; one in a handler does not stop the rest", async () => {
  const broken = await runGuest("const a = 1;\nnothing.here();");
  assert.match(broken.error ?? "", /ReferenceError: .*nothing.*\(line 2 of the script\)/);
  const guest = await runGuest(`
    async function load() { await null; undefined.x; }
    document.getElementById("app").addEventListener("click", () => { null.y; });
    document.addEventListener("click", () => console.log("still here"));
    load();`);
  assert.equal(guest.error, null);
  assert.match(guest.logs[0] ?? "", /^error: Not caught: TypeError: .*\(line 2 of the script\)/);
  await guest.send("app", "click");
  assert.match(guest.logs[1] ?? "", /^error: TypeError: .*\(line 3 of the script\)/);
  assert.equal(guest.logs[2], "log: still here");
});

test("what a page has and an artifact does not is said in words", async () => {
  for (const [code, words] of [["localStorage.setItem('a', 1)", /frostflake\.state/], ["fetch('/x')", /frostflake\.network/], ["alert('x')", /in the artifact/],
    ["document.createElement('canvas').getContext('2d')", /inline SVG/]] as const) assert.match((await runGuest(code)).error ?? "", words, code);
});

test("a timer never counts as the user's own action, and a request keeps its press", async () => {
  const guest = await runGuest(`
    document.getElementById("app").addEventListener("click", () => { frostflake.action.openTasks(); });
    setTimeout(() => { frostflake.action.openTasks(); }, 1);`);
  await guest.wait(90);
  assert.equal(guest.requests[0].gesture, false);
  await guest.send("app", "click");
  assert.equal(guest.requests[1].gesture, true);
});

test("code that never ends is still stopped, and timers are limited", async () => {
  const many = await runGuest("for (let i = 0; i < 60; i++) setTimeout(() => {}, 1000);");
  assert.match(many.error ?? "", /50 timers/);
});

test("Preact with htm draws and updates", async () => {
  const guest = await runGuest(`
    const { render } = preact, { useState, useEffect } = preactHooks;
    function App() { const [n, set] = useState(0); const [ready, on] = useState(false); useEffect(() => on(true), []);
      return html\`<div id="box" hidden=\${n > 1} style=\${{ paddingTop: 4 }}><button id="b" onClick=\${() => set(n + 1)}>\${n}</button><i>\${ready ? "ready" : "no"}</i></div>\`; }
    render(html\`<\${App} />\`, document.getElementById("app"));`, undefined, await loadArtifactProfile("preact-htm"));
  assert.equal(guest.error, null, guest.logs.join());
  await guest.send("b", "click"); await guest.wait(150);
  assert.equal(guest.byId("b").children[0].text, "1");
  assert.equal(guest.byId("box").attrs.hidden, undefined);
  assert.equal(guest.byId("box").attrs.style, "padding-top:4px");
  assert.match(guest.text(), /ready/);
  await guest.send("b", "click"); await guest.wait(150);
  assert.equal(guest.byId("box").attrs.hidden, "");
});

test("dragging carries its data from dragstart to drop, and marks what takes a drop", async () => {
  const guest = await runGuest(`const app = document.getElementById("app");
    app.innerHTML = '<svg><g id="moon" draggable="true"></g><g id="planet"><circle id="disc"></circle></g></svg>';
    const seen = [];
    document.getElementById("moon").addEventListener("dragstart", (event) => event.dataTransfer.setData("text/plain", "moon-1"));
    document.getElementById("planet").addEventListener("drop", (event) => { event.preventDefault(); seen.push("drop " + event.dataTransfer.getData("text") + " " + event.clientX); });
    document.getElementById("moon").addEventListener("dragend", () => { seen.push("end"); app.title = seen.join(","); });
    app.addEventListener("pointerdown", () => {});`);
  assert.equal(guest.error, null);
  assert.equal(guest.byId("planet").attrs["data-hears"], "drop");
  await guest.send("moon", "dragstart", { x: 1, y: 2 });
  await guest.send("disc", "drop", { x: 30, y: 2, gesture: true, eventId: "d" });
  await guest.send("moon", "dragend", {});
  assert.equal(guest.byId("app").attrs.title, "drop moon-1 30,end");
  assert.match(guest.logs.join("\n"), /"pointerdown" is not sent to an artifact.*draggable/);
});

test("a page hears that the vault changed, more than 16 calls wait their turn, and a wrong name is said", async () => {
  const guest = await runGuest(`const app = document.getElementById("app");
    frostflake.vault.onchange = () => { app.title = "changed"; };
    let done = 0;
    for (let at = 0; at < 40; at++) frostflake.vault.readNote("N" + at).then(() => { app.dataset.done = ++done; });
    try { frostflake.vault.updateTask({}); } catch (error) { app.dataset.said = error.message; }`);
  assert.equal(guest.error, null);
  assert.match(guest.byId("app").attrs["data-said"], /updateTask is not a call\. The calls are: .*moveTask/);
  assert.equal(guest.requests.length, 16);
  for (let at = 0; at < 40; at++) await guest.respond(guest.requests[at]!.id as number, {});
  await guest.wait(80);
  assert.equal(guest.byId("app").attrs["data-done"], "40");
  await guest.send("root", "refresh", {});
  assert.equal(guest.byId("app").attrs.title, "changed");
});
