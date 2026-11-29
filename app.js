"use strict";
/* Bande-son du Péage — appli du téléphone.
   Chaque ambiance joue soit des vidéos YouTube (lecteur intégré, affiché petit donc en basse qualité),
   soit des fichiers audio gardés sur le téléphone (IndexedDB, rien n'est envoyé).
   Media Session : écran verrouillé et touches des écouteurs. */

const $ = (s) => document.querySelector(s);
const LS = {
  get(k, d) { try { const v = localStorage.getItem("peage." + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("peage." + k, JSON.stringify(v)); } catch { /* stockage indisponible */ } },
};
function el(tag, cls, txt) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (txt != null) e.textContent = txt;
  return e;
}

// ------------------------------------------------------------------ base de morceaux (fichiers audio)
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
  reprise: LS.get("reprise", true),
  liens: {},           // amb -> [liens YouTube]
  playing: false,
  mode: null,          // ce qui sonne : "yt", "fichiers" ou rien
  pistes: {},          // amb -> [{id, nom}]
  files: {},           // files d'attente : amb (morceaux) et "yt:"+amb (vidéos)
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
// lecteur YouTube
const V = {
  p: null, etat: -1, vol: 0, fadeId: 0, enFondu: false, chargeA: 0,
  amb: null, lien: null, cle: null, brut: null,
  monter: null, nousPausons: false, erreurs: 0, relances: 0,
  dernier: LS.get("ytdernier", {}),  // amb -> dernier lien joué
  pos: LS.get("ytpos", {}),          // vidéo -> {t, d, i} : où elle s'est arrêtée
  mauvais: LS.get("ytmauvais", {}),  // lien -> raison (vidéo illisible hors de YouTube)
};
const cues = () => S.data.reperes;
const ambDe = (k) => S.data.ambiances.find((a) => a.cle === k);
const chapDe = (n) => S.data.chapitres.find((c) => c.n === n);
const cueAmb = () => S.essai || cues()[S.cue].amb;
const aLiens = (amb) => (S.liens[amb] || []).length > 0;
const aFichiers = (amb) => (S.pistes[amb] || []).length > 0;

// ------------------------------------------------------------------ outils
function fade(e, from, to, sec, done) {
  const id = (e._fade = (e._fade || 0) + 1);
  if (!sec || sec <= 0) { e.volume = to; if (done) done(); return; }
  const t0 = performance.now();
  e.volume = Math.max(0, Math.min(1, from));
  const step = () => {
    if (e._fade !== id) return;
    const k = Math.min(1, (performance.now() - t0) / (sec * 1000));
    e.volume = Math.max(0, Math.min(1, from + (to - from) * k));
    if (k < 1) setTimeout(step, 50); else if (done) done();
  };
  setTimeout(step, 50);
}
function melange(a) {
  const b = a.slice();
  for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; }
  return b;
}
function prochainDans(cle, ids) {
  if (!ids.length) return null;
  let f = S.files[cle];
  if (!f || f.ordre.length !== ids.length || f.pos >= f.ordre.length || !f.ordre.every((x) => ids.includes(x))) {
    const dernier = f && f.ordre[f.pos - 1];
    const ordre = S.alea ? melange(ids) : ids.slice();
    if (ordre.length > 1 && ordre[0] === dernier) ordre.push(ordre.shift());
    f = S.files[cle] = { ordre, pos: 0 };
  }
  return f.ordre[f.pos++];
}
function prochainePiste(amb) {
  const liste = S.pistes[amb] || [];
  const id = prochainDans(amb, liste.map((p) => p.id));
  return id == null ? null : liste.find((p) => p.id === id);
}
function wavSilence(n) {
  const buf = new ArrayBuffer(44 + n), v = new DataView(buf);
  const w = (o, s) => [...s].forEach((c, k) => v.setUint8(o + k, c.charCodeAt(0)));
  w(0, "RIFF"); v.setUint32(4, 36 + n, true); w(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, 1, true); v.setUint32(24, 8000, true); v.setUint32(28, 8000, true); v.setUint16(32, 1, true);
  v.setUint16(34, 8, true); w(36, "data"); v.setUint32(40, n, true);
  for (let k = 0; k < n; k++) v.setUint8(44 + k, 128);
  return URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
}
// Un silence qui tourne en boucle dans la page pendant que YouTube joue :
// l'écran verrouillé et les écouteurs parlent alors à l'appli (Suivant), pas à la vidéo.
let _sil = null;
function silence(on) {
  try {
    if (on) {
      if (!_sil) { _sil = new Audio(wavSilence(80000)); _sil.loop = true; }
      _sil.play().catch(() => {});
    } else if (_sil) _sil.pause();
  } catch { /* facultatif */ }
}

// ------------------------------------------------------------------ liens YouTube
function tempsEnSec(t) {
  if (!t) return 0;
  if (/^\d+$/.test(t)) return +t;
  const m = String(t).match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  return m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : 0;
}
function analyseLien(txt) {
  const s = (txt || "").trim();
  if (!s) return null;
  if (/^[\w-]{11}$/.test(s)) return { v: s, t: 0 };
  let u;
  try { u = new URL(/^https?:\/\//i.test(s) ? s : "https://" + s); } catch { return null; }
  const h = u.hostname.toLowerCase().replace(/^(www|m|music)\./, "");
  let v = null;
  if (h === "youtu.be") v = u.pathname.split("/")[1];
  else if (h === "youtube.com" || h === "youtube-nocookie.com") {
    v = u.searchParams.get("v");
    const m = u.pathname.match(/^\/(shorts|embed|live|v)\/([\w-]{11})/);
    if (!v && m) v = m[2];
  } else return null;
  if (v && /^[\w-]{11}$/.test(v)) return { v, t: tempsEnSec(u.searchParams.get("t") || u.searchParams.get("start")) };
  const list = u.searchParams.get("list");
  if (list && /^[\w-]{10,}$/.test(list)) return { list };
  return null;
}
const normaliser = (l) => (l.v ? "https://youtu.be/" + l.v + (l.t ? "?t=" + l.t : "") : "https://www.youtube.com/playlist?list=" + l.list);
const cleLien = (l) => (l.v ? l.v : "list:" + l.list);
function depart(lien, cle) {
  const p = S.reprise ? V.pos[cle] : null;
  if (p && p.t > 5 && (!p.d || p.t < p.d - 15)) return { t: p.t, i: p.i || 0 };
  return { t: lien.t || 0, i: (p && p.i) || 0 };
}

function setVolYT(v) {
  V.vol = Math.max(0, Math.min(1, v));
  try { V.p.setVolume(Math.round(V.vol * 100)); } catch { /* lecteur pas prêt */ }
}
function fadeYT(from, to, sec, done) {
  const id = ++V.fadeId;
  if (!sec || sec <= 0) { V.enFondu = false; setVolYT(to); if (done) done(); return; }
  V.enFondu = true;
  const t0 = performance.now();
  const step = () => {
    if (V.fadeId !== id) return;
    const k = Math.min(1, (performance.now() - t0) / (sec * 1000));
    setVolYT(from + (to - from) * k);
    if (k < 1) setTimeout(step, 80); else { V.enFondu = false; if (done) done(); }
  };
  step();
}

let _yt = null;
function ytPret() {
  if (_yt) return _yt;
  _yt = new Promise((res, rej) => {
    const creer = () => {
      V.p = new YT.Player("yt-lecteur", {
        host: "https://www.youtube.com",
        width: "356",
        height: "200",
        playerVars: { playsinline: 1, rel: 0, iv_load_policy: 3, origin: location.origin },
        events: { onReady: () => res(V.p), onStateChange: surEtatYT, onError: surErreurYT },
      });
    };
    if (window.YT && window.YT.Player) { creer(); return; }
    window.onYouTubeIframeAPIReady = creer;
    const s = document.createElement("script");
    s.src = "https://www.youtube.com/iframe_api";
    s.onerror = () => { _yt = null; s.remove(); rej(new Error("réseau")); };
    document.head.appendChild(s);
  });
  return _yt;
}
function titreVideo() {
  try { return (V.p.getVideoData() || {}).title || ""; } catch { return ""; }
}
function montrerVideo(on) {
  $("#video").hidden = !on;
  document.body.classList.toggle("yt", on);
}

function surEtatYT(e) {
  V.etat = e.data;
  if (e.data === 1) {                       // ça joue
    V.erreurs = 0;
    if (V.brut && V.mauvais[V.brut]) { delete V.mauvais[V.brut]; LS.set("ytmauvais", V.mauvais); }
    try { if (V.p.isMuted()) V.p.unMute(); } catch { /* rien */ }
    if (S.mode !== "yt") { V.nousPausons = true; V.p.pauseVideo(); return; }
    if (!S.playing) { S.playing = true; silence(true); majBoutons(); majMedia(); }  // lancé depuis la vidéo
    const s = V.monter !== null ? V.monter : 0.8;
    V.monter = null;
    if (!V.enFondu && Math.abs(V.vol - S.vol) > 0.01) fadeYT(V.vol, S.vol, s);
    majPiste(titreVideo() || "Vidéo YouTube");
  } else if (e.data === 2) {                // en pause
    if (V.nousPausons) { V.nousPausons = false; return; }
    if (!S.playing || S.mode !== "yt") return;
    if (performance.now() - V.chargeA < 2500) return;  // YouTube met l'ancienne vidéo en pause en chargeant la nouvelle
    if (document.hidden) {
      // écran éteint : si YouTube se met en pause tout seul, on relance
      if (V.relances < 5) { V.relances++; setTimeout(() => { if (S.playing && S.mode === "yt" && V.etat === 2) V.p.playVideo(); }, 500); }
      return;
    }
    S.playing = false; silence(false); majBoutons(); majMedia();  // mis en pause depuis la vidéo
  } else if (e.data === 0) {                // fini
    if (!S.playing || S.mode !== "yt") return;
    if (V.lien && V.lien.list) {
      try { const l = V.p.getPlaylist(); if (l && V.p.getPlaylistIndex() < l.length - 1) return; } catch { /* rien */ }
    }
    if (V.cle) { delete V.pos[V.cle]; LS.set("ytpos", V.pos); }
    jouerAmb(cueAmb(), 0, true);
  }
}
function surErreurYT(e) {
  const code = e && e.data;
  const raison = code === 101 || code === 150 || code === 100 ? "vidéo bloquée hors de YouTube, privée ou supprimée"
    : code === 5 ? "lecture impossible dans ce navigateur" : "lien invalide";
  if (V.brut) { V.mauvais[V.brut] = raison; LS.set("ytmauvais", V.mauvais); }
  const amb = V.amb || cueAmb();
  const nom = ambDe(amb).nom;
  V.erreurs++;
  if (S.playing && S.mode === "yt" && V.erreurs < (S.liens[amb] || []).length) {
    toast(`Une vidéo de « ${nom} » ne se lit pas ici (${raison}). Je passe à la suivante.`);
    jouerAmb(cueAmb(), 0, true);
  } else {
    majPiste("Vidéo impossible à lire ici");
    toast(`« ${nom} » : ${raison}. Mets un autre lien dans l'onglet Ambiances.`);
  }
}

// ------------------------------------------------------------------ lecture
let jeton = 0;
function jouerAmb(amb, sec, suite) {
  const moi = ++jeton;
  if (aLiens(amb)) {
    couperFichiers(sec);
    S.mode = "yt";
    return jouerYT(amb, sec, suite, moi);
  }
  S.mode = aFichiers(amb) ? "fichiers" : null;
  couperYT(sec);
  montrerVideo(false);
  return jouerFichiers(amb, sec, moi);
}

function couperFichiers(sec) {
  S.el.forEach((e, i) => { S.enchaine[i] = true; if (!e.paused) fade(e, e.volume, 0, sec, () => e.pause()); });
}
function couperYT(sec) {
  silence(false);
  if (!V.p || !(V.etat === 1 || V.etat === 3)) return;
  fadeYT(V.vol, 0, sec, () => {
    if (S.mode !== "yt" || !S.playing) {
      if (V.etat === 1 || V.etat === 3) V.nousPausons = true;
      try { V.p.pauseVideo(); } catch { /* rien */ }
    }
  });
}

async function jouerYT(amb, sec, suite, moi) {
  const liens = S.liens[amb];
  const brut = !suite && S.reprise && liens.includes(V.dernier[amb]) ? V.dernier[amb] : prochainDans("yt:" + amb, liens);
  const lien = analyseLien(brut);
  S.amb = amb;
  montrerVideo(true);
  majSecours();
  majMedia();
  let p;
  try { p = await ytPret(); } catch {
    if (moi === jeton) { majPiste("YouTube ne répond pas"); toast("Pas d'Internet ? YouTube ne répond pas."); }
    return;
  }
  if (moi !== jeton) return;
  const sonne = V.etat === 1 || V.etat === 3;
  fadeYT(V.vol, 0, sonne ? sec / 2 : 0, () => {
    if (moi !== jeton) return;
    V.dernier[amb] = brut;
    LS.set("ytdernier", V.dernier);
    V.amb = amb; V.lien = lien; V.brut = brut; V.cle = cleLien(lien);
    V.monter = sonne ? sec / 2 : Math.min(1.5, sec || 0);
    V.relances = 0;
    setVolYT(0);
    const d = depart(lien, V.cle);
    majPiste("Chargement…");
    V.chargeA = performance.now();
    if (lien.v) p.loadVideoById({ videoId: lien.v, startSeconds: d.t });
    else p.loadPlaylist({ list: lien.list, listType: "playlist", index: d.i, startSeconds: d.t });
    if (S.playing) silence(true);
  });
}

async function jouerFichiers(amb, sec, moi) {
  const p = prochainePiste(amb);
  const vieux = S.el[S.cur];
  S.amb = amb;
  if (!p) {
    couperFichiers(sec);
    majPiste(null);
    majSecours();
    majMedia();
    return;
  }
  const ent = await unePiste(p.id);
  if (moi !== jeton || !ent) return;
  const libre = 1 - S.cur;
  const e = S.el[libre];
  e._fade = (e._fade || 0) + 1;
  e.pause();
  if (S.url[libre]) URL.revokeObjectURL(S.url[libre]);
  S.url[libre] = URL.createObjectURL(ent.blob);
  e.src = S.url[libre];
  e.volume = 0;
  S.info[libre] = { amb, id: p.id, nom: p.nom };
  S.enchaine[libre] = false;
  try {
    await e.play();
  } catch {
    if (moi === jeton) { S.playing = false; majBoutons(); toast("Touche ▶ pour lancer la musique"); }
    return;
  }
  if (moi !== jeton) { e.pause(); return; }
  fade(e, 0, S.vol, sec);
  if (!vieux.paused) fade(vieux, vieux.volume, 0, sec, () => vieux.pause());
  S.cur = libre;
  majPiste(nettoie(p.nom));
  majSecours();
  majMedia();
}

function surTemps(i) {
  const e = S.el[i];
  if (i !== S.cur || S.mode !== "fichiers") return;
  if (e.duration && isFinite(e.duration)) {
    $("#barre").style.width = (100 * e.currentTime / e.duration).toFixed(1) + "%";
    const f = Math.min(3, S.fondu || 0);
    if (S.playing && !S.enchaine[i] && f > 0 && e.duration - e.currentTime < f && e.duration > 2 * f) {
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
S.el.forEach((e, i) => {
  e.addEventListener("timeupdate", () => surTemps(i));
  e.addEventListener("ended", () => surFin(i));
  e.addEventListener("error", () => { if (i === S.cur && S.playing && !S.enchaine[i]) { S.enchaine[i] = true; jouerAmb(cueAmb(), 0); } });
});

// progression de la vidéo + mémoire de l'endroit où elle s'arrête
let _tic = 0;
setInterval(() => {
  if (S.mode !== "yt" || !V.p || V.etat !== 1) return;
  let t = 0, d = 0;
  try { t = V.p.getCurrentTime(); d = V.p.getDuration(); } catch { return; }
  if (d > 0) $("#barre").style.width = (100 * t / d).toFixed(1) + "%";
  if (++_tic % 3 === 0 && V.cle) {
    const p = { t: Math.floor(t), d: Math.floor(d) };
    if (V.lien && V.lien.list) { try { p.i = V.p.getPlaylistIndex(); } catch { /* rien */ } }
    V.pos[V.cle] = p;
    LS.set("ytpos", V.pos);
  }
}, 1000);

function debloquer() {
  // à la première touche, on « réveille » les lecteurs audio pour pouvoir jouer ensuite écran éteint
  if (S.debloque) return;
  S.debloque = true;
  const u = wavSilence(800);
  S.el.forEach((e) => { if (!e.src) { e.src = u; e.volume = 0; e.play().then(() => e.pause()).catch(() => {}); } });
}

async function basculer() {
  debloquer();
  if (S.playing) {
    S.playing = false;
    jeton++;
    S.el.forEach((e) => { if (!e.paused) fade(e, e.volume, 0, 0.6, () => e.pause()); });
    if (V.p && (V.etat === 1 || V.etat === 3)) {
      fadeYT(V.vol, 0, 0.6, () => {
        if (S.playing) return;
        if (V.etat === 1 || V.etat === 3) V.nousPausons = true;
        try { V.p.pauseVideo(); } catch { /* rien */ }
      });
    }
    silence(false);
  } else {
    S.playing = true;
    const amb = cueAmb();
    const e = S.el[S.cur];
    const info = S.info[S.cur];
    if (S.mode === "yt" && V.p && V.amb === amb && aLiens(amb) && V.etat === 2) {
      V.monter = 0.8;
      silence(true);
      try { V.p.playVideo(); } catch { jouerAmb(amb, 1.5); }
    } else if (S.mode === "fichiers" && !aLiens(amb) && info && info.amb === amb && e.src && !e.ended && e.currentTime > 0) {
      try { await e.play(); fade(e, e.volume, S.vol, 0.8); } catch { S.playing = false; }
    } else {
      jouerAmb(amb, 1.5);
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
  const etaitEssai = S.essai;
  S.essai = null;
  S.cue = i;
  LS.set("cue", i);
  majAffichage();
  if (S.playing && (cueAmb() !== S.amb || etaitEssai)) jouerAmb(cueAmb(), S.fondu);
  else { majSecours(); majMedia(); }
  if ($("#v-hist").classList.contains("active")) rendreHistoire();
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
function majPiste(texte) {
  $("#piste").textContent = texte || "—";
  $("#barre").style.width = "0%";
}
function majBoutons() {
  $("#ico-play").style.display = S.playing ? "none" : "";
  $("#ico-pause").style.display = S.playing ? "" : "none";
  $("#play").setAttribute("aria-label", S.playing ? "Pause" : "Lecture");
}
function majSecours() {
  const amb = cueAmb();
  const vide = !aLiens(amb) && !aFichiers(amb);
  $("#secours").hidden = !vide;
  if (vide) $("#secours-txt").textContent = `Pas encore de musique pour « ${ambDe(amb).nom} ».`;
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
  let e = $(".toast");
  if (!e) { e = el("div", "toast"); document.body.appendChild(e); }
  e.textContent = t;
  e.classList.add("vu");
  clearTimeout(_toast);
  _toast = setTimeout(() => e.classList.remove("vu"), 3200);
}

// ------------------------------------------------------------------ histoire (se repérer)
function rendreHistoire() {
  const c = cues()[S.cue];
  $("#ou").textContent = `Tu es au ♪ ${c.n} · ${chapDe(c.chap).titre}`;
  $("#saut-n").max = cues().length;
  const box = $("#sommaire");
  box.innerHTML = "";
  let ici = null;
  for (const ch of S.data.chapitres) {
    const siens = [];
    cues().forEach((x, i) => { if (x.chap === ch.n) siens.push(i); });
    if (!siens.length) continue;
    const d = el("div", "ch");
    if (ch.n === c.chap) { d.classList.add("ici"); ici = d; } else if (ch.n < c.chap) d.classList.add("lu");
    const t = el("button", "ch-titre", ch.titre);
    t.addEventListener("click", () => sauter(siens[0]));
    const chips = el("div", "chips");
    for (const i of siens) {
      const b = el("button", "chip", "♪ " + cues()[i].n);
      if (i === S.cue) b.classList.add("ici");
      if (i <= S.cue) b.appendChild(el("small", "", ambDe(cues()[i].amb).nom));  // jamais l'ambiance d'un repère à venir
      b.addEventListener("click", () => sauter(i));
      chips.appendChild(b);
    }
    d.append(t, chips);
    box.appendChild(d);
  }
  if (ici) requestAnimationFrame(() => ici.scrollIntoView({ block: "center" }));
}
function sauter(i) {
  allerA(i);
  onglet("v-ecoute");
  toast(`Te voilà au ♪ ${cues()[i].n}`);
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
    const liens = S.liens[a.cle] || [];
    const nv = liens.length, nf = (S.pistes[a.cle] || []).length;
    const d = el("div", "carte");
    d.id = "carte-" + a.cle;
    const h = el("h3", "", a.nom);
    const compte = [];
    if (nv) compte.push(`${nv} vidéo${nv > 1 ? "s" : ""}`);
    if (nf) compte.push(`${nf} morceau${nf > 1 ? "x" : ""}`);
    h.appendChild(el("small", "", compte.join(" · ") || "vide"));
    const quoi = el("p", "quoi", a.quoi + " ");
    const cherche = el("a", "", "Chercher sur YouTube");
    cherche.href = "https://www.youtube.com/results?search_query=" + encodeURIComponent(a.recherche);
    cherche.target = "_blank";
    cherche.rel = "noopener";
    quoi.appendChild(cherche);
    const ta = document.createElement("textarea");
    ta.id = "liens-" + a.cle;
    ta.rows = Math.max(2, nv + 1);
    ta.placeholder = "Colle ici tes liens YouTube, un par ligne";
    ta.value = liens.join("\n");
    ta.spellcheck = false;
    ta.setAttribute("autocapitalize", "off");
    ta.setAttribute("autocomplete", "off");
    ta.addEventListener("change", () => enregistrerLiens(a.cle, ta.value));
    const lab = el("label", "lab", "Tes liens YouTube");
    lab.htmlFor = ta.id;
    d.append(h, el("p", "desc", a.desc), quoi, lab, ta);
    const ko = liens.filter((u) => V.mauvais[u]);
    if (ko.length) {
      const ul = el("ul", "ko");
      for (const u of ko) ul.appendChild(el("li", "", `⚠ ${u.replace(/^https:\/\/(www\.)?/, "")} : ${V.mauvais[u]}. Mets-en une autre.`));
      d.appendChild(ul);
    }
    const ligne = el("div", "ligne");
    const bTest = el("button", "btn plein", "Essayer");
    bTest.addEventListener("click", () => essayer(a.cle));
    const bAdd = el("button", "btn discret", "Ajouter des fichiers audio");
    bAdd.addEventListener("click", () => choisirFichiers(a.cle));
    ligne.append(bTest, bAdd);
    if (nf) {
      const bVid = el("button", "btn discret", "Retirer les fichiers");
      bVid.addEventListener("click", async () => {
        if (!confirm(`Retirer les ${nf} morceaux de « ${a.nom} » de l'appli ? (Tes fichiers d'origine ne sont pas touchés.)`)) return;
        await viderAmb(a.cle); await chargerPistes(); delete S.files[a.cle]; rendreAmbiances(); majSecours(); majStockage();
      });
      ligne.append(bVid);
    }
    d.appendChild(ligne);
    box.appendChild(d);
  }
}
function enregistrerLiens(amb, txt) {
  const ok = [], ko = [];
  for (const mot of txt.split(/[\s,;]+/)) {
    if (!mot) continue;
    const l = analyseLien(mot);
    if (!l) { ko.push(mot); continue; }
    const u = normaliser(l);
    if (!ok.includes(u)) ok.push(u);
  }
  if (ok.length) S.liens[amb] = ok; else delete S.liens[amb];
  LS.set("liens", S.liens);
  delete S.files["yt:" + amb];
  const tous = Object.values(S.liens).flat();
  for (const u of Object.keys(V.mauvais)) if (!tous.includes(u)) delete V.mauvais[u];
  LS.set("ytmauvais", V.mauvais);
  rendreAmbiances();
  majSecours();
  const nom = ambDe(amb).nom;
  if (ko.length) toast(`${ko.length} lien${ko.length > 1 ? "s" : ""} pas reconnu${ko.length > 1 ? "s" : ""} : il faut des liens YouTube.`);
  else toast(ok.length ? `${ok.length} vidéo${ok.length > 1 ? "s" : ""} pour « ${nom} »` : `Plus de vidéo pour « ${nom} »`);
  if (S.playing && amb === cueAmb() && (S.mode !== "yt" || !ok.includes(V.dernier[amb]))) jouerAmb(amb, 1);
}
function allerCarte(amb) {
  onglet("v-amb");
  const c = document.getElementById("carte-" + amb);
  if (!c) return;
  c.scrollIntoView({ block: "start" });
  const t = c.querySelector("textarea");
  if (t) t.focus({ preventScroll: true });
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
  } catch {
    toast("Impossible d'enregistrer : mémoire du téléphone pleine ?");
    return;
  }
  await chargerPistes();
  delete S.files[S.importAmb];
  rendreAmbiances();
  majSecours();
  majStockage();
  toast(`${files.length} morceau${files.length > 1 ? "x" : ""} ajouté${files.length > 1 ? "s" : ""} à « ${ambDe(S.importAmb).nom} »`);
  if (S.playing && S.importAmb === cueAmb() && S.mode === null) jouerAmb(cueAmb(), 1);
});
function essayer(amb) {
  if (!aLiens(amb) && !aFichiers(amb)) { toast("Colle d'abord un lien YouTube dans cette ambiance."); return; }
  debloquer();
  S.essai = amb;
  S.playing = true;
  majAffichage();
  majBoutons();
  onglet("v-ecoute");
  jouerAmb(amb, Math.min(2, S.fondu));
  toast(`Essai de « ${ambDe(amb).nom} ». Suivant ou Précédent pour revenir au livre.`);
}
async function majStockage() {
  try {
    const e = await navigator.storage.estimate();
    const nv = Object.values(S.liens).flat().length;
    const nf = Object.values(S.pistes).reduce((s, l) => s + l.length, 0);
    $("#stockage").textContent = `${nv} vidéo${nv > 1 ? "s" : ""} · ${nf} fichier${nf > 1 ? "s" : ""} audio (${Math.round((e.usage || 0) / 1e6)} Mo)`;
  } catch { /* facultatif */ }
}

// ------------------------------------------------------------------ branchements
function onglet(id) {
  document.querySelectorAll(".vue").forEach((v) => v.classList.toggle("active", v.id === id));
  document.querySelectorAll(".onglets button").forEach((b) => b.classList.toggle("actif", b.dataset.vue === id));
  $("main").scrollTop = 0;
  if (id === "v-amb") { rendreAmbiances(); majStockage(); }
  if (id === "v-hist") rendreHistoire();
}

async function init() {
  S.data = await (await fetch("cues.json", { cache: "no-cache" })).json();
  if (S.cue >= cues().length) S.cue = 0;
  S.liens = LS.get("liens", null);
  if (!S.liens) {
    // ancienne version : un seul lien « de secours » par ambiance
    S.liens = {};
    for (const [k, u] of Object.entries(LS.get("yt", {}))) { const l = analyseLien(u); if (l) S.liens[k] = [normaliser(l)]; }
    LS.set("liens", S.liens);
  }
  try { await chargerPistes(); } catch { toast("Stockage indisponible : ouvre l'appli hors navigation privée."); }
  $("#volume").value = S.vol;
  $("#fondu").value = S.fondu;
  $("#fondu-v").textContent = S.fondu;
  $("#alea").checked = S.alea;
  $("#reprise").checked = S.reprise;
  majAffichage();
  majBoutons();
  majSecours();
  majMedia();

  $("#next").addEventListener("click", suivant);
  $("#prev").addEventListener("click", precedent);
  $("#play").addEventListener("click", basculer);
  $("#num").addEventListener("click", () => onglet("v-hist"));
  $("#chap").addEventListener("click", () => onglet("v-hist"));
  $("#btn-ajout").addEventListener("click", () => allerCarte(cueAmb()));
  $("#volume").addEventListener("input", (e) => {
    S.vol = +e.target.value; LS.set("vol", S.vol);
    const a = S.el[S.cur]; if (S.mode === "fichiers" && !a.paused) { a._fade = (a._fade || 0) + 1; a.volume = S.vol; }
    if (S.mode === "yt" && V.p && !V.enFondu && (V.etat === 1 || V.etat === 3)) setVolYT(S.vol);
  });
  $("#fondu").addEventListener("input", (e) => { S.fondu = +e.target.value; $("#fondu-v").textContent = S.fondu; LS.set("fondu", S.fondu); });
  $("#alea").addEventListener("change", (e) => { S.alea = e.target.checked; LS.set("alea", S.alea); S.files = {}; });
  $("#reprise").addEventListener("change", (e) => { S.reprise = e.target.checked; LS.set("reprise", S.reprise); });
  $("#saut").addEventListener("submit", (e) => {
    e.preventDefault();
    const inp = $("#saut-n");
    const n = parseInt(inp.value, 10);
    const i = cues().findIndex((c) => c.n === n);
    if (i < 0) { toast(`Le livre va du ♪ 1 au ♪ ${cues().length}.`); return; }
    inp.value = "";
    inp.blur();
    sauter(i);
  });
  document.querySelectorAll(".onglets button").forEach((b) => b.addEventListener("click", () => onglet(b.dataset.vue)));
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    V.relances = 0;
    // écran rallumé : si YouTube s'était arrêté tout seul, on repart
    if (S.playing && S.mode === "yt" && V.p && V.etat === 2) { V.monter = 0.6; try { V.p.playVideo(); } catch { /* rien */ } }
  });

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
