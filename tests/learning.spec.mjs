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
