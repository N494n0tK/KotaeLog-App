import { spawn } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import { test, expect } from "@playwright/test";

const words = [
  ["風", "空気の流れ", "自然"], ["月", "地球の衛星", "自然"],
  ["星", "夜空に光る天体", "自然"], ["ことば", "言葉", "文化"], ["言語", "言葉", "文化"],
];
const items = words.map(([word, meaning, category], i) => ({ no: i + 1, word, meaning, category }));
const subjects = [
  { id: "jp", name: "現代国語", items },
  { id: "art", name: "美術", items: items.slice(1) },
];

async function openHome(page, historySize = 0, url = "/") {
  await page.route("https://fonts.googleapis.com/**", route => route.fulfill({ contentType: "text/css", body: "" }));
  await page.addInitScript(({ subjects, historySize }) => {
    if (localStorage.getItem("kotaelog.data.v1")) return;
    localStorage.setItem("kotaelog.data.v1", JSON.stringify({ subjects, fetchedAt: Date.now() }));
    const log = Array.from({ length: historySize }, (_, i) =>
      ({ s: "art", w: "月", t: i, m: "q", ok: 1 }));
    localStorage.setItem("kotaelog.store.v1", JSON.stringify({ log, settings: { cardShuffle: false } }));
  }, { subjects, historySize });
  await page.goto(url);
  await expect(page.locator(".hero-range")).toContainText("現代国語");
}

// サイドバーを開いて画面を切り替える
async function nav(page, name) {
  await page.locator("#menuBtn").tap();
  await page.locator(`#drawerNav [data-nav="${name}"]`).tap();
  await expect(page.locator("#view")).toHaveAttribute("data-page", name);
}

test.afterEach(async ({ page }) => {
  expect((await page.pageErrors()).map(error => error.message)).toEqual([]);
});

test("初回ホームから接続設定と空の記録を開ける", async ({ page }) => {
  await page.route("https://fonts.googleapis.com/**", route => route.fulfill({ contentType: "text/css", body: "" }));
  await page.goto("/");
  await page.getByRole("button", { name: "問題データを接続" }).tap();
  await page.getByRole("button", { name: "保存して読み込む" }).tap();
  await expect(page.locator("#dataMsg")).toHaveText("トークンを貼り付けてください。");
  await nav(page, "records");
  await expect(page.locator(".result")).toContainText("まだ記録がありません");
});

test("全教科の記録から現在の教科を選び直せる", async ({ page }) => {
  await openHome(page);
  await nav(page, "records");
  await page.locator('[data-scope="all"]').tap();
  await page.locator('#view [data-subject="jp"]').tap();
  await expect(page.locator('[data-scope="subject"]')).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText("単元別", { exact: true })).toBeVisible();
});

test("カード判定を連打しても1件だけ記録し、履歴上限でも取り消せる", async ({ page }) => {
  await openHome(page, 8000);
  await page.locator('[data-go="cards"]').tap();
  await page.locator('[data-act="start"]').tap();
  const answer = page.locator('[data-ans="1"]');
  await answer.evaluate(button => { button.click(); button.click(); });
  await expect(page.locator("#topBadge")).toHaveText("2 / 5");
  await page.locator('[data-act="undo"]').tap();
  await expect(page.locator("#topBadge")).toHaveText("1 / 5");
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("kotaelog.store.v1")));
  expect(saved.log.length).toBe(8000);
  expect(saved.log.some(entry => entry.s === "jp")).toBe(false);
  expect(saved.log[0].t).toBe(0);
  expect(saved.progress.jp["風"]?.s || 0).toBe(0);
});

test("教科メニューの操作中とキー長押しで裏のカードが採点されない", async ({ page }) => {
  await openHome(page);
  await page.locator('[data-go="cards"]').tap();
  await page.locator('[data-act="start"]').tap();
  await page.locator("#subjPill").tap();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("#topBadge")).toHaveText("1 / 5");
  await page.keyboard.press("Escape");
  await page.evaluate(() => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", repeat: true, bubbles: true })));
  await expect(page.locator("#topBadge")).toHaveText("1 / 5");
});

test("次カードの準備前に単元を切り替えても例外が出ない", async ({ page }) => {
  await openHome(page);
  await page.locator('[data-go="cards"]').tap();
  // 同じフレームのうちに画面とデッキが破棄される場合。
  await page.evaluate(() => {
    for (const selector of ['[data-act="start"]', "#menuBtn", '#drawer [data-nav="home"]', '[data-unit="自然"]']) {
      document.querySelector(selector).click();
    }
  });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page.locator(".hero-range")).toContainText("自然");
});

test("動きを減らす設定ではカードをすぐ裏返せる", async ({ page }) => {
  await openHome(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.locator('[data-go="cards"]').tap();
  await page.locator('[data-act="start"]').tap();
  const result = await page.locator("#flip").evaluate(flip => {
    flip.querySelector("[data-flip]").click();
    return { back: flip.dataset.back, animations: flip.getAnimations().length };
  });
  expect(result).toEqual({ back: "1", animations: 0 });
});

test("横スクロールや途中で中断したスワイプでドロワーが残らない", async ({ page }) => {
  await openHome(page);
  const state = await page.evaluate(() => {
    function touch(target, type, points) {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { touches: points.map(x => ({ clientX: x, clientY: 180 })) });
      target.dispatchEvent(event);
    }
    const strip = document.querySelector(".unit-strip");
    touch(strip, "touchstart", [70]);
    touch(strip, "touchmove", [150]);
    const stripDrag = document.body.classList.contains("dragging");
    touch(strip, "touchcancel", []);
    touch(document.body, "touchstart", [60]);
    touch(document.body, "touchmove", [230]);
    const started = document.body.classList.contains("dragging");
    touch(document.body, "touchstart", [230, 250]);
    return { stripDrag, started, dragging: document.body.classList.contains("dragging"),
      transform: document.querySelector("#drawer").style.transform };
  });
  expect(state).toEqual({ stripDrag: false, started: true, dragging: false, transform: "" });
  await page.locator("#menuBtn").tap();
  await expect(page.locator("#menuBtn")).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(page.locator("#menuBtn")).toBeFocused();
});

test("一覧から詳細をキーボードで開き、状態変更後も元の語に戻れる", async ({ page }) => {
  await openHome(page);
  await page.locator('[data-go="list"]').tap();
  await page.locator("#q").fill("風");
  const row = page.locator('#view [data-word="風"]');
  await row.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeFocused();
  await page.locator('#sheet [data-s="2"]').tap();
  await expect(page.locator('#sheet [data-s="2"]')).toHaveClass("on");
  await page.keyboard.press("Escape");
  await expect(row).toBeFocused();
  await expect(page.locator("#view")).toHaveJSProperty("inert", false);
});

test("クイズは同じ意味を誤答にせず、最初のタップを受け付ける", async ({ page }) => {
  await openHome(page);
  await page.locator('[data-go="quiz"]').tap();
  await page.locator('[data-unit="文化"]').tap();
  await page.locator('[data-mode="w2m"]').tap();
  const options = await page.evaluate(() => {
    document.querySelector('[data-act="start"]').click();
    const choices = Array.from(document.querySelectorAll(".opt"));
    const labels = choices.map(button => button.lastElementChild.textContent);
    choices[labels.indexOf("言葉")].click();
    return labels;
  });
  expect(new Set(options).size).toBe(options.length);
  await expect(page.locator("#fb")).toContainText("正解！");
  await page.locator('[data-act="next"]').tap();
  await expect(page.locator("#topBadge")).toHaveText("Q 2 / 2");
  await page.locator(".opt").filter({ hasText: "言葉" }).tap();
  await page.locator('[data-act="next"]').tap();
  await expect(page.locator(".result .note")).toContainText("正答率 100%");
});

test("読み込み中に画面を離れても学習を中断せず、更新は一度だけ反映する", async ({ page }) => {
  await openHome(page);
  let releaseIndex;
  const hold = new Promise(resolve => { releaseIndex = resolve; });
  let requests = 0;
  await page.route("https://api.github.com/**", async route => {
    if (route.request().url().endsWith("/index.json")) {
      requests++;
      await hold;
      await route.fulfill({ json: { subjects: [{ id: "jp", name: "新しい国語", file: "jp.json" }] } });
    } else await route.fulfill({ json: { items } });
  });
  await nav(page, "settings");
  await page.locator("#tokenIn").fill("local-test-only");
  await page.locator('[data-act="save"]').evaluate(button => { button.click(); button.click(); });
  await expect(page.locator('[data-act="save"]')).toBeDisabled();
  await nav(page, "home");
  await page.locator('[data-go="cards"]').tap();
  await page.locator('[data-act="start"]').tap();
  releaseIndex();
  await expect(page.locator("#toast")).toContainText("ホームに戻ると反映");
  await expect(page.locator("#topBadge")).toHaveText("1 / 5");
  await page.locator("#menuBtn").tap();
  await page.locator('#drawer [data-nav="home"]').tap();
  await expect(page.locator(".hero-range")).toContainText("新しい国語");
  expect(requests).toBe(1);
});

test("問題を保存できないときは元のデータを保ち、同じ設定で再試行できる", async ({ page }) => {
  await openHome(page);
  await page.route("https://api.github.com/**", route => route.fulfill({
    json: route.request().url().endsWith("/index.json")
      ? { subjects: [{ id: "jp", name: "新しい国語", file: "jp.json" }] } : { items },
  }));
  await page.evaluate(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === "kotaelog.data.v1") {
        Storage.prototype.setItem = write;
        throw new DOMException("容量不足", "QuotaExceededError");
      }
      return write.call(this, key, value);
    };
  });
  await nav(page, "settings");
  await page.locator("#tokenIn").fill("local-test-only");
  await page.locator('[data-act="save"]').tap();
  await expect(page.locator("#dataMsg")).toContainText("保存できません");
  expect(await page.evaluate(() => window.KOTAE_DATA.subjects()[0].name)).toBe("現代国語");
  expect(await page.evaluate(() => localStorage.getItem("kotaelog.token"))).toBeNull();
  await page.locator('[data-act="save"]').tap();
  await expect(page.locator(".hero-range")).toContainText("新しい国語");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("kotaelog.data.v1")).subjects[0].name)).toBe("新しい国語");
});

test("再読み込みを繰り返しても戻るための履歴が増えない", async ({ page }) => {
  await openHome(page);
  const initial = await page.evaluate(() => history.length);
  await page.reload();
  await expect(page.locator(".hero-range")).toBeVisible();
  await page.reload();
  await expect(page.locator(".hero-range")).toBeVisible();
  expect(await page.evaluate(() => history.length)).toBe(initial);
});

// 任意の問題データと学習記録で開く
async function openWith(page, subjects, store = { settings: { cardShuffle: false } }) {
  await page.route("https://fonts.googleapis.com/**", route => route.fulfill({ contentType: "text/css", body: "" }));
  await page.addInitScript(({ subjects, store }) => {
    if (localStorage.getItem("kotaelog.data.v1")) return;
    localStorage.setItem("kotaelog.data.v1", JSON.stringify({ subjects, fetchedAt: Date.now() }));
    localStorage.setItem("kotaelog.store.v1", JSON.stringify(store));
  }, { subjects, store });
  await page.goto("/");
  await expect(page.locator(".hero-range")).toBeVisible();
}

test("答えが同じでも問題文が違えば別の問題として出し、記録も分ける", async ({ page }) => {
  const items = [
    { no: 1, word: "鎌倉幕府", meaning: "源頼朝が開いた幕府は？", category: "中世" },
    { no: 2, word: "鎌倉幕府", meaning: "御成敗式目を定めた幕府は？", category: "中世" },
    { no: 3, word: "室町幕府", meaning: "足利尊氏が開いた幕府は？", category: "中世" },
    { no: 4, word: "江戸幕府", meaning: "徳川家康が開いた幕府は？", category: "近世" },
  ];
  await openWith(page, [{ id: "hist", name: "歴史", items }], { settings: { cardShuffle: false, quizMode: "m2w" } });
  // 問題文が「？」で終わる教科は一問一答として「問題・答え」の言葉で出す
  await page.locator('[data-go="list"]').tap();
  await expect(page.locator("#wordList [data-word]")).toHaveCount(4);
  await expect(page.locator("#q")).toHaveAttribute("placeholder", /問題/);

  await nav(page, "cards");
  await page.locator('[data-act="start"]').tap();
  await expect(page.locator("#flip .front-meaning")).toHaveText("源頼朝が開いた幕府は？");
  await page.locator('[data-ans="1"]').tap();
  await expect(page.locator("#flip .front-meaning")).toHaveText("御成敗式目を定めた幕府は？");
  await page.waitForTimeout(250); // 連打とみなされない間をあける
  await page.locator('[data-ans="0"]').tap();
  await expect(page.locator("#topBadge")).toHaveText("3 / 4");
  const progress = await page.evaluate(() => JSON.parse(localStorage.getItem("kotaelog.store.v1")).progress.hist);
  expect(progress["鎌倉幕府"].s).toBe(2);
  expect(progress["鎌倉幕府#御成敗式目を定めた幕府は？"].s).toBe(1);

  // 問題 → 答えのクイズで、正解と同じ「鎌倉幕府」が別の選択肢として出ない
  await nav(page, "quiz");
  await page.locator('[data-act="start"]').tap();
  for (let i = 0; i < 4; i++) {
    const labels = await page.locator(".opt > span:last-child").allTextContents();
    expect(new Set(labels).size).toBe(labels.length);
    await page.locator('[data-act="skip"]').tap();
    await page.locator('[data-act="next"]').tap();
  }
  await expect(page.locator(".result .score")).toBeVisible();
});

test("暗記カードは左右に払って判定でき、カードの上で払ってもサイドバーは開かない", async ({ page }) => {
  await openHome(page);
  await page.locator('[data-go="cards"]').tap();
  await page.locator('[data-act="start"]').tap();
  const drag = async (dx) => {
    const box = await page.locator("#flip").boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx / 3, y + 2, { steps: 3 });
    await page.mouse.move(x + dx, y + 4, { steps: 6 });
    await page.mouse.up();
  };
  await drag(230);
  await expect(page.locator("#topBadge")).toHaveText("2 / 5");
  await expect(page.locator("#tallyK")).toHaveText("1");
  // 少し動かしただけなら元に戻り、判定しない
  await drag(40);
  await expect(page.locator("#flip")).not.toHaveAttribute("data-back", "1");
  await expect(page.locator("#topBadge")).toHaveText("2 / 5");
  await drag(-230);
  await expect(page.locator("#topBadge")).toHaveText("3 / 5");
  await expect(page.locator("#tallyU")).toHaveText("1");

  // 指でカードを払ってもサイドバーは動かない。画面の左端から引いたときだけ開く
  const dragging = await page.locator("#flip").evaluate((card) => {
    function touch(type, x) {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { touches: type === "touchend" ? [] : [{ clientX: x, clientY: 300 }], changedTouches: [{ clientX: x, clientY: 300 }] });
      card.dispatchEvent(event);
    }
    touch("touchstart", 120);
    touch("touchmove", 300);
    const onCard = document.body.classList.contains("dragging");
    touch("touchend", 300);
    touch("touchstart", 10);
    touch("touchmove", 200);
    const fromEdge = document.body.classList.contains("dragging");
    touch("touchend", 200);
    return { onCard, fromEdge };
  });
  expect(dragging).toEqual({ onCard: false, fromEdge: true });
});

test("指で払っても判定できる（タッチ）", async ({ page, context, browserName }) => {
  // マウスと違い、タッチでは触れた要素がブラウザによって自動で指をつかまえる（暗黙のキャプチャ）。
  // 本物のタッチ操作は Chromium の CDP でだけ再現できる
  test.skip(browserName !== "chromium", "本物のタッチ操作は Chromium でだけ再現できる");
  await openHome(page);
  await page.locator('[data-go="cards"]').tap();
  await page.locator('[data-act="start"]').tap();
  const cdp = await context.newCDPSession(page);
  const swipe = async (from, to) => {
    const box = await page.locator("#flip").boundingBox();
    const y = box.y + box.height / 2;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + from, y }] });
    for (let i = 1; i <= 8; i++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: box.x + from + ((to - from) * i) / 8, y }] });
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  await swipe(100, 330);
  await expect(page.locator("#topBadge")).toHaveText("2 / 5");
  await expect(page.locator("#tallyK")).toHaveText("1");
  await page.waitForTimeout(250); // 連打とみなされない間をあける
  await swipe(260, 30);
  await expect(page.locator("#topBadge")).toHaveText("3 / 5");
  await expect(page.locator("#tallyU")).toHaveText("1");
  await expect(page.locator("#menuBtn")).toHaveAttribute("aria-expanded", "false");
});

test("途中のカードは、開き直しても教科を切り替えて戻っても続きから出る", async ({ page }) => {
  await openHome(page);
  await page.locator('[data-go="cards"]').tap();
  await page.locator('[data-act="start"]').tap();
  await page.locator('[data-ans="1"]').tap();
  await expect(page.locator("#topBadge")).toHaveText("2 / 5");
  await page.waitForTimeout(250); // 連打とみなされない間をあける
  await page.locator('[data-ans="0"]').tap();
  await expect(page.locator("#topBadge")).toHaveText("3 / 5");
  await page.reload();
  await expect(page.locator("#view")).toHaveAttribute("data-page", "cards");
  await expect(page.locator("#topBadge")).toHaveText("3 / 5");
  await expect(page.locator("#tallyK")).toHaveText("1");
  await expect(page.locator("#tallyU")).toHaveText("1");

  await page.locator("#subjPill").tap();
  await page.locator('#subjMenu [data-subject="art"]').tap();
  await expect(page.locator('[data-act="start"]')).toBeVisible();
  await expect(page.locator('[data-act="resume"]')).toHaveCount(0);
  await page.locator("#subjPill").tap();
  await page.locator('#subjMenu [data-subject="jp"]').tap();
  await page.locator('[data-act="resume"]').tap();
  await expect(page.locator("#topBadge")).toHaveText("3 / 5");
});

test("クイズは「わからない」で答えを見られ、画面を移っても続きから。終わったら同じ問題でやり直せる", async ({ page }) => {
  await openHome(page);
  await page.locator('[data-go="quiz"]').tap();
  await page.locator('[data-count-opt="5"]').tap();
  await page.locator('[data-act="start"]').tap();
  await expect(page.locator("#topBadge")).toHaveText("Q 1 / 5");
  await page.locator('[data-act="skip"]').tap();
  await expect(page.locator("#fb .fb-head")).toContainText("わからない");
  await expect(page.locator(".opt.correct")).toHaveCount(1);
  await expect(page.locator(".opt.wrong")).toHaveCount(0);
  const last = await page.evaluate(() => JSON.parse(localStorage.getItem("kotaelog.store.v1")).log.at(-1));
  expect(last).toMatchObject({ s: "jp", ok: 0, m: "q" });
  await page.locator('[data-act="next"]').tap();
  await expect(page.locator("#topBadge")).toHaveText("Q 2 / 5");

  await nav(page, "list");
  await nav(page, "quiz");
  await expect(page.locator("#topBadge")).toHaveText("Q 2 / 5");
  for (let i = 2; i <= 5; i++) {
    await page.locator(".opt").first().tap();
    await page.locator('[data-act="next"]').tap();
  }
  await expect(page.locator(".result .score")).toBeVisible();
  await page.locator('[data-act="retry"]').tap();
  await expect(page.locator("#topBadge")).toHaveText("Q 1 / 5");
});

test("前に覚えた語は、決まった日数がたつと「今日の復習」に出る", async ({ page }) => {
  const day = 864e5;
  const items = [["風", "空気の流れ"], ["月", "地球の衛星"], ["星", "夜空に光る天体"]]
    .map(([word, meaning], i) => ({ no: i + 1, word, meaning, category: "自然" }));
  await openWith(page, [{ id: "jp", name: "現代国語", items }], {
    settings: { cardShuffle: false },
    progress: { jp: {
      風: { s: 2, ok: 1, ng: 0, streak: 1, lv: 1, a: Date.now() - 2 * day }, // 1日ごと → 2日たった
      月: { s: 2, ok: 3, ng: 0, streak: 3, lv: 3, a: Date.now() - 2 * day }, // 7日ごと → まだ
    } },
  });
  await expect(page.locator("[data-review]")).toContainText("1語");
  await page.locator("[data-review]").tap();
  await expect(page.locator(".range-chip")).toContainText("復習 1枚");
  await page.locator('[data-ans="1"]').tap();
  const p = await page.evaluate(() => JSON.parse(localStorage.getItem("kotaelog.store.v1")).progress.jp["風"]);
  expect(p.lv).toBe(2);
  await nav(page, "home");
  await expect(page.locator("[data-review]")).toHaveCount(0);
});

test("ホームの達成度は、問題ごとの直近3回の正解の数の平均で、段階ごとに色分けして出す", async ({ page }) => {
  await openWith(page, [{ id: "jp", name: "現代国語", items }], { settings: {}, progress: { jp: {
    風: { s: 2, h: "111", t: 1 }, // 3回とも正解 → 定着
    月: { s: 1, h: "1", t: 1 }, // 1回しか解いていない → 3回のうち1回
    星: { s: 1, h: "0110", t: 1 }, // 直近3回は「110」 → あと少し
    ことば: { s: 1, h: "000", t: 1 }, // まだ
  } } }); // 言語 はまだ解いていない
  // (3 + 1 + 2 + 0 + 0) ÷ (5語 × 3回) = 40%
  await expect(page.locator(".ring-label b")).toContainText("40");
  await expect(page.locator(".ring-label small")).toHaveText("達成度");
  expect(await page.locator(".stat-row .stat").allTextContents()).toEqual(["定着 1", "あと少し 1", "練習中 1", "まだ 1", "未学習 1"]);
  // 解いた4段階の弧が1つずつ描かれる
  await expect.poll(() => page.locator(".ring .seg").evaluateAll(els => els.map(el => parseFloat(el.style.strokeDasharray) > 0))).toEqual([true, true, true, true]);
});

test("上のバーの画面名は、よくある iPhone の幅で切れない", async ({ page }) => {
  await openHome(page);
  for (const width of [375, 390, 402, 430]) {
    await page.setViewportSize({ width, height: 800 });
    for (const name of ["home", "cards", "quiz", "list", "weak", "records", "settings"]) {
      await page.evaluate((n) => {
        document.querySelector("#menuBtn").click();
        document.querySelector(`#drawerNav [data-nav="${n}"]`).click();
        // 進み具合（3 / 20 など）が出ている状態も確かめる
        document.querySelector('#view [data-act="start"]')?.click();
      }, name);
      const cut = await page.locator("#viewTitle").evaluate((el) => el.scrollWidth > el.clientWidth + 1);
      expect(cut, `${width}px ${name}`).toBe(false);
    }
  }
});

// 新しい端末（別のブラウザの保存領域）を用意して開く
async function newDevice(browser, baseURL, { mobile = true, store = { settings: { cardShuffle: false } }, token = "", route } = {}) {
  const context = await browser.newContext({
    baseURL, serviceWorkers: "block", colorScheme: "dark",
    ...(mobile ? { viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true } : { viewport: { width: 1280, height: 800 } }),
  });
  await context.route("https://fonts.googleapis.com/**", r => r.fulfill({ contentType: "text/css", body: "" }));
  if (route) await context.route("https://api.github.com/**", route);
  await context.addInitScript(({ subjects, store, token }) => {
    if (localStorage.getItem("kotaelog.data.v1")) return;
    localStorage.setItem("kotaelog.data.v1", JSON.stringify({ subjects, fetchedAt: Date.now() }));
    localStorage.setItem("kotaelog.store.v1", JSON.stringify(store));
    if (token) localStorage.setItem("kotaelog.token", token);
  }, { subjects, store, token });
  const page = await context.newPage();
  await page.goto("/");
  await expect(page.locator(".hero-range")).toContainText("現代国語");
  return { context, page };
}
const savedStore = page => page.evaluate(() => JSON.parse(localStorage.getItem("kotaelog.store.v1")));

// GitHub の Gist API のまね（test-token だけを通す。問題データの取得は 404）
function fakeGists() {
  const gists = new Map();
  let next = 1;
  const handler = async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.headers()["authorization"] !== "Bearer test-token") return route.fulfill({ status: 401, json: { message: "Bad credentials" } });
    const method = req.method();
    if (url.pathname === "/gists" && method === "GET") {
      return route.fulfill({ json: [...gists.values()].map(g => ({ id: g.id, created_at: g.created_at, files: Object.fromEntries(Object.keys(g.files).map(n => [n, { filename: n }])) })) });
    }
    if (url.pathname === "/gists" && method === "POST") {
      const body = req.postDataJSON();
      const id = `g${next}`;
      gists.set(id, { id, created_at: new Date(Date.now() + next++).toISOString(), public: body.public, files: body.files });
      return route.fulfill({ status: 201, json: { id } });
    }
    const m = /^\/gists\/([^/]+)$/.exec(url.pathname);
    const g = m && gists.get(m[1]);
    if (g && method === "GET") {
      return route.fulfill({ json: { id: g.id, files: Object.fromEntries(Object.entries(g.files).map(([n, f]) => [n, { filename: n, content: f.content, truncated: false }])) } });
    }
    if (g && method === "PATCH") { Object.assign(g.files, req.postDataJSON().files); return route.fulfill({ json: { id: g.id } }); }
    return route.fulfill({ status: 404, json: { message: "Not Found" } });
  };
  const content = () => JSON.parse([...gists.values()][0].files["kotaelog-records.json"].content);
  return { gists, handler, content };
}

test("学習記録のまとめ方：両方の解答を残し、新しい進み具合・リセット・取り消しを守る", async ({ page }) => {
  await openHome(page);
  const result = await page.evaluate(() => {
    const S = window.KOTAE_SYNC;
    const e = (t, s, w, ok) => ({ t, s, w, ok, m: "c" });
    const local = { progress: { jp: { 風: { s: 2, t: 200 }, 月: { s: 1, t: 100 } } }, log: [e(1, "jp", "風", 1), e(2, "jp", "月", 0)] };
    const remote = {
      progress: { jp: { 月: { s: 2, t: 300 }, 星: { s: 1, t: 50 } }, art: { 月: { s: 2, t: 10 } } },
      log: [e(2, "jp", "月", 0), e(3, "jp", "星", 1), e(5, "art", "月", 1), e(25, "art", "月", 1)],
      resets: { art: 20 },
      dropped: [S.idOf(e(3, "jp", "星", 1))],
    };
    const m = S.merge(local, remote);
    return {
      log: m.log.map(x => `${x.t}:${x.s}:${x.w}`),
      jp: Object.fromEntries(Object.entries(m.progress.jp).map(([k, v]) => [k, v.s])),
      art: m.progress.art ?? null,
      symmetric: S.signature(m) === S.signature(S.merge(remote, local)),
      idempotent: S.signature(m) === S.signature(S.merge(m, remote)),
    };
  });
  expect(result).toEqual({
    log: ["1:jp:風", "2:jp:月", "25:art:月"], // 重複・取り消し・リセット前の解答は除く
    jp: { 風: 2, 月: 2, 星: 1 }, // 問題ごとに新しい方
    art: null, // リセットより前の進み具合は除く
    symmetric: true,
    idempotent: true,
  });
});

test("同じトークンを入れたスマホとパソコンで学習記録がそろい、リセットも伝わる", async ({ browser, baseURL }) => {
  const fake = fakeGists();
  const now = Date.now();
  const phone = await newDevice(browser, baseURL, { token: "test-token", route: fake.handler, store: {
    progress: { jp: { 風: { s: 2, ok: 1, ng: 0, streak: 1, t: now - 5000 } } },
    log: [{ t: now - 5000, s: "jp", w: "風", ok: 1, m: "c" }], settings: {} } });
  const pc = await newDevice(browser, baseURL, { mobile: false, token: "test-token", route: fake.handler, store: {
    progress: { jp: { 月: { s: 1, ok: 0, ng: 1, streak: 0, t: now - 4000 } } },
    log: [{ t: now - 4000, s: "jp", w: "月", ok: 0, m: "q" }], settings: {} } });
  try {
    // スマホで始める → 非公開の Gist ができる
    await nav(phone.page, "settings");
    await phone.page.locator('[data-act="sync-on"]').tap();
    await expect(phone.page.locator("#syncState")).toContainText("最終同期");
    expect(fake.gists.size).toBe(1);
    expect([...fake.gists.values()][0].public).toBe(false);

    // パソコン（広い画面。サイドバーから設定へ）で始める → スマホの記録と合わさる
    await pc.page.locator('#drawerNav [data-nav="settings"]').click();
    await pc.page.locator('[data-act="sync-on"]').click();
    await expect(pc.page.locator("#syncState")).toContainText("最終同期");
    expect(fake.gists.size).toBe(1);
    let p = (await savedStore(pc.page)).progress.jp;
    expect([p["風"]?.s, p["月"]?.s]).toEqual([2, 1]);
    expect(fake.content().log).toHaveLength(2);

    // スマホでもう一度そろえる → パソコンの記録が入る
    await phone.page.locator('[data-act="sync-now"]').tap();
    await expect.poll(async () => (await savedStore(phone.page)).progress.jp["月"]?.s).toBe(1);

    // パソコンでリセット → スマホにも伝わる（ほかの端末から記録が戻ってこない）
    pc.page.on("dialog", dialog => dialog.accept());
    await pc.page.locator('[data-act="reset-subj"]').click();
    await pc.page.locator('[data-act="sync-now"]').click();
    await expect(pc.page.locator("#toast")).toContainText("同期しました");
    await phone.page.locator('[data-act="sync-now"]').tap();
    // 前の「同期しました」の表示が残っているので、保存された記録が変わるのを待つ
    await expect.poll(async () => (await savedStore(phone.page)).progress.jp ?? {}).toEqual({});
    expect((await savedStore(phone.page)).log.filter(e => e.s === "jp")).toEqual([]);
  } finally {
    await phone.context.close();
    await pc.context.close();
  }
});

test("Gists の権限がないトークンでは同期を始めず、理由を出す", async ({ browser, baseURL }) => {
  const denied = route => route.fulfill({ status: 403, json: { message: "Resource not accessible by personal access token" } });
  const phone = await newDevice(browser, baseURL, { token: "test-token", route: denied });
  try {
    await nav(phone.page, "settings");
    await phone.page.locator('[data-act="sync-on"]').tap();
    await expect(phone.page.locator("#syncMsg")).toContainText("Gists");
    await expect(phone.page.locator('[data-act="sync-on"]')).toBeVisible();
  } finally {
    await phone.context.close();
  }
});

test("学習記録をファイルに書き出して、別の端末で読み込める", async ({ page, browser, baseURL }) => {
  await openHome(page);
  await page.locator('[data-go="cards"]').tap();
  await page.locator('[data-act="start"]').tap();
  await page.locator('[data-ans="1"]').tap();
  await expect(page.locator("#topBadge")).toHaveText("2 / 5");
  await nav(page, "settings");
  const [download] = await Promise.all([page.waitForEvent("download"), page.locator('[data-act="export"]').tap()]);
  expect(download.suggestedFilename()).toMatch(/^kotaelog-records-\d{8}\.json$/);
  const file = await download.path();

  const other = await newDevice(browser, baseURL);
  try {
    await nav(other.page, "settings");
    await other.page.locator("#importFile").setInputFiles(file);
    await expect(other.page.locator("#toast")).toContainText("1 件追加");
    expect((await savedStore(other.page)).progress.jp["風"].s).toBe(2);
  } finally {
    await other.context.close();
  }
});

test("パソコンの広い画面ではサイドバーをいつも出し、キーボードでクイズに答えられる", async ({ browser, baseURL }) => {
  const pc = await newDevice(browser, baseURL, { mobile: false });
  const { page } = pc;
  try {
    await expect(page.locator("#drawer")).toBeVisible();
    await expect(page.locator("#menuBtn")).toBeHidden();
    expect(await page.locator("#drawer").evaluate(d => d.inert)).toBe(false);
    await page.locator('#drawerNav [data-nav="quiz"]').click();
    await expect(page.locator("#view")).toHaveAttribute("data-page", "quiz");
    expect(await page.locator("#view").evaluate(v => v.inert)).toBe(false);
    await page.locator('[data-count-opt="5"]').click();
    await page.locator('[data-act="start"]').click();
    await page.keyboard.press("1");
    await expect(page.locator("#fb .fb-head")).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page.locator("#topBadge")).toHaveText("Q 2 / 5");
    await page.keyboard.press("0");
    await expect(page.locator("#fb .fb-head")).toContainText("わからない");

    // 詳細は下から出るシートではなく、画面の中央に出る
    await page.locator('#drawerNav [data-nav="list"]').click();
    await page.locator("#wordList [data-word]").first().click();
    await expect(page.locator("#sheet")).toBeFocused();
    await page.waitForTimeout(500);
    const box = await page.locator("#sheet").boundingBox();
    expect(box.y).toBeGreaterThan(40);
    expect(800 - (box.y + box.height)).toBeGreaterThan(40);
    await page.keyboard.press("Escape");

    // 狭くすると、サイドバーは引き出し式に戻る
    await page.setViewportSize({ width: 390, height: 800 });
    await expect(page.locator("#menuBtn")).toBeVisible();
    // 幅が変わった知らせ（matchMedia の change）は、表示が切り替わった少しあとに届く
    await expect.poll(() => page.locator("#drawer").evaluate(d => d.inert)).toBe(true);
  } finally {
    await pc.context.close();
  }
});

test("サイドバーの「コタエログ」から全教科のダッシュボードを開き、教科を押すとその教科のホームへ移る", async ({ page }) => {
  const day = 864e5;
  const now = Date.now();
  await openWith(page, subjects, {
    settings: { cardShuffle: false },
    progress: {
      // 現代国語：(3 + 1) ÷ (5問 × 3回) = 27%。風は 1日ごとの復習で、2日たっている
      jp: { 風: { s: 2, h: "111", lv: 1, a: now - 2 * day, t: 1 }, 月: { s: 1, h: "10", t: 1 } },
      // 美術：2 ÷ (4問 × 3回) = 17%
      art: { 月: { s: 1, h: "011", t: 1 } },
    },
    log: [
      { t: now - 2 * day, s: "jp", w: "月", ok: 1, m: "c" },
      { t: now - 2000, s: "art", w: "月", ok: 0, m: "q" },
      { t: now - 1000, s: "jp", w: "風", ok: 1, m: "c" },
    ],
  });
  // 見出しの下に全教科の達成度：(4 + 2) ÷ (9問 × 3回) = 22%
  await expect(page.locator("#drawerSub")).toHaveText("全教科 ・ 達成度 22%");
  await page.locator("#menuBtn").tap();
  await page.locator("#drawerHome").tap();
  await expect(page.locator("#view")).toHaveAttribute("data-page", "dashboard");
  await expect(page.locator("#viewTitle")).toHaveText("ダッシュボード");
  await expect(page.locator("#drawerHome")).toHaveClass(/\bon\b/);

  await expect(page.locator(".dr-center b")).toContainText("22");
  expect(await page.locator(".dr-legend li").allTextContents()).toEqual(["現代国語27%", "美術17%"]);
  // 解いた教科の輪が伸びる
  await expect.poll(() => page.locator(".dr-arc").evaluateAll(els => els.map(el => parseFloat(el.style.strokeDasharray) > 0))).toEqual([true, true]);
  // 数字は今日の分を大きく、これまでの分を下に小さく出す
  await expect(page.locator(".k-today .wk-val")).toHaveText("2問");
  await expect(page.locator(".k-today .wk-note")).toHaveText("これまで 3問");
  await expect(page.locator(".k-streak .wk-val")).toHaveText("1日");
  await expect(page.locator(".k-rate .wk-top")).toHaveText("今日の正答率");
  await expect(page.locator(".k-rate .wk-val")).toHaveText("50%");
  await expect(page.locator(".k-rate .wk-note")).toHaveText("累計 67%");
  await expect(page.locator(".k-due .wk-val")).toHaveText("1件");
  await expect(page.locator(".k-due .wk-note")).toHaveText("現代国語");

  // 教科ごと：学習中の教科に印。直近14日は教科ごとに積み上げ、今日の内訳を出す
  await expect(page.locator(".w-subj")).toHaveCount(2);
  await expect(page.locator(".w-subj.on")).toContainText("学習中");
  await expect(page.locator(".w-subj.on")).toHaveAttribute("data-dash-subj", "jp");
  await expect(page.locator(".dbar-col.today .dbar i")).toHaveCount(2);
  expect(await page.locator("#dashLegend .dl-item").allTextContents()).toEqual(["現代国語1", "美術1"]);
  // 2日前を選ぶと、その日の内訳に変わる
  await page.locator('.dbar-col[data-i="11"]').tap();
  await expect(page.locator("#dashTip")).toContainText("1問 ・ 正答率 100%");
  expect(await page.locator("#dashLegend .dl-item").allTextContents()).toEqual(["現代国語1", "美術0"]);
  // 学習カレンダー：解いた日（2日）だけ色がつく。押すとその日の内訳
  await expect(page.locator(".heat .hc.l4, .heat .hc.l3, .heat .hc.l2, .heat .hc.l1")).toHaveCount(2);
  await page.locator(".heat .hc.l4").last().tap();
  await expect(page.locator("#heatTip")).toContainText("2問 ・ おもに");

  // 背景：色の玉の代わりに、教科の色の空を出す
  await expect(page.locator(".sky")).toHaveCSS("visibility", "visible");
  await expect(page.locator(".sky-layer")).toHaveCount(2);

  // 教科を押すと、その教科に切り替えてホームへ。空は消える
  await page.locator('.w-subj[data-dash-subj="art"]').tap();
  await expect(page.locator("#view")).toHaveAttribute("data-page", "home");
  await expect(page.locator(".hero-range")).toContainText("美術");
  await expect(page.locator(".sky")).toHaveCSS("visibility", "hidden");
});

test("ダッシュボードの空は教科の色を順に移り変わり、動きを減らす設定では止まる", async ({ page }) => {
  await page.clock.install();
  await openHome(page);
  await page.locator("#menuBtn").tap();
  await page.locator("#drawerHome").tap();
  const layers = () => page.locator(".sky-layer").evaluateAll(ls => ls.map(l => ({ k1: l.style.getPropertyValue("--k1"), z: l.style.zIndex, moving: l.getAnimations().length })));
  // はじめは最初の教科（現代国語）の色
  expect((await layers())[0].k1).toBe("#6250d6");
  // 少しすると、上に重ねた層に次の教科（美術）の色を塗って、ゆっくり浮かび上がらせる
  await page.clock.runFor(2400);
  expect((await layers())[1]).toEqual({ k1: "#2a78d6", z: "2", moving: 1 });

  // 動きを減らす設定：開き直しても、移り変わりも漂いもしない
  await page.emulateMedia({ reducedMotion: "reduce" });
  await nav(page, "home");
  await page.locator("#menuBtn").tap();
  await page.locator("#drawerHome").tap();
  const before = await layers();
  await page.clock.runFor(20000);
  expect(await layers()).toEqual(before);
  expect(before.every(l => l.moving === 0)).toBe(true);
  await expect(page.locator(".sky")).toHaveCSS("animation-name", "none");
});

test("今日まだ解いていない日のダッシュボードは、今日の正答率を空けて、これまでの分を下に出す", async ({ page }) => {
  const day = 864e5;
  const now = Date.now();
  await openWith(page, subjects, {
    settings: { cardShuffle: false },
    log: [
      { t: now - 2 * day, s: "jp", w: "月", ok: 1, m: "c" },
      { t: now - 2 * day + 1000, s: "jp", w: "風", ok: 0, m: "c" },
    ],
  });
  await page.locator("#menuBtn").tap();
  await page.locator("#drawerHome").tap();
  await expect(page.locator(".k-today .wk-val")).toHaveText("0問");
  await expect(page.locator(".k-today .wk-note")).toHaveText("これまで 2問");
  await expect(page.locator(".k-rate .wk-val")).toHaveText("–");
  await expect(page.locator(".k-rate .wk-note")).toHaveText("累計 50%");
});

test("問題をまだ読み込んでいなくても、ダッシュボードから接続の設定へ進める", async ({ page }) => {
  await page.route("https://fonts.googleapis.com/**", route => route.fulfill({ contentType: "text/css", body: "" }));
  await page.goto("/");
  await expect(page.locator("#drawerSub")).toHaveText("問題を読み込んでください");
  await page.locator("#menuBtn").tap();
  await page.locator("#drawerHome").tap();
  await expect(page.locator(".w-welcome")).toBeVisible();
  await expect(page.locator(".k-today .wk-val")).toHaveText("0問");
  await page.locator('.w-welcome [data-go="settings"]').tap();
  await expect(page.locator("#view")).toHaveAttribute("data-page", "settings");
});

test("パソコンでもサイドバーの見出しからダッシュボードを開き、ウィジェットを横に並べる", async ({ browser, baseURL }) => {
  const pc = await newDevice(browser, baseURL, { mobile: false });
  const { page } = pc;
  try {
    // 並び方を測るので、ウィジェットが浮かび上がる動きは止めておく
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.locator("#drawerHome").click();
    await expect(page.locator("#view")).toHaveAttribute("data-page", "dashboard");
    // 達成度の輪と数字のウィジェットは横に並び、教科は3列
    const rings = await page.locator(".w-rings").boundingBox();
    const kpis = await page.locator(".w-kpis").boundingBox();
    expect(Math.abs(rings.y - kpis.y)).toBeLessThan(2);
    expect(kpis.x).toBeGreaterThanOrEqual(rings.x + rings.width);
    const cols = await page.locator(".w-subjects").evaluate(el => getComputedStyle(el).gridTemplateColumns.split(" ").length);
    expect(cols).toBe(3);
    // くわしい記録は、全教科の記録を開く
    await page.locator("[data-dash-records]").click();
    await expect(page.locator("#view")).toHaveAttribute("data-page", "records");
    await expect(page.locator('[data-scope="all"]')).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#drawerHome")).not.toHaveClass(/\bon\b/);
  } finally {
    await pc.context.close();
  }
});

test.describe("オフライン起動", () => {
  test.use({ serviceWorkers: "allow" });
  test("初回のインストール後にオフラインで開き直せる", async ({ page }) => {
    // テスト専用の配信元を停止し、両エンジンで実際の接続失敗を発生させる。
    const server = spawn("python3", ["-u", "-m", "http.server", "0", "--bind", "127.0.0.1"], {
      cwd: new URL("../", import.meta.url), stdio: ["ignore", "pipe", "ignore"],
    });
    try {
      const [banner] = await once(server.stdout, "data");
      const port = /port (\d+)/.exec(banner.toString())[1];
      const origin = `http://127.0.0.1:${port}`;
      await page.goto(origin + "/manifest.webmanifest");
      await page.evaluate(() => caches.open("another-app"));
      await openHome(page, 0, origin);
      await page.evaluate(async () => {
        await navigator.serviceWorker.ready;
        if (!navigator.serviceWorker.controller) {
          await new Promise(resolve => navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true }));
        }
      });
      expect(await page.evaluate(() => caches.has("another-app"))).toBe(true);
      const stopped = once(server, "exit");
      server.kill();
      await stopped;
      const response = await page.goto(origin + "/?offline");
      expect(response.fromServiceWorker()).toBe(true);
      await expect(page.locator(".hero-range")).toContainText("現代国語");
      await nav(page, "records");
      await expect(page.locator(".chart-head")).toContainText("直近14日");
    } finally {
      if (!server.killed) server.kill();
    }
  });

  test("電波が弱くて返事が来ないときも、保存した版ですぐに開く", async ({ page }) => {
    const server = spawn("python3", ["-u", "-m", "http.server", "0", "--bind", "127.0.0.1"], {
      cwd: new URL("../", import.meta.url), stdio: ["ignore", "pipe", "ignore"],
    });
    // 接続は受け付けるが、いつまでも返事をしない配信元（電車の中など）
    const sockets = [];
    const silent = net.createServer(socket => { sockets.push(socket); });
    try {
      const [banner] = await once(server.stdout, "data");
      const port = Number(/port (\d+)/.exec(banner.toString())[1]);
      const origin = `http://127.0.0.1:${port}`;
      await page.goto(origin + "/manifest.webmanifest");
      await openHome(page, 0, origin);
      await page.evaluate(async () => {
        await navigator.serviceWorker.ready;
        if (!navigator.serviceWorker.controller) {
          await new Promise(resolve => navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true }));
        }
      });
      const stopped = once(server, "exit");
      server.kill();
      await stopped;
      silent.listen(port, "127.0.0.1");
      await once(silent, "listening");
      const started = Date.now();
      await page.goto(origin + "/?weak", { waitUntil: "commit" });
      await expect(page.locator(".hero-range")).toContainText("現代国語", { timeout: 8000 });
      expect(Date.now() - started).toBeLessThan(8000);
    } finally {
      if (!server.killed) server.kill();
      sockets.forEach(socket => socket.destroy());
      silent.close();
    }
  });
});
