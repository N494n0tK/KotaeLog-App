/* ============================================================
   コタエログ (KotaeLog) — 端末どうしで学習記録をそろえる
   ------------------------------------------------------------
   学習記録（進み具合・チェック・解答の履歴）を、GitHub の非公開（secret）Gist に
   1つの JSON として置き、スマホやパソコンなど同じトークンを入れた端末どうしでそろえる。
   トークンには Account permissions の「Gists: Read and write」が要る。

   まとめ方（どちらの端末で答えた記録も消さない）：
   - 解答の履歴：両方を合わせて重複を除き、古い順に並べる（最新 8000 件まで）
   - 進み具合：問題ごとに、あとで更新した方（t が新しい方）を使う
   - リセット：教科ごと（"*" は全教科）にリセットした時刻を持ち、それより前の記録は除く
   - 1枚戻るで取り消した解答：ID を持っておき、ほかの端末から戻ってこないようにする
   ============================================================ */
(() => {
  "use strict";

  const API = "https://api.github.com";
  const FILE = "kotaelog-records.json";
  const DESCRIPTION = "コタエログの学習記録（端末どうしの同期用。消さないでください）";
  const MAX_DROPPED = 500;

  const fail = (status, message) => Object.assign(new Error(message), { status });
  const num = (v) => (Number.isFinite(v) ? v : 0);
  const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);

  // 解答1件の ID（同じ解答が両方の端末にあっても1件にまとめるため）
  const idOf = (e) => `${e.t}|${e.s}|${e.w}|${e.ok}|${e.m}`;

  // 学習記録の形を整える（壊れたところは捨てる）
  function clean(r) {
    r = isObj(r) ? r : {};
    return {
      progress: isObj(r.progress) ? r.progress : {},
      log: Array.isArray(r.log) ? r.log.filter((e) => isObj(e) && Number.isFinite(e.t) && e.s != null && e.w != null) : [],
      resets: isObj(r.resets) ? r.resets : {},
      dropped: Array.isArray(r.dropped) ? r.dropped.filter((x) => typeof x === "string") : [],
    };
  }

  // 2つの学習記録を1つにまとめる。local の解答のオブジェクトはそのまま使う（1枚戻るで照合するため）
  function merge(local, remote, maxLog = 8000) {
    const a = clean(local), b = clean(remote);
    const resets = {};
    for (const r of [a.resets, b.resets]) {
      for (const [k, v] of Object.entries(r)) if (Number.isFinite(v)) resets[k] = Math.max(resets[k] || 0, v);
    }
    const resetAt = (sid) => Math.max(resets["*"] || 0, resets[sid] || 0);

    // 取り消した解答の ID は、新しいものから決まった数だけ持つ（ID の先頭は解答した時刻）
    const dropped = [...new Set([...a.dropped, ...b.dropped])]
      .sort((x, y) => parseInt(y, 10) - parseInt(x, 10))
      .slice(0, MAX_DROPPED);
    const droppedSet = new Set(dropped);

    const byId = new Map();
    for (const e of [...a.log, ...b.log]) {
      const id = idOf(e);
      if (byId.has(id) || droppedSet.has(id) || e.t <= resetAt(String(e.s))) continue;
      byId.set(id, e);
    }
    const log = [...byId.values()].sort((x, y) => x.t - y.t).slice(-maxLog);

    const progress = {};
    for (const sid of new Set([...Object.keys(a.progress), ...Object.keys(b.progress)])) {
      const pa = isObj(a.progress[sid]) ? a.progress[sid] : {};
      const pb = isObj(b.progress[sid]) ? b.progress[sid] : {};
      const reset = resetAt(sid);
      const out = {};
      for (const key of new Set([...Object.keys(pa), ...Object.keys(pb)])) {
        const x = isObj(pa[key]) ? pa[key] : null;
        const y = isObj(pb[key]) ? pb[key] : null;
        const pick = !y ? x : !x ? y : num(y.t) > num(x.t) ? y : x;
        if (!pick || (reset && num(pick.t) <= reset)) continue;
        out[key] = pick;
      }
      if (Object.keys(out).length) progress[sid] = out;
    }
    return { progress, log, resets, dropped };
  }

  // 中身が同じかどうかを比べるための文字列（キーの順番に左右されない）
  const stable = (v) => Array.isArray(v) ? `[${v.map(stable).join(",")}]`
    : isObj(v) ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`
    : JSON.stringify(v ?? null);
  function signature(r) {
    const c = clean(r);
    return stable({ progress: c.progress, log: c.log, resets: c.resets, dropped: [...c.dropped].sort() });
  }

  // ファイル（Gist・書き出し）の中身
  function pack(r) {
    const c = clean(r);
    return { app: "kotaelog", version: 1, savedAt: Date.now(), ...c };
  }
  function unpack(data) {
    if (!isObj(data) || data.app !== "kotaelog") throw fail(-1, "コタエログの学習記録のファイルではありません。");
    return clean(data);
  }

  // ---------- GitHub API ----------
  async function call(path, token, { method = "GET", body, signal, missingOk = false } = {}) {
    let res;
    try {
      res = await fetch(API + path, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        cache: "no-store",
        signal,
      });
    } catch (_) {
      throw fail(0, "通信できませんでした。電波の届くところでもう一度試してください。");
    }
    if (missingOk && res.status === 404) return null;
    if (res.status === 401) throw fail(401, "トークンが正しくないか、期限が切れています。");
    if (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0") {
      throw fail(429, "GitHub への問い合わせが多すぎます。少し時間をおいてから試してください。");
    }
    if (res.status === 403 || res.status === 404) {
      throw fail(res.status, "トークンに Gists の権限がありません。トークンの設定で、Account permissions の Gists を「Read and write」にしてください。");
    }
    if (!res.ok) throw fail(res.status, `同期に失敗しました（${res.status}）。`);
    return res.status === 204 ? null : res.json();
  }

  // 同期用の Gist を探す。複数あるとき（2台で同時に始めたときなど）は、いちばん古いものを使う
  async function findGist(token, signal) {
    const hits = [];
    for (let page = 1; page <= 10; page++) {
      const list = await call(`/gists?per_page=100&page=${page}`, token, { signal });
      if (!Array.isArray(list)) break;
      hits.push(...list.filter((g) => g && g.files && g.files[FILE]));
      if (list.length < 100) break;
    }
    hits.sort((x, y) => String(x.created_at).localeCompare(String(y.created_at)));
    return hits[0]?.id || "";
  }

  // Gist の学習記録を読む。Gist が消えていたら null
  async function readGist(id, token, signal) {
    const gist = await call(`/gists/${encodeURIComponent(id)}`, token, { signal, missingOk: true });
    if (!gist) return null;
    const file = gist.files && gist.files[FILE];
    if (!file) return { records: clean(null) };
    let text = file.content;
    // 大きいファイルは API の返事では途中で切れるので、元のファイルを読む
    if (file.truncated && file.raw_url) {
      let res;
      try { res = await fetch(file.raw_url, { cache: "no-store", signal }); } catch (_) { throw fail(0, "通信できませんでした。電波の届くところでもう一度試してください。"); }
      if (!res.ok) throw fail(res.status, `同期に失敗しました（${res.status}）。`);
      text = await res.text();
    }
    let data;
    try { data = JSON.parse(text); } catch (_) { throw fail(-1, "同期のファイルが壊れていて読めません。"); }
    return { records: unpack(data) };
  }

  async function createGist(token, records, signal) {
    const gist = await call("/gists", token, {
      method: "POST",
      signal,
      body: { description: DESCRIPTION, public: false, files: { [FILE]: { content: JSON.stringify(pack(records)) } } },
    });
    return gist.id;
  }

  async function writeGist(id, token, records, signal) {
    await call(`/gists/${encodeURIComponent(id)}`, token, {
      method: "PATCH",
      signal,
      body: { files: { [FILE]: { content: JSON.stringify(pack(records)) } } },
    });
  }

  window.KOTAE_SYNC = { FILE, merge, signature, idOf, pack, unpack, findGist, readGist, createGist, writeGist };
})();
