const $ = (id) => document.getElementById(id);
const api = window.cleanup;
const el = (tag, className = "", text = "") => Object.assign(document.createElement(tag), { className, textContent: text });
// Same units as Finder
const size = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`);

let groups = {}, items = new Map(), busy = false, failures = 0;

function showDisk({ free, total }) {
  $("meter").value = 1 - free / total;
  $("free").textContent = `${size(free)} free of ${size(total)}`;
}
function status(text, kind = "") {
  $("status").textContent = text;
  $("status").className = kind;
}
const picked = () => [...items.values()].filter((item) => item.box.checked);
const sum = (all) => all.reduce((total, item) => total + item.bytes, 0);

function refresh() {
  for (const group of Object.values(groups)) {
    const own = [...items.values()].filter((item) => item.group === group.id);
    const chosen = own.filter((item) => item.box.checked);
    group.size.textContent = own.length ? size(sum(own)) : busy ? "Checking…" : "Nothing found";
    group.all.hidden = own.length < 2;
    group.allBox.checked = own.length > 0 && chosen.length === own.length;
    group.allBox.indeterminate = chosen.length > 0 && chosen.length < own.length;
  }
  const chosen = picked();
  $("clean").disabled = busy || !chosen.length;
  $("clean").textContent = chosen.length ? `Clean up ${size(sum(chosen))}` : "Clean up";
  $("scan").disabled = busy;
  for (const box of document.querySelectorAll("input")) box.disabled = busy;
  if (!busy && chosen.length) status(`${chosen.length} selected`);
  else if (!busy && /selected$/.test($("status").textContent)) status("Tick what you want to delete.");
}

function addGroup({ id, name, safe, note }) {
  const box = el("details"), head = el("summary"), all = el("div", "all"), label = el("label"), allBox = el("input");
  box.open = id === "xcode" || id === "caches"; // the others can be long
  allBox.type = "checkbox";
  const group = { id, size: el("span", "size"), list: el("ul"), all, allBox, note: el("p", "about", note), text: note };
  head.append(el("h2", "", name), el("span", `tag ${safe ? "" : "care"}`, safe ? "Can be rebuilt" : "Look before deleting"), group.size);
  label.append(allBox, el("span", "", "Select all"));
  all.append(label);
  allBox.onchange = () => {
    for (const item of items.values()) if (item.group === id) item.box.checked = allBox.checked;
    refresh();
  };
  box.append(head, group.note, all, group.list);
  $("groups").append(box);
  groups[id] = group;
}
function addItem(item) {
  const row = el("li", "item"), label = el("label"), text = el("span", "name", item.name);
  item.box = el("input");
  item.box.type = "checkbox";
  item.box.onchange = refresh;
  item.noteText = el("span", "note", item.note ?? "");
  text.append(item.noteText);
  label.append(item.box, text, el("span", "date", item.modified ? new Date(item.modified).toLocaleDateString() : ""), el("span", "size", size(item.bytes)));
  row.append(label);
  item.row = row;
  items.set(item.id, item);
  const next = [...items.values()].filter((other) => other.group === item.group && other !== item && other.bytes < item.bytes)
    .sort((a, b) => b.bytes - a.bytes)[0];
  groups[item.group].list.insertBefore(row, next?.row ?? null);
  refresh();
}

async function scan() {
  busy = true;
  items = new Map();
  for (const group of Object.values(groups)) {
    group.list.replaceChildren();
    group.note.textContent = group.text;
  }
  status("Checking your disk. Nothing is deleted.");
  refresh();
  await api.scan();
}
$("scan").onclick = scan;

$("clean").onclick = () => {
  const chosen = picked().sort((a, b) => b.bytes - a.bytes);
  $("question").textContent = `Delete ${chosen.length === 1 ? "this item" : `these ${chosen.length} items`}, ${size(sum(chosen))}?`;
  $("warning").textContent = "They are deleted permanently and do not go to the Trash.";
  $("chosen").replaceChildren(...chosen.map((item) => {
    const row = el("li");
    row.append(el("span", "name", item.name), el("span", "size", size(item.bytes)));
    return row;
  }));
  $("confirm").returnValue = "no";
  $("confirm").showModal();
};
$("confirm").onclose = async () => {
  if ($("confirm").returnValue !== "yes") return;
  const ids = picked().map((item) => item.id);
  busy = true;
  failures = 0;
  status("Cleaning up…");
  refresh();
  await api.clean(ids);
};

api.onEvent((event) => {
  const item = items.get(event.id);
  if (event.type === "item") addItem(event.item);
  else if (event.type === "problem") groups[event.group].note.textContent = event.text;
  else if (event.type === "scanned") {
    busy = false;
    showDisk(event.disk);
    status("Tick what you want to delete.");
    refresh();
  } else if (event.type === "cleaning") {
    item.row.className = "item cleaning";
    status(`Deleting ${item.name}…`);
  } else if (event.type === "cleaned") {
    item.row.remove();
    items.delete(event.id);
  } else if (event.type === "failed") {
    failures++;
    item.row.className = "item failed";
    item.noteText.textContent = `Not deleted: ${event.error}`;
  } else if (event.type === "finished") {
    busy = false;
    for (const left of items.values()) left.box.checked = false;
    refresh();
    showDisk(event.disk);
    const freed = event.disk.free - event.before.free;
    status(`${freed > 1e6 ? `${size(freed)} freed` : "Done"}. ${failures ? `${failures} could not be deleted; see the list.` : ""}`, failures ? "bad" : "good");
  }
});

const { groups: all, disk } = await api.start();
all.forEach(addGroup);
showDisk(disk);
scan();
