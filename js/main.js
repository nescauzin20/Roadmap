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

function refreshOpenDetailPoll() {
  if (!activeDetailId) return;
  const detailOpen = document.getElementById("detail-modal")?.classList.contains("open");
  if (!detailOpen) return;
  const current = roadmapData.nodes.find((n) => String(n.id) === String(activeDetailId));
  if (current) syncDetailPollUI(current);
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
    refreshOpenDetailPoll();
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
    refreshOpenDetailPoll();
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
    if (root.mystery !== "fade_children") return;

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

function getPollStateByCardId() {
  const groups = new Map();

  roadmapData.nodes.forEach((node) => {
    const group = String(node.pollGroup || "").trim();
    if (!group) return;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(node);
  });

  const stateById = new Map();

  groups.forEach((members) => {
    if (members.length < 2) return;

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

  roadmapData.nodes.forEach((node) => {
    const st = normalizeStatus(node.status);
    const mystery = node.mystery || "none";
    const isRedactedForVisitor = mystery === "redacted" && !isAdmin;

    const classes = ["card", `status-${st}`];
    if (fadedDescendantIds.has(String(node.id))) classes.push("mystery-faded");
    if (mystery === "flicker") classes.push("mystery-flicker");
    if (isRedactedForVisitor) classes.push("mystery-redacted");

    const el = document.createElement("div");
    el.className = classes.join(" ");
    el.dataset.id = node.id;
    el.style.left = `${node.x}px`;
    el.style.top = `${node.y}px`;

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

  drawRopes();
}

function drawRopes() {
  ropesSvg.innerHTML = "";
  const byId = Object.fromEntries(roadmapData.nodes.map((n) => [String(n.id), n]));
  const pollStateById = getPollStateByCardId();

  roadmapData.nodes.forEach((from) => {
    if (!from.conexoes) return;
    const st = normalizeStatus(from.status);
    const isMysteryRope = from.mystery === "fade_children";
    const isFlickerRope = from.mystery === "flicker";

    from.conexoes.forEach((targetId) => {
      const to = byId[String(targetId)];
      if (!to) return;

      const x1 = from.x + 122;
      const y1 = from.y + 14;
      const x2 = to.x + 122;
      const y2 = to.y + 14;

      const dist = Math.hypot(x2 - x1, y2 - y1);
      const sag = Math.min(110, dist * 0.22);
      const cx = (x1 + x2) / 2;
      const cy = (y1 + y2) / 2 + sag;

      const d = `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`;
      const color = STATUS_COLOR[st] || "#98a2b3";

      const pollRole = pollStateById.get(String(to.id)) || pollStateById.get(String(from.id));
      const pollClass =
        pollRole === "winner"
          ? "rope-poll-winner"
          : pollRole === "loser"
            ? "rope-poll-loser"
            : "";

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
      const animClass = st === "inprogress" || st === "almost" ? "rope-animated" : "";
      const mysteryClass = isMysteryRope ? "rope-mystery" : "";
      const flickerClass = isFlickerRope ? "rope-flicker" : "";
      path.setAttribute(
        "class",
        `rope-path ${animClass} ${mysteryClass} ${flickerClass} ${pollClass}`.trim()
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
  const cardCenterX = (Number(target.x) || 0) + 122;
  const cardCenterY = (Number(target.y) || 0) + 90;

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
    label.innerHTML = `<input type="checkbox" value="${n.id}" ${checked} /> ${n.id} · ${n.titulo}`;
    box.appendChild(label);
  });
}

function setMysterySelect(value) {
  const select = document.getElementById("f-mystery");
  if (select) select.value = value || "none";
}

document.getElementById("btn-add").addEventListener("click", () => {
  if (!isAdmin) return;
  editingOriginalId = null;
  document.getElementById("form-title").textContent = "Add New Card";
  document.getElementById("f-id").value = roadmapData.nodes.length === 0 ? "1" : `n${roadmapData.nodes.length + 1}`;
  document.getElementById("f-name").value = "";
  document.getElementById("f-title").value = "";
  document.getElementById("f-status").value = "later";
  setMysterySelect("none");
  const pollInput = document.getElementById("f-poll-group");
  if (pollInput) pollInput.value = "";
  document.getElementById("f-desc").value = "";
  document.getElementById("f-full-desc").value = "";
  renderLinksCheckboxes(null, []);
  openModal("form-modal");
});

document.getElementById("btn-open-edit").addEventListener("click", () => {
  if (!isAdmin) return;
  const node = roadmapData.nodes.find((n) => String(n.id) === String(activeDetailId));
  if (!node) return;
  editingOriginalId = node.id;
  document.getElementById("form-title").textContent = `Edit Card (${node.id})`;
  document.getElementById("f-id").value = node.id;
  document.getElementById("f-name").value = node.nome;
  document.getElementById("f-title").value = node.titulo;
  document.getElementById("f-status").value = normalizeStatus(node.status);
  setMysterySelect(node.mystery);
  const pollInput = document.getElementById("f-poll-group");
  if (pollInput) pollInput.value = node.pollGroup || "";
  document.getElementById("f-desc").value = node.resumo || "";
  document.getElementById("f-full-desc").value = node.descricao || "";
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
  const nome = document.getElementById("f-name").value.trim() || "Feature";
  const titulo = document.getElementById("f-title").value.trim() || "Untitled";
  const status = document.getElementById("f-status").value;
  const mystery = document.getElementById("f-mystery")?.value || "none";
  const pollGroup = document.getElementById("f-poll-group")?.value.trim() || "";
  const resumo = document.getElementById("f-desc").value.trim() || "No summary yet.";
  const descricao = document.getElementById("f-full-desc").value.trim();
  const conexoes = [...document.querySelectorAll("#f-links-box input:checked")].map((i) => i.value);

  if (editingOriginalId) {
    const idx = roadmapData.nodes.findIndex((n) => n.id === editingOriginalId);
    if (idx !== -1) {
      const prev = roadmapData.nodes[idx];
      roadmapData.nodes[idx] = {
        ...prev,
        id,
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

function syncDetailPollUI(node) {
  const box = document.getElementById("m-poll-box");
  const label = document.getElementById("m-poll-votes");
  const btnVote = document.getElementById("btn-vote-card");
  if (!box || !label || !btnVote) return;

  const group = String(node.pollGroup || "").trim();
  if (!group) {
    box.style.display = "none";
    return;
  }

  const votes = getVotesForNode(node);
  const alreadyVoted = hasVotedInGroup(group);
  const myChoice = getVotedGroups()[group];

  box.style.display = "flex";
  label.textContent = `Poll "${group}": ${votes} vote${votes === 1 ? "" : "s"}`;

  if (alreadyVoted) {
    btnVote.disabled = true;
    btnVote.textContent = String(myChoice) === String(node.id) ? "✅ Voted" : "Poll voted";
  } else {
    btnVote.disabled = false;
    btnVote.textContent = "🗳️ Vote";
  }
}

document.getElementById("btn-vote-card")?.addEventListener("click", async () => {
  if (!activeDetailId) return;
  const node = roadmapData.nodes.find((n) => String(n.id) === String(activeDetailId));
  if (!node) return;

  const group = String(node.pollGroup || "").trim();
  if (!group || hasVotedInGroup(group)) return;

  const btnVote = document.getElementById("btn-vote-card");
  if (btnVote) btnVote.disabled = true;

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
    syncDetailPollUI(node);
    showToast("Vote recorded!");
  } catch (err) {
    console.error("Vote error:", err);
    if (btnVote) btnVote.disabled = false;
    showToast("Could not record vote. Check Firestore rules.");
  }
});

function openDetailModal(node) {
  activeDetailId = node.id;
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

  syncDetailPollUI(node);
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
  t.textContent = msg;
  t.classList.add("show");
  setTimeout(() => t.classList.remove("show"), 2600);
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
