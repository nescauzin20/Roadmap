import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.1/firebase-app.js";
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut
} from "https://www.gstatic.com/firebasejs/11.0.1/firebase-auth.js";
import {
  getFirestore,
  collection,
  doc,
  increment,
  onSnapshot,
  setDoc
} from "https://www.gstatic.com/firebasejs/11.0.1/firebase-firestore.js";

import {
  ADMIN_EMAILS,
  DEFAULT_DATA,
  FIREBASE_CONFIG,
  ROADMAP_DOC_REF_PATH,
  STATUS_COLOR,
  STATUS_GRADIENT,
  STATUS_LABEL,
  normalizeStatus
} from "./config.js";

const app = initializeApp(FIREBASE_CONFIG);
const auth = getAuth(app);
const db = getFirestore(app);
const roadmapDoc = doc(db, ...ROADMAP_DOC_REF_PATH);
const votesCollection = collection(db, ...ROADMAP_DOC_REF_PATH, "votes");

const VOTED_STORAGE_KEY = "roadmap_voted_groups_v1";

let roadmapData = structuredClone(DEFAULT_DATA);
let votesByCardId = new Map();
let isAdmin = false;
let editMode = false;
let activeDetailId = null;
let editingOriginalId = null;
let creatingKind = "card";
let toastTimer = null;

let panX = 0;
let panY = 0;
let scale = 1;
let isPanning = false;
let panStartX = 0;
let panStartY = 0;

const MIN_PAN_X = -4200;
const MAX_PAN_X = 4200;
const MIN_PAN_Y = -3200;
const MAX_PAN_Y = 3200;

const viewport = document.getElementById("viewport");
const world = document.getElementById("world");
const cardsLayer = document.getElementById("cards-layer");
const ropesSvg = document.getElementById("ropes");
const syncStatus = document.getElementById("sync-status");
const btnEdit = document.getElementById("btn-edit");
const btnLogin = document.getElementById("btn-login");

document.addEventListener("visibilitychange", () => {
  document.body.classList.toggle("tab-hidden", document.hidden);
});

function getVotedGroups() {
  try {
    const raw = localStorage.getItem(VOTED_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

function markGroupVoted(group, cardId) {
  const voted = getVotedGroups();
  voted[group] = String(cardId);
  try {
    localStorage.setItem(VOTED_STORAGE_KEY, JSON.stringify(voted));
  } catch {
    // Ignora falha de armazenamento privado
  }
}

function hasVotedInGroup(group) {
  if (!group) return false;
  return Boolean(getVotedGroups()[group]);
}

function getVotesForNode(node) {
  const entry = votesByCardId.get(String(node.id));
  const nodeGroup = String(node.pollGroup || "").trim();
  if (entry && (!entry.pollGroup || entry.pollGroup === nodeGroup)) {
    return Number(entry.votes) || 0;
  }
  return Number(node.votes) || 0;
}

function isPollsModalOpen() {
  return Boolean(document.getElementById("polls-modal")?.classList.contains("open"));
}

onSnapshot(
  roadmapDoc,
  (snap) => {
    if (snap.exists() && Array.isArray(snap.data().nodes)) {
      roadmapData = { nodes: snap.data().nodes };
    } else {
      roadmapData = structuredClone(DEFAULT_DATA);
    }
    render();
    if (isPollsModalOpen()) renderPollsModal();
  },
  (err) => {
    console.error(err);
    showToast("Error syncing with Firestore.");
  }
);

onSnapshot(
  votesCollection,
  (snap) => {
    const nextMap = new Map();
    snap.forEach((voteDoc) => {
      const data = voteDoc.data() || {};
      nextMap.set(String(voteDoc.id), {
        pollGroup: String(data.pollGroup || "").trim(),
        votes: Number(data.votes) || 0
      });
    });
    votesByCardId = nextMap;
    drawRopes();
    if (isPollsModalOpen()) renderPollsModal();
  },
  (err) => {
    console.error("Votes sync error:", err);
  }
);

onAuthStateChanged(auth, (user) => {
  const userEmail = user?.email?.toLowerCase() || "";
  isAdmin = Boolean(user && ADMIN_EMAILS.map((e) => e.toLowerCase()).includes(userEmail));
  document.body.classList.toggle("is-admin", isAdmin);
  btnLogin.style.display = isAdmin ? "none" : "inline-flex";

  if (!isAdmin) {
    editMode = false;
    btnEdit.classList.remove("active");
    btnEdit.textContent = "🔒 Visitor Mode";
    syncStatus.textContent = "Live (Visitor)";
    syncStatus.classList.remove("admin");
  } else {
    syncStatus.textContent = `Admin: ${user.email}`;
    syncStatus.classList.add("admin");
  }

  render();
});

async function saveCloud(msg = "Saved for everyone!") {
  if (!isAdmin) {
    showToast("Only an admin can save.");
    return false;
  }
  try {
    await setDoc(roadmapDoc, {
      nodes: roadmapData.nodes,
      updatedAt: Date.now()
    });
    showToast(msg);
    return true;
  } catch (err) {
    console.error(err);
    showToast("Firestore permission/network error while saving.");
    return false;
  }
}

function getFadedDescendantIds() {
  const byId = new Map(roadmapData.nodes.map((n) => [String(n.id), n]));
  const faded = new Set();

  roadmapData.nodes.forEach((root) => {
    if (root.kind === "logic" || root.mystery !== "fade_children") return;

    const queue = [...(root.conexoes || []).map(String)];
    const visited = new Set();

    while (queue.length > 0) {
      const currentId = queue.shift();
      if (visited.has(currentId)) continue;
      visited.add(currentId);

      if (currentId !== String(root.id)) {
        faded.add(currentId);
      }

      const currentNode = byId.get(currentId);
      if (currentNode?.conexoes) {
        currentNode.conexoes.forEach((nextId) => {
          const nextStr = String(nextId);
          if (!visited.has(nextStr)) queue.push(nextStr);
        });
      }
    }
  });

  return faded;
}

function evaluateLogicStates() {
  const incomingById = new Map();

  roadmapData.nodes.forEach((from) => {
    (from.conexoes || []).forEach((toId) => {
      const key = String(toId);
      if (!incomingById.has(key)) incomingById.set(key, []);
      incomingById.get(key).push(from);
    });
  });

  const truthy = new Map();
  const visiting = new Set();

  function evalNode(node) {
    const key = String(node.id);
    if (truthy.has(key)) return truthy.get(key);
    if (visiting.has(key)) return false;

    if (node.kind !== "logic") {
      const val = normalizeStatus(node.status) === "working";
      truthy.set(key, val);
      return val;
    }

    visiting.add(key);
    const parents = incomingById.get(key) || [];
    const parentValues = parents.map((p) => evalNode(p));
    visiting.delete(key);

    const gate = String(node.logicGate || "AND").toUpperCase();
    let result = false;

    if (parentValues.length === 0) {
      result = gate === "NOT";
    } else if (gate === "AND") {
      result = parentValues.every(Boolean);
    } else if (gate === "OR") {
      result = parentValues.some(Boolean);
    } else if (gate === "XOR") {
      result = parentValues.filter(Boolean).length === 1;
    } else if (gate === "NOT") {
      result = parentValues.every((v) => !v);
    }

    truthy.set(key, result);
    return result;
  }

  roadmapData.nodes.forEach((n) => evalNode(n));
  return truthy;
}

function getActivePollGroups() {
  const groups = new Map();

  roadmapData.nodes.forEach((node) => {
    if (node.kind === "logic") return;
    const group = String(node.pollGroup || "").trim();
    if (!group) return;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(node);
  });

  return [...groups.entries()].filter(([, members]) => members.length >= 2);
}

function getPollStateByCardId() {
  const stateById = new Map();

  getActivePollGroups().forEach(([, members]) => {
    const counts = members.map((m) => getVotesForNode(m));
    const maxVotes = Math.max(...counts);
    const winnersCount = counts.filter((v) => v === maxVotes).length;
    const hasClearWinner = maxVotes > 0 && winnersCount === 1;

    members.forEach((m) => {
      const v = getVotesForNode(m);
      if (!hasClearWinner) {
        stateById.set(String(m.id), "tie");
      } else if (v === maxVotes) {
        stateById.set(String(m.id), "winner");
      } else {
        stateById.set(String(m.id), "loser");
      }
    });
  });

  return stateById;
}

function render() {
  cardsLayer.innerHTML = "";
  const fadedDescendantIds = getFadedDescendantIds();
  const logicStates = evaluateLogicStates();

  roadmapData.nodes.forEach((node) => {
    const el = document.createElement("div");
    el.dataset.id = node.id;
    el.style.left = `${node.x}px`;
    el.style.top = `${node.y}px`;

    if (node.kind === "logic") {
      const isOn = Boolean(logicStates.get(String(node.id)));
      const gate = String(node.logicGate || "AND").toUpperCase();
      const label = (node.titulo || gate).trim() || gate;
      el.className = `card logic-card${isOn ? " logic-on" : ""}`;
      el.innerHTML = `
        <div class="logic-label">${label}</div>
        <div class="logic-sub">${gate} · ${isOn ? "ON" : "OFF"}</div>
      `;
      setupCardEvents(el, node);
      cardsLayer.appendChild(el);
      return;
    }

    const st = normalizeStatus(node.status);
    const mystery = node.mystery || "none";
    const isRedactedForVisitor = mystery === "redacted" && !isAdmin;

    const classes = ["card", `status-${st}`];
    if (fadedDescendantIds.has(String(node.id))) classes.push("mystery-faded");
    if (mystery === "flicker") classes.push("mystery-flicker");
    if (isRedactedForVisitor) classes.push("mystery-redacted");

    el.className = classes.join(" ");

    const displayName = isRedactedForVisitor ? "CLASSIFIED" : node.nome;
    const displayTitle = isRedactedForVisitor ? "???" : node.titulo;

    el.innerHTML = `
      <div class="pin"></div>
      <div class="card-banner">${STATUS_LABEL[st]}</div>
      <div class="card-body">
        <div class="card-meta">
          <span class="card-name">${displayName}</span>
          <span class="badge">#${node.id}</span>
        </div>
        <div class="card-title">${displayTitle}</div>
      </div>
    `;

    setupCardEvents(el, node);
    cardsLayer.appendChild(el);
  });

  drawRopes(logicStates);
}

function drawRopes(precomputedLogicStates = null) {
  ropesSvg.innerHTML = "";
  const byId = Object.fromEntries(roadmapData.nodes.map((n) => [String(n.id), n]));
  const pollStateById = getPollStateByCardId();
  const logicStates = precomputedLogicStates || evaluateLogicStates();

  roadmapData.nodes.forEach((from) => {
    if (!from.conexoes) return;
    const fromIsLogic = from.kind === "logic";
    const fromLogicOn = fromIsLogic && Boolean(logicStates.get(String(from.id)));
    const st = normalizeStatus(from.status);
    const isMysteryRope = !fromIsLogic && from.mystery === "fade_children";
    const isFlickerRope = !fromIsLogic && from.mystery === "flicker";

    from.conexoes.forEach((targetId) => {
      const to = byId[String(targetId)];
      if (!to) return;

      const x1 = from.x + (fromIsLogic ? 74 : 122);
      const y1 = from.y + (fromIsLogic ? 38 : 14);
      const x2 = to.x + (to.kind === "logic" ? 74 : 122);
      const y2 = to.y + (to.kind === "logic" ? 38 : 14);

      const dist = Math.hypot(x2 - x1, y2 - y1);
      const sag = Math.min(110, dist * 0.22);
      const cx = (x1 + x2) / 2;
      const cy = (y1 + y2) / 2 + sag;

      const d = `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`;
      const color = fromIsLogic
        ? (fromLogicOn ? "#22c55e" : "#ffffff")
        : (STATUS_COLOR[st] || "#98a2b3");

      const pollRole = pollStateById.get(String(to.id)) || pollStateById.get(String(from.id));
      const pollClass =
        pollRole === "winner"
          ? "rope-poll-winner"
          : pollRole === "loser"
            ? "rope-poll-loser"
            : "";

      const logicRopeClass = fromLogicOn ? "rope-logic-on" : "";

      const shadow = document.createElementNS("http://www.w3.org/2000/svg", "path");
      shadow.setAttribute("d", d);
      shadow.setAttribute(
        "class",
        `rope-shadow ${isMysteryRope ? "rope-mystery" : ""} ${isFlickerRope ? "rope-flicker" : ""} ${pollClass}`.trim()
      );
      ropesSvg.appendChild(shadow);

      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", d);
      path.setAttribute("stroke", color);
      const animClass = !fromIsLogic && (st === "inprogress" || st === "almost") ? "rope-animated" : "";
      const mysteryClass = isMysteryRope ? "rope-mystery" : "";
      const flickerClass = isFlickerRope ? "rope-flicker" : "";
      path.setAttribute(
        "class",
        `rope-path ${animClass} ${mysteryClass} ${flickerClass} ${pollClass} ${logicRopeClass}`.trim()
      );
      ropesSvg.appendChild(path);
    });
  });
}

function setupCardEvents(el, node) {
  let dragging = false;
  let moved = false;
  let startX = 0;
  let startY = 0;
  let origX = 0;
  let origY = 0;

  el.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    if (!isAdmin || !editMode) {
      dragging = false;
      moved = false;
      return;
    }
    dragging = true;
    moved = false;
    startX = e.clientX;
    startY = e.clientY;
    origX = node.x;
    origY = node.y;
    el.classList.add("dragging");
    el.setPointerCapture(e.pointerId);
  });

  el.addEventListener("pointermove", (e) => {
    if (!dragging || !isAdmin || !editMode) return;
    const dx = (e.clientX - startX) / scale;
    const dy = (e.clientY - startY) / scale;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true;

    node.x = Math.round(origX + dx);
    node.y = Math.round(origY + dy);
    el.style.left = `${node.x}px`;
    el.style.top = `${node.y}px`;
    drawRopes();
  });

  el.addEventListener("pointerup", async (e) => {
    if (dragging) {
      dragging = false;
      el.classList.remove("dragging");
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
      if (moved) await saveCloud("Position saved for everyone!");
    }
    if (!moved) openDetailModal(node);
  });

  el.addEventListener("pointercancel", () => {
    dragging = false;
    el.classList.remove("dragging");
  });
}

function updateTransform() {
  panX = Math.min(MAX_PAN_X, Math.max(MIN_PAN_X, panX));
  panY = Math.min(MAX_PAN_Y, Math.max(MIN_PAN_Y, panY));
  world.style.transform = `translate(${panX}px, ${panY}px) scale(${scale})`;
}

function setZoom(nextScale) {
  const prevScale = scale;
  scale = Math.min(2, Math.max(0.4, Number(nextScale.toFixed(2))));

  const rect = viewport.getBoundingClientRect();
  const cx = rect.width / 2;
  const cy = rect.height / 2;
  panX = cx - ((cx - panX) / prevScale) * scale;
  panY = cy - ((cy - panY) / prevScale) * scale;
  updateTransform();
}

function focusFirstCard() {
  const target =
    roadmapData.nodes.find((n) => String(n.id) === "1") ||
    roadmapData.nodes[0];

  if (!target) {
    panX = 0;
    panY = 0;
    scale = 1;
    updateTransform();
    showToast("No cards found.");
    return;
  }

  const rect = viewport.getBoundingClientRect();
  scale = rect.width < 600 ? 0.85 : 1;
  const cardCenterX = (Number(target.x) || 0) + (target.kind === "logic" ? 74 : 122);
  const cardCenterY = (Number(target.y) || 0) + (target.kind === "logic" ? 38 : 90);

  panX = Math.round(rect.width / 2 - cardCenterX * scale);
  panY = Math.round(rect.height / 2 - cardCenterY * scale);
  updateTransform();
  showToast(`Focused on #${target.id}`);
}

viewport.addEventListener("pointerdown", (e) => {
  if (document.body.classList.contains("modal-open")) return;
  isPanning = true;
  panStartX = e.clientX - panX;
  panStartY = e.clientY - panY;
});

window.addEventListener("pointermove", (e) => {
  if (!isPanning) return;
  panX = e.clientX - panStartX;
  panY = e.clientY - panStartY;
  updateTransform();
});

window.addEventListener("pointerup", () => { isPanning = false; });
window.addEventListener("pointercancel", () => { isPanning = false; });
window.addEventListener("blur", () => { isPanning = false; });

viewport.addEventListener(
  "wheel",
  (e) => {
    if (document.body.classList.contains("modal-open")) return;
    e.preventDefault();
    const delta = e.deltaY > 0 ? 0.92 : 1.08;
    setZoom(scale * delta);
  },
  { passive: false }
);

document.getElementById("btn-zoom-in").addEventListener("click", () => setZoom(scale * 1.15));
document.getElementById("btn-zoom-out").addEventListener("click", () => setZoom(scale / 1.15));
document.getElementById("btn-focus-first").addEventListener("click", focusFirstCard);

function renderPollsModal() {
  const list = document.getElementById("polls-list");
  if (!list) return;

  const activeGroups = getActivePollGroups();
  const votedGroups = getVotedGroups();

  if (activeGroups.length === 0) {
    list.innerHTML = `<p>No active polls right now. Add the same Poll Group to 2 or more cards to start one.</p>`;
    return;
  }

  list.innerHTML = "";
  activeGroups.forEach(([group, members]) => {
    const counts = members.map((m) => getVotesForNode(m));
    const maxVotes = Math.max(...counts);
    const hasLeader = maxVotes > 0 && counts.filter((v) => v === maxVotes).length === 1;
    const alreadyVoted = Boolean(votedGroups[group]);
    const myChoice = votedGroups[group];

    const box = document.createElement("div");
    box.className = "poll-group-card";

    const title = document.createElement("div");
    title.className = "poll-group-title";
    title.innerHTML = `<span>${group}</span><span>${members.length} options</span>`;
    box.appendChild(title);

    members.forEach((node) => {
      const votes = getVotesForNode(node);
      const isLeader = hasLeader && votes === maxVotes;
      const isMyChoice = alreadyVoted && String(myChoice) === String(node.id);

      const row = document.createElement("div");
      row.className = `poll-option-row${isLeader ? " is-leader" : ""}`;

      const info = document.createElement("div");
      info.className = "poll-option-info";
      info.innerHTML = `
        <div class="poll-option-name">${isLeader ? "👑 " : ""}${node.titulo} (#${node.id})</div>
        <div class="poll-option-votes">${votes} vote${votes === 1 ? "" : "s"}</div>
      `;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = isMyChoice ? "primary" : "";
      btn.disabled = alreadyVoted;
      btn.textContent = isMyChoice ? "✅ Voted" : alreadyVoted ? "Voted" : "🗳️ Vote";
      btn.addEventListener("click", async () => {
        if (hasVotedInGroup(group)) return;
        btn.disabled = true;
        try {
          const voteDocRef = doc(db, ...ROADMAP_DOC_REF_PATH, "votes", String(node.id));
          await setDoc(
            voteDocRef,
            {
              pollGroup: group,
              votes: increment(1),
              updatedAt: Date.now()
            },
            { merge: true }
          );
          markGroupVoted(group, node.id);
          renderPollsModal();
          showToast("Vote recorded!");
        } catch (err) {
          console.error("Vote error:", err);
          btn.disabled = false;
          showToast("Could not record vote. Check Firestore rules.");
        }
      });

      row.appendChild(info);
      row.appendChild(btn);
      box.appendChild(row);
    });

    list.appendChild(box);
  });
}

document.getElementById("btn-polls").addEventListener("click", () => {
  renderPollsModal();
  openModal("polls-modal");
});

btnLogin.addEventListener("click", () => {
  openModal("login-modal");
});

document.getElementById("btn-submit-login").addEventListener("click", async () => {
  const email = document.getElementById("login-email").value.trim();
  const pass = document.getElementById("login-password").value;
  try {
    await signInWithEmailAndPassword(auth, email, pass);
    closeModals();
    showToast("Admin signed in!");
  } catch (err) {
    alert("Sign-in failed: " + err.message);
  }
});

document.getElementById("btn-logout").addEventListener("click", async () => {
  await signOut(auth);
  showToast("Signed out.");
});

btnEdit.addEventListener("click", () => {
  if (!isAdmin) return;
  editMode = !editMode;
  btnEdit.classList.toggle("active", editMode);
  btnEdit.textContent = editMode ? "🔓 Drag Mode (Active)" : "🔒 Visitor Mode";
});

document.getElementById("btn-reset-data").addEventListener("click", async () => {
  if (!isAdmin || !confirm("Replace the cloud roadmap with the default cards?")) return;
  roadmapData = structuredClone(DEFAULT_DATA);
  await saveCloud("Default roadmap published!");
});

function renderLinksCheckboxes(currentId, selectedIds) {
  const box = document.getElementById("f-links-box");
  box.innerHTML = "";
  const others = roadmapData.nodes.filter((n) => n.id !== currentId);
  if (others.length === 0) {
    box.innerHTML = `<span class="empty-links">No other cards available.</span>`;
    return;
  }
  others.forEach((n) => {
    const label = document.createElement("label");
    label.className = "link-chip";
    const checked = selectedIds.includes(n.id) ? "checked" : "";
    const text = n.kind === "logic"
      ? `${n.id} · [${n.logicGate || "AND"}] ${n.titulo}`
      : `${n.id} · ${n.titulo}`;
    label.innerHTML = `<input type="checkbox" value="${n.id}" ${checked} /> ${text}`;
    box.appendChild(label);
  });
}

function toggleFormKindFields(kind) {
  const isLogic = kind === "logic";
  document.getElementById("f-standard-fields").style.display = isLogic ? "none" : "block";
  document.getElementById("f-logic-fields").style.display = isLogic ? "block" : "none";
}

function setMysterySelect(value) {
  const select = document.getElementById("f-mystery");
  if (select) select.value = value || "none";
}

document.getElementById("btn-add").addEventListener("click", () => {
  if (!isAdmin) return;
  editingOriginalId = null;
  creatingKind = "card";
  toggleFormKindFields("card");
  document.getElementById("form-title").textContent = "Add New Card";
  document.getElementById("f-id").value = roadmapData.nodes.length === 0 ? "1" : `n${roadmapData.nodes.length + 1}`;
  document.getElementById("f-name").value = "";
  document.getElementById("f-title").value = "";
  document.getElementById("f-status").value = "later";
  setMysterySelect("none");
  document.getElementById("f-poll-group").value = "";
  document.getElementById("f-desc").value = "";
  document.getElementById("f-full-desc").value = "";
  renderLinksCheckboxes(null, []);
  openModal("form-modal");
});

document.getElementById("btn-add-logic").addEventListener("click", () => {
  if (!isAdmin) return;
  editingOriginalId = null;
  creatingKind = "logic";
  toggleFormKindFields("logic");
  document.getElementById("form-title").textContent = "Add Logic Card";
  document.getElementById("f-id").value = `logic_${roadmapData.nodes.length + 1}`;
  document.getElementById("f-logic-gate").value = "AND";
  document.getElementById("f-logic-label").value = "AND";
  renderLinksCheckboxes(null, []);
  openModal("form-modal");
});

document.getElementById("btn-open-edit").addEventListener("click", () => {
  if (!isAdmin) return;
  const node = roadmapData.nodes.find((n) => String(n.id) === String(activeDetailId));
  if (!node) return;
  editingOriginalId = node.id;
  creatingKind = node.kind === "logic" ? "logic" : "card";
  toggleFormKindFields(creatingKind);

  document.getElementById("f-id").value = node.id;
  if (creatingKind === "logic") {
    document.getElementById("form-title").textContent = `Edit Logic Card (${node.id})`;
    document.getElementById("f-logic-gate").value = String(node.logicGate || "AND").toUpperCase();
    document.getElementById("f-logic-label").value = node.titulo || node.logicGate || "AND";
  } else {
    document.getElementById("form-title").textContent = `Edit Card (${node.id})`;
    document.getElementById("f-name").value = node.nome;
    document.getElementById("f-title").value = node.titulo;
    document.getElementById("f-status").value = normalizeStatus(node.status);
    setMysterySelect(node.mystery);
    document.getElementById("f-poll-group").value = node.pollGroup || "";
    document.getElementById("f-desc").value = node.resumo || "";
    document.getElementById("f-full-desc").value = node.descricao || "";
  }

  renderLinksCheckboxes(node.id, node.conexoes || []);
  openModal("form-modal");
});

document.getElementById("btn-delete-card").addEventListener("click", async () => {
  if (!isAdmin) return;
  const node = roadmapData.nodes.find((n) => String(n.id) === String(activeDetailId));
  if (!node || !confirm(`Delete "${node.titulo}" for everyone?`)) return;

  roadmapData.nodes = roadmapData.nodes
    .filter((n) => n.id !== node.id)
    .map((n) => ({
      ...n,
      conexoes: (n.conexoes || []).filter((id) => id !== node.id)
    }));

  closeModals();
  await saveCloud("Card deleted for everyone!");
});

document.getElementById("btn-save-form").addEventListener("click", async () => {
  if (!isAdmin) return;
  const rawId = document.getElementById("f-id").value.trim().replace(/\s+/g, "_");
  const id = rawId || `n${Date.now()}`;
  const conexoes = [...document.querySelectorAll("#f-links-box input:checked")].map((i) => i.value);

  if (creatingKind === "logic") {
    const logicGate = String(document.getElementById("f-logic-gate").value || "AND").toUpperCase();
    const titulo = document.getElementById("f-logic-label").value.trim() || logicGate;

    if (editingOriginalId) {
      const idx = roadmapData.nodes.findIndex((n) => n.id === editingOriginalId);
      if (idx !== -1) {
        const prev = roadmapData.nodes[idx];
        roadmapData.nodes[idx] = {
          ...prev,
          id,
          kind: "logic",
          logicGate,
          titulo,
          conexoes
        };
        if (editingOriginalId !== id) {
          roadmapData.nodes.forEach((n) => {
            n.conexoes = (n.conexoes || []).map((c) => (c === editingOriginalId ? id : c));
          });
        }
      }
      closeModals();
      await saveCloud("Logic card updated!");
      return;
    }

    if (roadmapData.nodes.some((n) => n.id === id)) {
      alert("A card with this ID already exists.");
      return;
    }

    roadmapData.nodes.push({
      id,
      kind: "logic",
      logicGate,
      titulo,
      conexoes,
      x: Math.round(-panX / scale + 180),
      y: Math.round(-panY / scale + 180)
    });
    closeModals();
    await saveCloud("Logic card published!");
    return;
  }

  const nome = document.getElementById("f-name").value.trim() || "Feature";
  const titulo = document.getElementById("f-title").value.trim() || "Untitled";
  const status = document.getElementById("f-status").value;
  const mystery = document.getElementById("f-mystery")?.value || "none";
  const pollGroup = document.getElementById("f-poll-group")?.value.trim() || "";
  const resumo = document.getElementById("f-desc").value.trim() || "No summary yet.";
  const descricao = document.getElementById("f-full-desc").value.trim();

  if (editingOriginalId) {
    const idx = roadmapData.nodes.findIndex((n) => n.id === editingOriginalId);
    if (idx !== -1) {
      const prev = roadmapData.nodes[idx];
      roadmapData.nodes[idx] = {
        ...prev,
        id,
        kind: "card",
        nome,
        titulo,
        status,
        mystery,
        pollGroup,
        resumo,
        descricao,
        conexoes
      };
      if (editingOriginalId !== id) {
        roadmapData.nodes.forEach((n) => {
          n.conexoes = (n.conexoes || []).map((c) => (c === editingOriginalId ? id : c));
        });
      }
    }
    closeModals();
    await saveCloud("Card updated for everyone!");
  } else {
    if (roadmapData.nodes.some((n) => n.id === id)) {
      alert("A card with this ID already exists.");
      return;
    }
    roadmapData.nodes.push({
      id,
      kind: "card",
      nome,
      titulo,
      status,
      mystery,
      pollGroup,
      resumo,
      descricao,
      conexoes,
      x: Math.round(-panX / scale + 180),
      y: Math.round(-panY / scale + 180)
    });
    closeModals();
    await saveCloud("New card published!");
  }
});

function openDetailModal(node) {
  activeDetailId = node.id;

  if (node.kind === "logic") {
    const isOn = Boolean(evaluateLogicStates().get(String(node.id)));
    const gate = String(node.logicGate || "AND").toUpperCase();
    document.getElementById("m-banner").style.background = isOn
      ? "linear-gradient(135deg, #14532d, #22c55e)"
      : "linear-gradient(135deg, #090b0f, #27272a)";
    document.getElementById("m-name").textContent = `LOGIC GATE · #${node.id}`;
    document.getElementById("m-title").textContent = node.titulo || gate;
    document.getElementById("m-desc").textContent = `Gate: ${gate}. Turns ON when its incoming parent cards satisfy ${gate} (working = true).`;
    document.getElementById("m-full-desc-box").style.display = "none";

    const badge = document.getElementById("m-badge");
    badge.textContent = isOn ? "ON" : "OFF";
    badge.style.background = isOn ? "#22c55e" : "#ffffff";
    badge.style.color = "#090b0f";
    openModal("detail-modal");
    return;
  }

  const st = normalizeStatus(node.status);
  const isRedactedForVisitor = node.mystery === "redacted" && !isAdmin;

  document.getElementById("m-banner").style.background = STATUS_GRADIENT[st] || "#2a3240";
  document.getElementById("m-name").textContent = isRedactedForVisitor
    ? `CLASSIFIED · #${node.id}`
    : `${node.nome} · #${node.id}`;
  document.getElementById("m-title").textContent = isRedactedForVisitor ? "???" : node.titulo;
  document.getElementById("m-desc").textContent = isRedactedForVisitor
    ? "Signal lost. Details restricted."
    : (node.resumo || "No summary yet.");

  const fullDescBox = document.getElementById("m-full-desc-box");
  const fullDescText = document.getElementById("m-full-desc");
  if (!isRedactedForVisitor && node.descricao && node.descricao.trim() !== "") {
    fullDescText.textContent = node.descricao;
    fullDescBox.style.display = "block";
  } else {
    fullDescBox.style.display = "none";
  }

  const badge = document.getElementById("m-badge");
  badge.textContent = STATUS_LABEL[st];
  badge.style.background = STATUS_COLOR[st] || "#98a2b3";
  badge.style.color = st === "working" || st === "bugs" || st === "almost" ? "#0b0f14" : "#fff";

  openModal("detail-modal");
}

function openModal(id) {
  isPanning = false;
  document.querySelectorAll(".modal-backdrop").forEach((m) => m.classList.remove("open"));

  const backdrop = document.getElementById(id);
  if (!backdrop) return;
  const modalBox = backdrop.querySelector(".modal");

  backdrop.classList.add("open");
  document.body.classList.add("modal-open");

  backdrop.scrollTop = 0;
  backdrop.scrollLeft = 0;
  if (modalBox) {
    modalBox.scrollTop = 0;
    modalBox.scrollLeft = 0;
    modalBox.setAttribute("tabindex", "-1");
    modalBox.focus({ preventScroll: true });
  }
}

function closeModals() {
  document.querySelectorAll(".modal-backdrop").forEach((m) => m.classList.remove("open"));
  document.body.classList.remove("modal-open");
}

function showToast(msg) {
  const t = document.getElementById("toast");
  if (!t) return;
  t.textContent = msg;
  t.classList.add("show");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    t.classList.remove("show");
    toastTimer = null;
  }, 2600);
}

document.querySelectorAll("[data-close-modal]").forEach((btn) => {
  btn.addEventListener("click", closeModals);
});

document.querySelectorAll(".modal-backdrop").forEach((b) => {
  b.addEventListener("click", (e) => {
    if (e.target === b) closeModals();
  });
});

render();
updateTransform();
