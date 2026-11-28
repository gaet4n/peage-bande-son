"use strict";
/* Bande-son du Péage — appli du téléphone.
   La musique est stockée sur le téléphone (IndexedDB), rien n'est envoyé.
   Deux lecteurs audio pour les fondus enchaînés ; Media Session pour l'écran verrouillé et les écouteurs. */

const $ = (s) => document.querySelector(s);
const LS = {
  get(k, d) { try { const v = localStorage.getItem("peage." + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("peage." + k, JSON.stringify(v)); } catch { /* stockage indisponible */ } },
};

// ------------------------------------------------------------------ base de morceaux
let _db = null;
function idb() {
  if (_db) return Promise.resolve(_db);
  return new Promise((res, rej) => {
    const r = indexedDB.open("peage-bande-son", 1);
    r.onupgradeneeded = () => {
      const s = r.result.createObjectStore("pistes", { keyPath: "id", autoIncrement: true });
      s.createIndex("amb", "amb");
    };
    r.onsuccess = () => { _db = r.result; res(_db); };
    r.onerror = () => rej(r.error);
  });
}
function req(mode, fn) {
  return idb().then((db) => new Promise((res, rej) => {
    const t = db.transaction("pistes", mode);
    const r = fn(t.objectStore("pistes"));
    t.oncomplete = () => res(r && "result" in r ? r.result : undefined);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  }));
}
const toutesPistes = () => req("readonly", (s) => s.getAll());
const unePiste = (id) => req("readonly", (s) => s.get(id));
async function ajouterPistes(amb, files) {
  const db = await idb();
  await new Promise((res, rej) => {
    const t = db.transaction("pistes", "readwrite");
    const s = t.objectStore("pistes");
    for (const f of files) s.add({ amb, nom: f.name, blob: f });
    t.oncomplete = res;
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  });
}
async function viderAmb(amb) {
  const db = await idb();
  await new Promise((res, rej) => {
    const t = db.transaction("pistes", "readwrite");
    const idx = t.objectStore("pistes").index("amb");
    const c = idx.openKeyCursor(IDBKeyRange.only(amb));
    c.onsuccess = () => { const cur = c.result; if (cur) { t.objectStore("pistes").delete(cur.primaryKey); cur.continue(); } };
    t.oncomplete = res;
    t.onerror = () => rej(t.error);
  });
}

// ------------------------------------------------------------------ état
const S = {
  data: null,
  cue: LS.get("cue", 0),
  vol: LS.get("vol", 0.8),
  fondu: LS.get("fondu", 4),
  alea: LS.get("alea", true),
  yt: LS.get("yt", {}),
  playing: false,
  pistes: {},          // amb -> [{id, nom}]
  files: {},           // amb -> {ordre:[id], pos}
  amb: null,           // ambiance qui sonne
  essai: null,         // ambiance jouée en essai (onglet Ambiances)
  el: [$("#a0"), $("#a1")],
  cur: 0,
  url: [null, null],
  info: [null, null],  // morceau de chaque lecteur
  enchaine: [false, false],
  importAmb: null,
  debloque: false,
};
const cues = () => S.data.reperes;
const ambDe = (k) => S.data.ambiances.find((a) => a.cle === k);
const chapDe = (n) => S.data.chapitres.find((c) => c.n === n);
const cueAmb = () => S.essai || cues()[S.cue].amb;

// ------------------------------------------------------------------ fondus
function fade(el, from, to, sec, done) {
  const id = (el._fade = (el._fade || 0) + 1);
  if (!sec || sec <= 0) { el.volume = to; if (done) done(); return; }
  const t0 = performance.now();
  el.volume = Math.max(0, Math.min(1, from));
  const step = () => {
    if (el._fade !== id) return;
    const k = Math.min(1, (performance.now() - t0) / (sec * 1000));
    el.volume = Math.max(0, Math.min(1, from + (to - from) * k));
    if (k < 1) setTimeout(step, 50); else if (done) done();
  };
  setTimeout(step, 50);
}

function melange(a) {
  const b = a.slice();
  for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; }
  return b;
}
function prochainePiste(amb) {
  const liste = S.pistes[amb] || [];
  if (!liste.length) return null;
  let f = S.files[amb];
  const ids = liste.map((p) => p.id);
  if (!f || f.ordre.length !== ids.length || f.pos >= f.ordre.length || !f.ordre.every((x) => ids.includes(x))) {
    const dernier = f && f.ordre[f.pos - 1];
    let ordre = S.alea ? melange(ids) : ids;
    if (ordre.length > 1 && ordre[0] === dernier) ordre.push(ordre.shift());
    f = S.files[amb] = { ordre, pos: 0 };
  }
  const id = f.ordre[f.pos++];
  return liste.find((p) => p.id === id);
}

// ------------------------------------------------------------------ lecture
let jeton = 0;
async function jouerAmb(amb, sec) {
  const moi = ++jeton;
  const p = prochainePiste(amb);
  const vieux = S.el[S.cur];
  if (!p) {
    S.el.forEach((e) => { if (!e.paused) fade(e, e.volume, 0, sec, () => e.pause()); });
    S.enchaine = [true, true];
    S.amb = amb;
    majPiste(null);
    majSecours();
    majMedia();
    return;
  }
  const ent = await unePiste(p.id);
  if (moi !== jeton || !ent) return;
  const libre = 1 - S.cur;
  const el = S.el[libre];
  el._fade = (el._fade || 0) + 1;
  el.pause();
  if (S.url[libre]) URL.revokeObjectURL(S.url[libre]);
  S.url[libre] = URL.createObjectURL(ent.blob);
  el.src = S.url[libre];
  el.volume = 0;
  S.info[libre] = { amb, id: p.id, nom: p.nom };
  S.enchaine[libre] = false;
  try {
    await el.play();
  } catch (e) {
    if (moi === jeton) { S.playing = false; majBoutons(); toast("Touche ▶ pour lancer la musique"); }
    return;
  }
  if (moi !== jeton) { el.pause(); return; }
  fade(el, 0, S.vol, sec);
  if (!vieux.paused) fade(vieux, vieux.volume, 0, sec, () => vieux.pause());
  S.cur = libre;
  S.amb = amb;
  majPiste(S.info[libre]);
  majSecours();
  majMedia();
}

function surTemps(i) {
  const el = S.el[i];
  if (i !== S.cur) return;
  if (el.duration && isFinite(el.duration)) {
    $("#barre").style.width = (100 * el.currentTime / el.duration).toFixed(1) + "%";
    const f = Math.min(3, S.fondu || 0);
    if (S.playing && !S.enchaine[i] && f > 0 && el.duration - el.currentTime < f && el.duration > 2 * f) {
      S.enchaine[i] = true;
      jouerAmb(cueAmb(), f);
    }
  }
}
function surFin(i) {
  if (i !== S.cur || S.enchaine[i] || !S.playing) return;
  S.enchaine[i] = true;
  jouerAmb(cueAmb(), 0);
}
S.el.forEach((el, i) => {
  el.addEventListener("timeupdate", () => surTemps(i));
  el.addEventListener("ended", () => surFin(i));
  el.addEventListener("error", () => { if (i === S.cur && S.playing) { S.enchaine[i] = true; jouerAmb(cueAmb(), 0); } });
});

function debloquer() {
  // à la première touche, on « réveille » les deux lecteurs pour pouvoir jouer ensuite écran éteint
  if (S.debloque) return;
  S.debloque = true;
  const n = 800, buf = new ArrayBuffer(44 + n), v = new DataView(buf);
  const w = (o, s) => [...s].forEach((c, k) => v.setUint8(o + k, c.charCodeAt(0)));
  w(0, "RIFF"); v.setUint32(4, 36 + n, true); w(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, 1, true); v.setUint32(24, 8000, true); v.setUint32(28, 8000, true); v.setUint16(32, 1, true);
  v.setUint16(34, 8, true); w(36, "data"); v.setUint32(40, n, true);
  for (let k = 0; k < n; k++) v.setUint8(44 + k, 128);
  const u = URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
  S.el.forEach((el) => { if (!el.src) { el.src = u; el.volume = 0; el.play().then(() => el.pause()).catch(() => {}); } });
}

async function basculer() {
  debloquer();
  if (S.playing) {
    S.playing = false;
    jeton++;
    S.el.forEach((e) => { if (!e.paused) fade(e, e.volume, 0, 0.6, () => e.pause()); });
  } else {
    S.playing = true;
    const el = S.el[S.cur];
    const info = S.info[S.cur];
    if (info && info.amb === cueAmb() && el.src && !el.ended && el.currentTime > 0) {
      try { await el.play(); fade(el, el.volume, S.vol, 0.8); } catch { S.playing = false; }
    } else {
      jouerAmb(cueAmb(), 1.5);
    }
  }
  majBoutons();
  majMedia();
}

function allerA(i) {
  debloquer();
  const n = cues().length;
  if (i >= n) { toast("C'est la fin du livre."); return; }
  if (i < 0) return;
  S.essai = null;
  S.cue = i;
  LS.set("cue", i);
  majAffichage();
  if (S.playing && cueAmb() !== S.amb) jouerAmb(cueAmb(), S.fondu);
  else { majSecours(); majMedia(); }
}
const suivant = () => allerA(S.cue + 1);
const precedent = () => allerA(S.cue - 1);

// ------------------------------------------------------------------ affichage
function nettoie(nom) {
  return nom.replace(/\.[a-z0-9]{2,4}$/i, "").replace(/^[\d\s._-]+/, "").replace(/[_]+/g, " ").trim() || nom;
}
function majAffichage() {
  const c = cues()[S.cue];
  $("#num").textContent = c.n;
  $("#amb").textContent = S.essai ? ambDe(S.essai).nom + " (essai)" : ambDe(c.amb).nom;
  $("#chap").textContent = chapDe(c.chap).titre;
  document.title = `♪ ${c.n} · ${ambDe(c.amb).nom}`;
}
function majPiste(info) {
  $("#piste").textContent = info ? nettoie(info.nom) : "—";
  $("#barre").style.width = "0%";
}
function majBoutons() {
  $("#ico-play").style.display = S.playing ? "none" : "";
  $("#ico-pause").style.display = S.playing ? "" : "none";
  $("#play").setAttribute("aria-label", S.playing ? "Pause" : "Lecture");
}
function majSecours() {
  const amb = cueAmb();
  const vide = !(S.pistes[amb] || []).length;
  const box = $("#secours");
  box.hidden = !vide;
  if (!vide) return;
  const nom = ambDe(amb).nom;
  const yt = S.yt[amb];
  $("#secours-txt").textContent = `Pas encore de morceaux pour « ${nom} ».` + (yt ? " Tu peux ouvrir ta playlist YouTube en attendant." : "");
  $("#btn-yt").hidden = !yt;
}
function majMedia() {
  if (!("mediaSession" in navigator)) return;
  const c = cues()[S.cue];
  const amb = ambDe(cueAmb());
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: `♪ ${c.n} · ${amb.nom}`,
      artist: chapDe(c.chap).titre,
      album: "Le Péage — Bande-son",
      artwork: [{ src: "icon-512.png", sizes: "512x512", type: "image/png" }, { src: "icon-192.png", sizes: "192x192", type: "image/png" }],
    });
    navigator.mediaSession.playbackState = S.playing ? "playing" : "paused";
  } catch { /* navigateur sans Media Session complet */ }
}
let _toast;
function toast(t) {
  let el = $(".toast");
  if (!el) { el = document.createElement("div"); el.className = "toast"; document.body.appendChild(el); }
  el.textContent = t;
  el.classList.add("vu");
  clearTimeout(_toast);
  _toast = setTimeout(() => el.classList.remove("vu"), 2600);
}

// ------------------------------------------------------------------ ambiances (onglet)
async function chargerPistes() {
  const toutes = await toutesPistes();
  S.pistes = {};
  for (const p of toutes) (S.pistes[p.amb] = S.pistes[p.amb] || []).push({ id: p.id, nom: p.nom });
  for (const k in S.pistes) S.pistes[k].sort((a, b) => a.nom.localeCompare(b.nom, "fr", { numeric: true }));
}
function rendreAmbiances() {
  const box = $("#liste-amb");
  box.innerHTML = "";
  for (const a of S.data.ambiances) {
    const n = (S.pistes[a.cle] || []).length;
    const d = document.createElement("div");
    d.className = "carte";
    const h = document.createElement("h3");
    h.textContent = a.nom;
    const sm = document.createElement("small");
    sm.textContent = n ? `${n} morceau${n > 1 ? "x" : ""}` : "vide";
    h.appendChild(sm);
    const desc = document.createElement("p"); desc.className = "desc"; desc.textContent = a.desc;
    const quoi = document.createElement("p"); quoi.className = "quoi"; quoi.textContent = a.quoi + " ";
    const lien = document.createElement("a");
    lien.href = "https://www.youtube.com/results?search_query=" + encodeURIComponent(a.recherche);
    lien.target = "_blank"; lien.rel = "noopener";
    lien.textContent = "Chercher sur YouTube";
    quoi.appendChild(lien);
    const url = document.createElement("input");
    url.type = "url"; url.placeholder = "Lien de ta playlist YouTube (secours)"; url.value = S.yt[a.cle] || "";
    url.addEventListener("change", () => {
      const v = url.value.trim();
      if (v && !/^https:\/\//i.test(v)) { toast("Le lien doit commencer par https://"); return; }
      if (v) S.yt[a.cle] = v; else delete S.yt[a.cle];
      LS.set("yt", S.yt); majSecours(); toast("Lien enregistré");
    });
    const ligne = document.createElement("div"); ligne.className = "ligne";
    const bAdd = document.createElement("button"); bAdd.className = "btn plein"; bAdd.textContent = "Ajouter des morceaux";
    bAdd.addEventListener("click", () => choisirFichiers(a.cle));
    const bTest = document.createElement("button"); bTest.className = "btn"; bTest.textContent = "Essayer";
    bTest.addEventListener("click", () => essayer(a.cle));
    ligne.append(bAdd, bTest);
    if (n) {
      const bVid = document.createElement("button"); bVid.className = "btn discret"; bVid.textContent = "Vider";
      bVid.addEventListener("click", async () => {
        if (!confirm(`Retirer les ${n} morceaux de « ${a.nom} » de l'appli ? (Tes fichiers d'origine ne sont pas touchés.)`)) return;
        await viderAmb(a.cle); await chargerPistes(); delete S.files[a.cle]; rendreAmbiances(); majSecours(); majStockage();
      });
      ligne.append(bVid);
    }
    d.append(h, desc, quoi, url, ligne);
    box.appendChild(d);
  }
}
function choisirFichiers(amb) {
  S.importAmb = amb;
  const inp = $("#fichiers");
  inp.value = "";
  inp.click();
}
$("#fichiers").addEventListener("change", async (e) => {
  const files = [...e.target.files].filter((f) => f.type.startsWith("audio/") || /\.(mp3|m4a|aac|ogg|opus|wav|flac|webm)$/i.test(f.name));
  if (!files.length || !S.importAmb) return;
  try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch { /* facultatif */ }
  try {
    await ajouterPistes(S.importAmb, files);
  } catch (err) {
    toast("Impossible d'enregistrer : mémoire du téléphone pleine ?");
    return;
  }
  await chargerPistes();
  delete S.files[S.importAmb];
  rendreAmbiances();
  majSecours();
  majStockage();
  toast(`${files.length} morceau${files.length > 1 ? "x" : ""} ajouté${files.length > 1 ? "s" : ""} à « ${ambDe(S.importAmb).nom} »`);
  if (S.playing && S.importAmb === cueAmb() && S.el[S.cur].paused) jouerAmb(cueAmb(), 1);
});
function essayer(amb) {
  debloquer();
  S.essai = amb;
  S.playing = true;
  majAffichage();
  majBoutons();
  jouerAmb(amb, Math.min(2, S.fondu));
  toast(`Essai : « ${ambDe(amb).nom} ». Suivant, Précédent ou un repère pour revenir au livre.`);
}
async function majStockage() {
  try {
    const e = await navigator.storage.estimate();
    const total = Object.values(S.pistes).reduce((s, l) => s + l.length, 0);
    $("#stockage").textContent = `${total} morceaux dans l'appli · ${Math.round((e.usage || 0) / 1e6)} Mo utilisés`;
  } catch { /* facultatif */ }
}

// ------------------------------------------------------------------ choix du repère
function ouvrirFeuille() {
  const g = $("#grille-chap");
  g.innerHTML = "";
  const courant = cues()[S.cue].chap;
  for (const c of S.data.chapitres) {
    const b = document.createElement("button");
    b.textContent = c.n === 0 ? "Prologue" : c.n === S.data.chapitres.length - 1 ? "Épilogue" : String(c.n);
    if (c.n === 0 || c.n === S.data.chapitres.length - 1) b.className = "large";
    if (c.n === courant) b.classList.add("ici");
    b.addEventListener("click", () => montrerReperes(c.n));
    g.appendChild(b);
  }
  montrerReperes(courant);
  $("#feuille").hidden = false;
}
function montrerReperes(n) {
  const r = $("#reperes-chap");
  r.innerHTML = "";
  const p = document.createElement("p");
  p.textContent = chapDe(n).titre + " — touche le numéro du ♪ où tu en es :";
  r.appendChild(p);
  cues().forEach((c, i) => {
    if (c.chap !== n) return;
    const b = document.createElement("button");
    b.textContent = "♪ " + c.n;
    if (i === S.cue) b.className = "ici";
    b.addEventListener("click", () => { $("#feuille").hidden = true; allerA(i); });
    r.appendChild(b);
  });
  document.querySelectorAll("#grille-chap button").forEach((b, k) => b.classList.toggle("ici", S.data.chapitres[k].n === n));
}

// ------------------------------------------------------------------ branchements
function onglet(id) {
  document.querySelectorAll(".vue").forEach((v) => v.classList.toggle("active", v.id === id));
  document.querySelectorAll(".onglets button").forEach((b) => b.classList.toggle("actif", b.dataset.vue === id));
  if (id === "v-amb") { rendreAmbiances(); majStockage(); }
  $("main").scrollTop = 0;
}

async function init() {
  S.data = await (await fetch("cues.json", { cache: "no-cache" })).json();
  if (S.cue >= cues().length) S.cue = 0;
  try { await chargerPistes(); } catch { toast("Stockage indisponible : ouvre l'appli hors navigation privée."); }
  $("#volume").value = S.vol;
  $("#fondu").value = S.fondu;
  $("#fondu-v").textContent = S.fondu;
  $("#alea").checked = S.alea;
  majAffichage();
  majBoutons();
  majSecours();
  majMedia();

  $("#next").addEventListener("click", suivant);
  $("#prev").addEventListener("click", precedent);
  $("#play").addEventListener("click", basculer);
  $("#num").addEventListener("click", ouvrirFeuille);
  $("#fermer").addEventListener("click", () => { $("#feuille").hidden = true; });
  $("#feuille").addEventListener("click", (e) => { if (e.target.id === "feuille") $("#feuille").hidden = true; });
  $("#btn-yt").addEventListener("click", () => { const u = S.yt[cueAmb()]; if (u) window.open(u, "_blank", "noopener"); });
  $("#btn-ajout").addEventListener("click", () => choisirFichiers(cueAmb()));
  $("#volume").addEventListener("input", (e) => {
    S.vol = +e.target.value; LS.set("vol", S.vol);
    const el = S.el[S.cur]; if (!el.paused) { el._fade = (el._fade || 0) + 1; el.volume = S.vol; }
  });
  $("#fondu").addEventListener("input", (e) => { S.fondu = +e.target.value; $("#fondu-v").textContent = S.fondu; LS.set("fondu", S.fondu); });
  $("#alea").addEventListener("change", (e) => { S.alea = e.target.checked; LS.set("alea", S.alea); S.files = {}; });
  document.querySelectorAll(".onglets button").forEach((b) => b.addEventListener("click", () => onglet(b.dataset.vue)));

  if ("mediaSession" in navigator) {
    const ms = navigator.mediaSession;
    const h = (a, f) => { try { ms.setActionHandler(a, f); } catch { /* action non gérée */ } };
    h("play", () => { if (!S.playing) basculer(); });
    h("pause", () => { if (S.playing) basculer(); });
    h("stop", () => { if (S.playing) basculer(); });
    h("nexttrack", suivant);
    h("previoustrack", precedent);
  }
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
}
init();
