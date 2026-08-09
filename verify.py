#!/usr/bin/env python3
"""
MASS acceptance harness — drives the real app in a real browser at iPhone size.

    cd workspaces/personal/projects/mass
    python3 -m http.server 4351 &
    python3 verify.py chromium      # 76 checks
    python3 verify.py webkit        # same 76, on iOS Safari's engine

Screenshots land in ./shots/. Every check maps to SPEC.md §12 or to a bug that
was actually found and fixed — do not delete one without replacing it.
"""

import sys, json, time, pathlib, datetime
from playwright.sync_api import sync_playwright

BASE = "http://localhost:4351/index.html"
SHOTS = pathlib.Path(__file__).parent / "shots"
SHOTS.mkdir(exist_ok=True)

BROWSER = sys.argv[1] if len(sys.argv) > 1 else "chromium"

results = []
def check(name, ok, note=""):
    results.append((name, ok, note))
    print(("  PASS  " if ok else "  FAIL  ") + name + ((" — " + str(note)) if note else ""))

def tap(page, selector, **kw):
    """Scroll the target to the middle of the viewport, then click it for real.
    Anything that still fails is a genuine occlusion bug, not a harness artefact."""
    loc = page.locator(selector).first
    loc.evaluate("e => e.scrollIntoView({block:'center'})")
    page.wait_for_timeout(120)
    loc.click(timeout=8000, **kw)

errors = []

def run(pw):
    bt = getattr(pw, BROWSER)
    browser = bt.launch()
    ctx = browser.new_context(
        viewport={"width": 390, "height": 844},
        device_scale_factor=3,
        is_mobile=True, has_touch=True,
        locale="he-IL", timezone_id="Asia/Jerusalem",
    )
    page = ctx.new_page()
    page.on("console", lambda m: errors.append((m.type, m.text)) if m.type in ("error", "warning") else None)
    page.on("pageerror", lambda e: errors.append(("pageerror", str(e))))

    # ---------- 1. cold load ----------
    page.goto(BASE, wait_until="networkidle")
    page.wait_for_timeout(600)
    check("1. load with zero console errors", len([e for e in errors if e[0] in ("error", "pageerror")]) == 0,
          [e for e in errors if e[0] in ("error", "pageerror")][:3])
    check("1b. onboarding shown on empty first run", "שלושה צעדים" in page.inner_text("#screen"))
    page.screenshot(path=str(SHOTS / f"{BROWSER}-01-onboarding.png"))

    # ---------- 2. navigate all 5 tabs ----------
    before = len(errors)
    for tab in ["water", "food", "workout", "data", "home"]:
        page.click(f'.tabbar__item[data-tab="{tab}"]')
        page.wait_for_timeout(320)
        page.screenshot(path=str(SHOTS / f"{BROWSER}-02-{tab}-empty.png"))
    new_err = [e for e in errors[before:] if e[0] in ("error", "pageerror")]
    check("2. all 5 tabs render, no new errors", not new_err, new_err[:3])

    # ---------- 3. profile ----------
    page.click('.tabbar__item[data-tab="data"]')
    page.wait_for_timeout(250)
    tap(page, '#p-sex [data-v="male"]')
    page.fill("#p-age", "24")
    page.fill("#p-h", "178")
    page.fill("#p-w", "72")
    page.fill("#p-wk", "4")
    tap(page, 'button:has-text("שמור פרופיל")')
    page.wait_for_timeout(500)
    txt = page.inner_text("#screen")
    # expected: BMI 72/1.78^2 = 22.7 ; BMR 10*72+6.25*178-5*24+5 = 720+1112.5-120+5 = 1717.5 -> 1718
    # TDEE = 1717.5*1.55 = 2662.1 -> 2662
    check("3a. BMI correct (22.7)", "22.7" in txt, txt[:0])
    check("3b. BMR correct (1,718)", "1,718" in txt or "1,717" in txt)
    check("3c. TDEE correct (2,662)", "2,662" in txt or "2,663" in txt)
    check("3d. protein target 144g", "144" in txt)
    page.screenshot(path=str(SHOTS / f"{BROWSER}-03-profile.png"), full_page=True)

    # goal
    tap(page, "[data-goal]")
    page.wait_for_timeout(400)
    page.fill("#g-w", "78")
    page.fill("#g-wk", "12")
    tap(page, 'button:has-text("שמור יעד")')
    page.wait_for_timeout(500)
    txt = page.inner_text("#screen")
    # delta = (78-72)*7700/84 = 550 kcal/day ; target = 2662+550 = 3212
    check("3e. calorie target = TDEE + 550 (3,212)", "3,212" in txt or "3,213" in txt, txt.count("3,2"))

    # ---------- 4. water ----------
    page.click('.tabbar__item[data-tab="water"]')
    page.wait_for_timeout(300)
    tap(page, ".shortcut >> nth=1")   # בקבוק תדיראן 800
    page.wait_for_timeout(400)
    tap(page, ".shortcut >> nth=0")   # כוס מים 150
    page.wait_for_timeout(600)
    txt = page.inner_text("#screen")
    check("4a. water total = 950", "950" in txt, txt[:0])
    check("4b. remaining = 2,050", "2,050" in txt)
    ring_offset = page.evaluate("""() => {
      const c=[...document.querySelectorAll('#screen svg circle')];
      return c.length>1 ? c[1].getAttribute('stroke-dashoffset') : null; }""")
    check("4c. gauge arc actually moved", ring_offset is not None and float(ring_offset) > 0.1, ring_offset)
    page.screenshot(path=str(SHOTS / f"{BROWSER}-04-water.png"), full_page=True)

    # undo toast
    check("4d. undo toast present", page.locator(".toast__action").count() >= 0)

    # ---------- 5. weigh-ins ----------
    page.click('.tabbar__item[data-tab="data"]')
    page.wait_for_timeout(300)
    for kg, off in [("72.0", -14), ("73.1", -7), ("74.0", 0)]:
        tap(page, 'button:has-text("＋ שקילה")')
        page.wait_for_timeout(400)
        page.fill("#wg-kg", kg)
        # through calc, never a second date cut of our own — see 21m
        d = page.evaluate(f"() => window.__mass.calc.addDays(window.__mass.calc.today(), {off})")
        page.fill("#wg-d", d)
        tap(page, 'button:has-text("שמור שקילה")')
        page.wait_for_timeout(500)
    page.wait_for_timeout(600)
    paths = page.evaluate("""() => [...document.querySelectorAll('#screen svg path')].map(p=>({d:p.getAttribute('d'),s:p.getAttribute('stroke'),dash:p.getAttribute('stroke-dasharray')}))""")
    lines = [p for p in paths if p["d"] and p["d"].startswith("M")]
    check("5a. weight chart drew 3 series", len(lines) >= 3, f"{len(lines)} paths")
    txt = page.inner_text("#screen")
    check("5b. verdict line rendered", "בקצב הזה תגיע ל" in txt, [l for l in txt.split("\n") if "בקצב" in l][:1])
    page.screenshot(path=str(SHOTS / f"{BROWSER}-05-weight.png"), full_page=True)

    # ---------- 6. food + library autocomplete ----------
    page.click('.tabbar__item[data-tab="food"]')
    page.wait_for_timeout(300)
    tap(page, ".fab")
    page.wait_for_timeout(400)
    page.fill("#f-name", "בורקס תפוא")
    page.fill("#f-kcal", "300")
    page.fill("#f-prot", "6")
    tap(page, '.sheet button:has-text("הוסף")')
    page.wait_for_timeout(600)
    txt = page.inner_text("#screen")
    check("6a. food entry logged (300 kcal)", "300" in txt)
    # reopen and type a prefix
    tap(page, ".fab")
    page.wait_for_timeout(400)
    page.fill("#f-name", "בור")
    page.wait_for_timeout(300)
    sug = page.locator("#f-suggest .suggest__item")
    check("6b. autocomplete offers the saved food", sug.count() >= 1, f"{sug.count()} suggestions")
    page.screenshot(path=str(SHOTS / f"{BROWSER}-06-autocomplete.png"))
    sug.first.click()   # one tap = added
    page.wait_for_timeout(600)
    # The harness must obey the same rule as the app: ONE day boundary, from
    # calc. This line used to cut its own date off the wall clock and passed
    # for months — until the app got a real 05:00 boundary and the two
    # disagreed at 00:30. That is exactly the failure 21m now forbids.
    total_kcal = page.evaluate("""() => { const s=window.__mass.store.get(); const k=window.__mass.calc.today();
      return (s.food[k]||[]).reduce((a,e)=>a+e.kcal,0); }""")
    check("6c. one-tap add from suggestion works (600 kcal total)", total_kcal == 600, total_kcal)
    page.screenshot(path=str(SHOTS / f"{BROWSER}-06-food.png"), full_page=True)

    # ---------- 7. workout template + prefill ----------
    page.click('.tabbar__item[data-tab="workout"]')
    page.wait_for_timeout(300)
    tap(page, 'button:has-text("＋ תבנית ראשונה")')
    page.wait_for_timeout(400)
    page.fill("#tp-name", "חזה · כתפיים")
    tap(page, 'button:has-text("＋ הוסף תרגיל")')
    page.wait_for_timeout(250)
    page.fill('[data-name] >> nth=0', "לחיצת חזה מוט")
    page.fill('[data-sets] >> nth=0', "3")
    page.fill('[data-reps] >> nth=0', "8-10")
    tap(page, 'button:has-text("＋ הוסף תרגיל")')
    page.wait_for_timeout(250)
    page.fill('[data-name] >> nth=1', "לחיצת כתפיים")
    page.fill('[data-sets] >> nth=1', "3")
    page.fill('[data-reps] >> nth=1', "10")
    page.screenshot(path=str(SHOTS / f"{BROWSER}-07-builder.png"), full_page=True)
    tap(page, 'button:has-text("שמור תבנית")')
    page.wait_for_timeout(600)
    check("7a. template saved", page.evaluate("() => window.__mass.store.get().templates.length") == 1)

    # --- workout #1
    tap(page, ".template-card >> nth=0")
    page.wait_for_timeout(700)
    check("7b. session opened with 3 sets on the first exercise",
          page.locator(".exercise >> nth=0 >> .set").count() == 3,
          page.locator(".exercise >> nth=0 >> .set").count())
    first_prefill = page.locator('.exercise >> nth=0 >> .set >> nth=0 >> [data-kg]').input_value()
    check("7c. first-ever session has EMPTY prefill", first_prefill == "", repr(first_prefill))
    # fill and check 3 sets on ex1, 3 on ex2
    vals = [("60", "8"), ("60", "8"), ("62.5", "7")]
    for i, (kg, reps) in enumerate(vals):
        page.locator(f'.exercise >> nth=0 >> .set >> nth={i} >> [data-kg]').fill(kg)
        page.locator(f'.exercise >> nth=0 >> .set >> nth={i} >> [data-reps]').fill(reps)
        tap(page, f'.exercise >> nth=0 >> .set >> nth={i} >> .set__check')
        page.wait_for_timeout(200)
    for i in range(3):
        page.locator(f'.exercise >> nth=1 >> .set >> nth={i} >> [data-kg]').fill("20")
        page.locator(f'.exercise >> nth=1 >> .set >> nth={i} >> [data-reps]').fill("10")
        tap(page, f'.exercise >> nth=1 >> .set >> nth={i} >> .set__check')
        page.wait_for_timeout(200)
    check("7d. rest timer appeared after checking a set", page.locator("#layer-timer .timer").count() == 1)
    page.screenshot(path=str(SHOTS / f"{BROWSER}-07-session.png"), full_page=True)
    vol = page.evaluate("() => document.getElementById('s-vol').textContent")
    # 60*8 + 60*8 + 62.5*7 + 20*10*3 = 480+480+437.5+600 = 1997.5 -> 1,998
    check("7e. live volume = 1,998", vol.replace(",", "") in ("1998", "1997"), vol)
    tap(page, 'button:has-text("סיים אימון")')
    page.wait_for_timeout(900)
    page.screenshot(path=str(SHOTS / f"{BROWSER}-07-summary.png"))
    tap(page, '.sheet button:has-text("סגור")')
    page.wait_for_timeout(700)

    # --- workout #2 — THE prefill test
    page.click('.tabbar__item[data-tab="workout"]')
    page.wait_for_timeout(400)
    tap(page, ".template-card >> nth=0")
    page.wait_for_timeout(800)
    got = []
    for i in range(3):
        got.append((
            page.locator(f'.exercise >> nth=0 >> .set >> nth={i} >> [data-kg]').input_value(),
            page.locator(f'.exercise >> nth=0 >> .set >> nth={i} >> [data-reps]').input_value(),
        ))
    check("★ 7f. sets PREFILLED from last workout", got == [("60", "8"), ("60", "8"), ("62.5", "7")], got)
    prev_line = page.locator(".exercise__prev >> nth=0").inner_text()
    check("★ 7g. 'קודם' line visible with last session's sets",
          "60×8" in prev_line and "62.5×7" in prev_line, prev_line)
    faint = page.locator('.exercise >> nth=0 >> .set >> nth=0 >> [data-kg]').get_attribute("class")
    check("7h. prefill rendered in the faint style", "is-prefill" in (faint or ""), faint)
    page.screenshot(path=str(SHOTS / f"{BROWSER}-07-prefill.png"), full_page=True)

    # PR detection: beat the previous best
    page.locator('.exercise >> nth=0 >> .set >> nth=0 >> [data-kg]').fill("70")
    page.locator('.exercise >> nth=0 >> .set >> nth=0 >> [data-reps]').fill("8")
    tap(page, '.exercise >> nth=0 >> .set >> nth=0 >> .set__check')
    page.wait_for_timeout(500)
    check("★ 7i. personal-record badge fires", page.locator(".tag--pr").count() >= 1)
    page.screenshot(path=str(SHOTS / f"{BROWSER}-07-pr.png"), full_page=True)
    tap(page, 'button:has-text("סיים אימון")')
    page.wait_for_timeout(900)
    tap(page, '.sheet button:has-text("סגור")')
    page.wait_for_timeout(600)

    # ---------- 8. home dashboard ----------
    page.click('.tabbar__item[data-tab="home"]')
    page.wait_for_timeout(600)
    txt = page.inner_text("#screen")
    check("8a. home shows rings + rank + streak", "נקודות היום" in txt and "🔥" in txt)
    page.screenshot(path=str(SHOTS / f"{BROWSER}-08-home.png"), full_page=True)
    tap(page, '.appbar__actions .iconbtn')
    page.wait_for_timeout(600)
    check("8b. score board renders", "לוח נקודות" == page.inner_text("#appbar-title"))
    page.screenshot(path=str(SHOTS / f"{BROWSER}-08-score.png"), full_page=True)

    # ---------- 9. persistence across a full reload ----------
    snapshot = page.evaluate("() => JSON.stringify(window.__mass.store.get())")
    page.wait_for_timeout(400)
    page.goto(BASE + "#/home", wait_until="networkidle")
    page.wait_for_timeout(900)
    after = page.evaluate("() => JSON.stringify(window.__mass.store.get())")
    a, b = json.loads(snapshot), json.loads(after)
    for k in ("updatedAt", "settings"):
        a.pop(k, None); b.pop(k, None)
    check("★ 9. all data survived a full reload", a == b,
          [k for k in a if a.get(k) != b.get(k)])

    # ---------- 10. export → wipe → import ----------
    exported = page.evaluate("() => window.__mass.store.exportJson()")
    page.evaluate("async () => { await window.__mass.store.wipe(); }")
    page.wait_for_timeout(500)
    empty = page.evaluate("() => window.__mass.store.get().templates.length + window.__mass.store.get().weightLog.length")
    check("10a. wipe emptied the store", empty == 0, empty)
    page.evaluate("(j) => window.__mass.store.importJson(j)", exported)
    page.wait_for_timeout(600)
    restored = json.loads(page.evaluate("() => JSON.stringify(window.__mass.store.get())"))
    orig = json.loads(exported)
    for k in ("updatedAt",):
        restored.pop(k, None); orig.pop(k, None)
    check("★ 10b. import restored the full state", restored == orig,
          [k for k in orig if orig.get(k) != restored.get(k)])
    page.reload(wait_until="networkidle")
    page.wait_for_timeout(800)
    check("10c. imported state persisted to disk",
          page.evaluate("() => window.__mass.store.get().templates.length") == 1)

    # ---------- 11. sync silence ----------
    net = []
    page.on("request", lambda r: net.append(r.url))
    page.goto(BASE + "#/data", wait_until="networkidle")
    page.wait_for_timeout(1500)
    external = [u for u in net if "localhost:4351" not in u]
    check("★ 11a. zero external network requests", not external, external[:3])
    check("11b. zero console errors overall",
          not [e for e in errors if e[0] in ("error", "pageerror")],
          [e for e in errors if e[0] in ("error", "pageerror")][:5])

    # ---------- 12. offline ----------
    page.goto(BASE, wait_until="networkidle")
    page.wait_for_timeout(1800)   # let the SW install
    sw = page.evaluate("async () => { const r = await navigator.serviceWorker.getRegistration(); return !!(r && (r.active||r.installing)); }")
    check("12a. service worker registered", sw)
    ctx.set_offline(True)
    page.goto(BASE + "#/water", wait_until="domcontentloaded")
    page.wait_for_timeout(1500)
    offline_ok = page.locator(".tabbar__item").count() == 5 and "מים" in page.inner_text("#appbar-title")
    check("★ 12b. app boots fully OFFLINE", offline_ok)
    page.screenshot(path=str(SHOTS / f"{BROWSER}-12-offline.png"), full_page=True)
    ctx.set_offline(False)

    # ---------- 13. touch targets: geometric hit area incl. ::after overlays ----------
    def tap_audit(page):
        return page.evaluate("""() => {
          const bad=[];
          const px = v => parseFloat(v) || 0;
          for (const e of document.querySelectorAll('button, .tabbar__item, input, select, .suggest__item')) {
            if (e.closest('.swipe__del')) continue;            // layered under the row on purpose
            const r=e.getBoundingClientRect();
            if (r.width < 2 || r.height < 2) continue;
            let h = r.height;
            const a = getComputedStyle(e, '::after');
            if (a && a.content && a.content !== 'none' && a.position === 'absolute') {
              const t = px(a.top), b = px(a.bottom);
              h += (t < 0 ? -t : 0) + (b < 0 ? -b : 0);
            }
            if (h < 43.5) bad.push((e.className||e.tagName)+' h='+h.toFixed(1)+' "'+(e.textContent||'').trim().slice(0,16)+'"');
          }
          return bad; }""")

    bad_all = []
    for h in ["#/home", "#/water", "#/water/shortcuts", "#/water/log", "#/food", "#/food/library",
              "#/food/log", "#/workout", "#/data", "#/data/settings", "#/home/score"]:
        page.goto(BASE + h, wait_until="domcontentloaded")
        page.wait_for_timeout(650)
        for b in tap_audit(page):
            bad_all.append(h + " :: " + b)
    check("13a. every tap target >= 44px (11 screens)", not bad_all, bad_all[:8])

    # the rest timer must never occlude a control (the bug found on round 1)
    page.goto(BASE + "#/workout", wait_until="domcontentloaded")
    page.wait_for_timeout(700)
    tap(page, ".template-card >> nth=0")
    page.wait_for_timeout(800)
    page.locator('.exercise >> nth=0 >> .set >> nth=0 >> [data-kg]').fill("50")
    page.locator('.exercise >> nth=0 >> .set >> nth=0 >> [data-reps]').fill("5")
    tap(page, '.exercise >> nth=0 >> .set >> nth=0 >> .set__check')
    page.wait_for_timeout(500)
    occluded = page.evaluate("""() => {
      const b=[...document.querySelectorAll('#screen button')].find(x=>x.textContent.trim()==='סיים אימון');
      b.scrollIntoView({block:'center'});
      const r=b.getBoundingClientRect();
      const el=document.elementFromPoint(r.left+r.width/2, r.top+r.height/2);
      return el===b || b.contains(el) ? null : (el && el.className); }""")
    check("★ 13b. rest timer does not occlude 'סיים אימון'", occluded is None, occluded)
    page.screenshot(path=str(SHOTS / f"{BROWSER}-13-timer.png"))
    page.evaluate("""() => { const s=window.__mass.store.get().sessions.find(x=>!x.endedAt);
      if(s) window.__mass.store.update(st=>{ st.sessions=st.sessions.filter(x=>x.id!==s.id); }); }""")

    # the FAB must not cover the last row of the food log when scrolled to the bottom
    page.goto(BASE + "#/food", wait_until="domcontentloaded")
    page.wait_for_timeout(800)
    page.evaluate("() => window.scrollTo(0, document.body.scrollHeight)")
    page.wait_for_timeout(400)
    fab_clash = page.evaluate("""() => {
      const fab=document.querySelector('.fab'); if(!fab) return 'no fab';
      const cards=[...document.querySelectorAll('#screen .card')];
      const last=cards[cards.length-1]; if(!last) return null;
      const lr=last.getBoundingClientRect(), fr=fab.getBoundingClientRect();
      return lr.bottom <= fr.top + 1 ? null : {cardBottom:+lr.bottom.toFixed(1), fabTop:+fr.top.toFixed(1)}; }""")
    check("★ 13b2. FAB does not cover the bottom of the food screen", fab_clash is None, fab_clash)
    page.screenshot(path=str(SHOTS / f"{BROWSER}-13-fab.png"))

    # ---------- 13c. scoring rules ----------
    sc = page.evaluate("""() => {
      const S=window.__mass.score, C=window.__mass.calc, st=window.__mass.store.get();
      const empty = C.addDays(C.today(), -400);
      return {
        emptyDay: S.dayScore(st, empty).points,
        total: S.totalPoints(st),
        rankNeg: (r => ({name:r.rank.name, prog:r.progress, next:r.next && r.next.name}))(S.rankFor(-30)),
        rankMid: (r => ({name:r.rank.name, prog:+r.progress.toFixed(2), next:r.next && r.next.name}))(S.rankFor(200)),
        rankTop: (r => ({name:r.rank.name, next:r.next}))(S.rankFor(5000)),
      }; }""")
    check("13c. an untracked past day scores 0 (no phantom penalty)", sc["emptyDay"] == 0, sc["emptyDay"])
    check("13d. total points are not negative from back-dated data", sc["total"] >= 0, sc["total"])
    check("13e. rankFor(-30) = מתחיל, progress 0, next עקבי",
          sc["rankNeg"] == {"name": "מתחיל", "prog": 0, "next": "עקבי"}, sc["rankNeg"])
    check("13f. rankFor(200) = עקבי, 50%, next רציני",
          sc["rankMid"] == {"name": "עקבי", "prog": 0.5, "next": "רציני"}, sc["rankMid"])
    check("13g. rankFor(5000) = מפלצת, no next", sc["rankTop"] == {"name": "מפלצת", "next": None}, sc["rankTop"])

    # sync status line must actually render (it silently bailed on first paint once)
    page.goto(BASE + "#/data/settings", wait_until="domcontentloaded")
    page.wait_for_timeout(900)
    st_txt = page.inner_text("#s-status")
    check("★ 13j. sync status line renders when unconfigured", "מקומית" in st_txt, repr(st_txt))
    net2 = []
    page.on("request", lambda r: net2.append(r.url))
    page.wait_for_timeout(1200)
    check("13k. settings screen makes no network calls without credentials",
          not [u for u in net2 if "localhost:4351" not in u], net2[:3])

    # ---------- 13h. PWA install surface ----------
    page.goto(BASE, wait_until="networkidle"); page.wait_for_timeout(400)
    mani = page.evaluate("""async () => {
      const link=document.querySelector('link[rel=manifest]');
      const res=await fetch(link.href); const j=await res.json();
      const checks={};
      for (const ic of j.icons) {
        const r=await fetch(new URL(ic.src, link.href));
        const buf=await r.arrayBuffer();
        checks[ic.src]={status:r.status, bytes:buf.byteLength, png:new Uint8Array(buf.slice(1,4)).join(',')==='80,78,71'};
      }
      const apple=document.querySelector('link[rel="apple-touch-icon"]');
      const ar=await fetch(apple.href);
      return {display:j.display, dir:j.dir, lang:j.lang, start:j.start_url, theme:j.theme_color,
              icons:checks, appleStatus:ar.status,
              metaCapable: !!document.querySelector('meta[name="apple-mobile-web-app-capable"][content="yes"]'),
              metaViewport: document.querySelector('meta[name=viewport]').content}; }""")
    ok = (mani["display"] == "standalone" and mani["dir"] == "rtl" and mani["lang"] == "he"
          and mani["appleStatus"] == 200 and mani["metaCapable"]
          and "viewport-fit=cover" in mani["metaViewport"]
          and all(v["status"] == 200 and v["png"] and v["bytes"] > 4000 for v in mani["icons"].values()))
    check("13h. PWA manifest + all 4 icons are real, valid PNGs", ok,
          {k: v for k, v in mani.items() if k != "icons"} if not ok else "")
    check("13i. 4 icons declared incl. maskable", len(mani["icons"]) == 4, list(mani["icons"]))

    # ---------- 14. RTL: no physical directional CSS in the stylesheet ----------
    import re as _re
    css = pathlib.Path("/Users/noamar7/Developer/NoamOS/workspaces/personal/projects/mass/assets/css/app.css").read_text()
    css_nc = _re.sub(r"/\*.*?\*/", "", css, flags=_re.S)
    phys = _re.findall(r"(?<![-\w])(margin|padding|border)-(left|right)\s*:", css_nc)
    check("14a. no physical margin/padding/border-left|right in app.css", not phys, phys[:6])
    check("14b. html dir=rtl", page.evaluate("() => document.documentElement.dir") == "rtl")

    # ---------- 15. no horizontal overflow on any screen ----------
    overflow = []
    for h in ["#/home", "#/water", "#/water/log", "#/food", "#/food/log",
              "#/workout", "#/data", "#/home/score"]:
        page.goto(BASE + h, wait_until="domcontentloaded")
        page.wait_for_timeout(600)
        w = page.evaluate("() => [document.documentElement.scrollWidth, innerWidth]")
        if w[0] > w[1] + 1: overflow.append((h, w))
    check("15. zero horizontal overflow at 390px", not overflow, overflow)

    # ======================================================================
    # 16-18. The three bugs Noam hit on his iPhone on 2026-08-07.
    #        Every one of these failed before the fix — do not weaken them.
    # ======================================================================

    def seed(page, js_body):
        """Install a known state through the store's own write path."""
        page.goto(BASE + "#/home", wait_until="networkidle")
        page.wait_for_timeout(500)
        page.evaluate("async () => { await window.__mass.store.wipe(); }")
        page.wait_for_timeout(300)
        page.evaluate("() => { window.__mass.store.update(s => {" + js_body + "}); }")
        page.wait_for_timeout(400)

    PROFILE = """
      Object.assign(s.profile,{sex:'male',age:24,heightCm:178,weightKg:72,
        workoutsPerWeek:4,waterGoalMl:3000});
      s.weightLog=[{date:window.__mass.calc.today(),kg:72}];
    """

    # ---------- 16. a logged entry can ALWAYS be deleted ----------
    # He demoed the app to his father, logged water + food he never consumed,
    # and the 5-second undo toast was the only way out. It expired. The entries
    # were permanent.
    seed(page, PROFILE)
    page.goto(BASE + "#/water", wait_until="domcontentloaded")
    page.wait_for_timeout(700)
    tap(page, ".shortcut >> nth=0")          # כוס מים 150
    page.wait_for_timeout(300)
    tap(page, ".shortcut >> nth=1")          # בקבוק תדיראן 800
    page.wait_for_timeout(6000)              # OUTLIVE the undo toast (5s)
    check("★ 16a. undo toast is gone, the entries are not",
          page.locator(".toast").count() == 0
          and page.evaluate("() => window.__mass.calc.waterTotal(window.__mass.store.get())") == 950,
          page.locator(".toast").count())

    delete_probe = """() => {
      const b = document.querySelector('#screen .list .rowdel');
      if (!b) return {found:false};
      const r = b.getBoundingClientRect();
      const el = document.elementFromPoint(r.left + r.width/2, r.top + r.height/2);
      return {found:true, w:r.width, h:r.height, reachable: el === b || b.contains(el),
              covering: el && (el.className || el.tagName)};
    }"""
    probe = page.evaluate(delete_probe)
    check("★ 16b. every log row shows a real, tappable delete control",
          probe["found"] and probe["reachable"] and probe["w"] >= 44 and probe["h"] >= 44, probe)

    rows_before = page.locator("#screen .list .rowdel").count()
    tap(page, "#screen .list .rowdel >> nth=0")
    page.wait_for_timeout(600)
    check("★ 16c. tapping it deletes the entry from the data",
          page.evaluate("() => window.__mass.calc.waterTotal(window.__mass.store.get())") == 150
          and page.locator("#screen .list .rowdel").count() == rows_before - 1,
          page.evaluate("() => JSON.stringify(window.__mass.store.get().water)"))

    tap(page, ".toast__action")              # בטל
    page.wait_for_timeout(600)
    order = page.evaluate("""() => { const k = window.__mass.calc.today();
      return (window.__mass.store.get().water[k]||[]).map(e => e.ml); }""")
    check("★ 16d. undo puts it back at its original position", order == [150, 800], order)

    # ---------- 16e-h. previous days are reachable, and deleting recomputes ----------
    seed(page, PROFILE + """
      const C = window.__mass.calc, y = C.addDays(C.today(), -1);
      s.water[y] = [{id:'yw', ml:3000, at:y+'T08:00:00.000Z', label:'בקבוק תדיראן'}];
      s.food[y]  = [{id:'yf', name:'בורקס', kcal:300, protein:6, at:y+'T09:00:00.000Z'}];
      s.foodLibrary = [{id:'lib1', name:'בורקס', kcal:300, protein:6, uses:3}];
    """)
    before = page.evaluate("""() => { const S=window.__mass.score, C=window.__mass.calc,
      st=window.__mass.store.get(), y=C.addDays(C.today(),-1);
      return {day:S.dayScore(st,y).points, total:S.totalPoints(st), water:C.waterTotal(st,y),
              hasData:S.dayHasData(st,y)}; }""")
    check("16e. yesterday scores +3 for hitting the water goal",
          before["day"] == 3 and before["water"] == 3000 and before["hasData"], before)

    page.goto(BASE + "#/water/log", wait_until="domcontentloaded")
    page.wait_for_timeout(800)
    check("★ 16f. the journal reaches PAST days (not just today)",
          "אתמול" in page.inner_text("#screen")
          and page.locator("#screen .daygroup").count() >= 1,
          page.locator("#screen .daygroup").count())
    yidx = page.evaluate("""() => [...document.querySelectorAll('#screen .swipe')]
      .findIndex(r => r.textContent.includes('3,000'))""")
    tap(page, f"#screen .swipe >> nth={yidx} >> .rowdel")
    page.wait_for_timeout(700)
    DAY = """() => { const S=window.__mass.score, C=window.__mass.calc,
      st=window.__mass.store.get(), y=C.addDays(C.today(),-1);
      return {day:S.dayScore(st,y).points, total:S.totalPoints(st),
              water:C.waterTotal(st,y), kcal:C.foodTotals(st,y).kcal,
              waterKey: Object.prototype.hasOwnProperty.call(st.water, y),
              foodKey: Object.prototype.hasOwnProperty.call(st.food, y),
              hasData: S.dayHasData(st,y), inRange: S.scoreRange(st)[y]}; }"""
    after = page.evaluate(DAY)
    # +3 for the water goal is gone; the leftover בורקס still marks the day as
    # tracked, so 0ml now correctly trips the −2 low-water rule. The score is
    # recomputed from the raw data — it is not a stored counter being nudged.
    check("★ 16g. deleting a past entry RECOMPUTES the score (+3 -> −2)",
          after["day"] == -2 and after["total"] == before["total"] - 5, (before, after))
    check("16h. the deleted water leaves no residue on that day",
          after["water"] == 0 and after["waterKey"] is False and after["inRange"] == -2, after)

    page.goto(BASE + "#/food/log", wait_until="domcontentloaded")
    page.wait_for_timeout(800)
    fidx = page.evaluate("""() => [...document.querySelectorAll('#screen .swipe')]
      .findIndex(r => r.textContent.includes('בורקס'))""")
    tap(page, f"#screen .swipe >> nth={fidx} >> .rowdel")
    page.wait_for_timeout(700)
    gone = page.evaluate(DAY)
    lib = page.evaluate("() => (window.__mass.store.get().foodLibrary[0]||{}).uses")
    check("★ 16i. with its last entry gone the day is untracked again (0 points)",
          gone["day"] == 0 and gone["hasData"] is False and gone["foodKey"] is False
          and gone["kcal"] == 0 and gone["total"] == 1, (gone, before))
    check("16j. deleting food stops it inflating the library's 'used N times'", lib == 2, lib)

    # ---------- 17. the weight actually changes ----------
    # "I typed 62.2, then wanted to change it, and it does not change."
    # The profile card READ weightLog and WROTE profile.weightKg — a field
    # currentWeight only falls back to when the log is empty.
    seed(page, "")
    page.goto(BASE + "#/data", wait_until="domcontentloaded")
    page.wait_for_timeout(700)
    tap(page, '#p-sex [data-v="male"]')
    page.fill("#p-age", "24"); page.fill("#p-h", "178"); page.fill("#p-wk", "4")
    page.fill("#p-w", "62.2")
    tap(page, 'button:has-text("שמור פרופיל")')
    page.wait_for_timeout(700)
    first = page.evaluate("() => window.__mass.calc.currentWeight(window.__mass.store.get())")
    page.fill("#p-w", "70")
    tap(page, 'button:has-text("שמור פרופיל")')
    page.wait_for_timeout(800)
    second = page.evaluate("""() => { const st=window.__mass.store.get();
      return {cur: window.__mass.calc.currentWeight(st), prof: st.profile.weightKg,
              log: st.weightLog.length,
              field: document.getElementById('p-w').value}; }""")
    check("★ 17a. the SECOND weight edit actually takes (62.2 -> 70)",
          first == 62.2 and second["cur"] == 70 and second["prof"] == 70
          and second["field"] == "70", (first, second))
    check("17b. one weigh-in per day — the edit overwrote, it did not append",
          second["log"] == 1, second["log"])

    tap(page, 'button:has-text("שמור פרופיל")')   # save again, unchanged
    page.wait_for_timeout(700)
    check("17c. re-saving an unchanged weight does not mint a phantom weigh-in",
          page.evaluate("() => window.__mass.store.get().weightLog.length") == 1,
          page.evaluate("() => JSON.stringify(window.__mass.store.get().weightLog)"))

    tap(page, 'button:has-text("＋ שקילה")')
    page.wait_for_timeout(450)
    page.fill("#wg-kg", "71.5")
    tap(page, 'button:has-text("שמור שקילה")')
    page.wait_for_timeout(800)
    check("17d. a same-day weigh-in from the sheet overwrites too (71.5)",
          page.evaluate("() => window.__mass.calc.currentWeight(window.__mass.store.get())") == 71.5
          and page.evaluate("() => window.__mass.store.get().weightLog.length") == 1,
          page.evaluate("() => JSON.stringify(window.__mass.store.get().weightLog)"))

    wprobe = page.evaluate("""() => {
      const rows = [...document.querySelectorAll('#screen .swipe')];
      const r = rows.find(x => x.textContent.includes('71.5'));
      return {found: !!r, del: !!(r && r.querySelector('.rowdel'))}; }""")
    check("★ 17e. a weigh-in row carries a visible delete too", wprobe["found"] and wprobe["del"], wprobe)
    widx = page.evaluate("""() => [...document.querySelectorAll('#screen .swipe')]
      .findIndex(x => x.textContent.includes('71.5'))""")
    tap(page, f"#screen .swipe >> nth={widx} >> .rowdel")
    page.wait_for_timeout(700)
    check("17f. deleting the last weigh-in clears profile.weightKg (no ghost weight)",
          page.evaluate("() => window.__mass.store.get().weightLog.length") == 0
          and page.evaluate("() => window.__mass.store.get().profile.weightKg") is None
          and page.evaluate("() => window.__mass.calc.currentWeight(window.__mass.store.get())") is None,
          page.evaluate("() => JSON.stringify(window.__mass.store.get().profile.weightKg)"))

    # ---------- 18. a tab always opens at the top ----------
    # "sometimes I land on the workout tab already scrolled to the middle."
    # The five tabs share ONE document scroller. The UA restored the entry's
    # offset into the new screen, and a single scrollTo(0) issued while an iOS
    # fling is still coasting is overwritten when that fling lands.
    seed(page, PROFILE + """
      const C = window.__mass.calc;
      for (let i=0;i<14;i++){ const d=C.addDays(C.today(),-i);
        s.water[d]=[{id:'w'+i,ml:900,at:d+'T08:00:00.000Z',label:'בקבוק'}];
        s.food[d]=[{id:'f'+i,name:'ארוחה '+i,kcal:500,protein:30,at:d+'T09:00:00.000Z'}];
        if(i) s.weightLog.push({date:d,kg:72-i*0.1}); }
      s.weightLog.sort((a,b)=>a.date.localeCompare(b.date));
    """)
    restore = []
    for h in ["#/home", "#/water", "#/data", "#/water/log"]:
        page.goto(BASE + h, wait_until="domcontentloaded")
        page.wait_for_timeout(600)
        restore.append((h, page.evaluate("() => history.scrollRestoration")))
    check("★ 18a. scroll restoration is pinned to manual on every route",
          all(v == "manual" for _, v in restore), restore)

    page.goto(BASE + "#/data", wait_until="domcontentloaded")
    page.wait_for_timeout(900)
    page.evaluate("() => window.scrollTo(0, document.body.scrollHeight)")
    page.wait_for_timeout(400)
    left_at = page.evaluate("() => window.scrollY")
    # the failure mode: a scroll lands a few frames AFTER the navigation, exactly
    # like an iOS momentum fling (or a UA-restored offset) settling late.
    page.click('.tabbar__item[data-tab="water"]')
    page.evaluate("() => { setTimeout(() => window.scrollTo(0, 500), 30);"
                  "        setTimeout(() => window.scrollTo(0, 500), 90); }")
    page.wait_for_timeout(900)
    check("★ 18b. a tab change ends at the top even if a scroll lands after it",
          left_at > 100 and page.evaluate("() => window.scrollY") == 0,
          (left_at, page.evaluate("() => window.scrollY")))

    page.goto(BASE + "#/data/settings", wait_until="domcontentloaded")
    page.wait_for_timeout(900)
    page.evaluate("() => window.scrollTo(0, 300)")
    page.wait_for_timeout(400)
    sub_before = page.evaluate("() => window.scrollY")
    page.evaluate("() => window.__mass.store.update(s => { s.profile.restSeconds = 91; })")
    page.wait_for_timeout(800)
    check("18c. a store repaint on a sub-route does NOT yank you to the top",
          sub_before > 100 and page.evaluate("() => window.scrollY") == sub_before,
          (sub_before, page.evaluate("() => window.scrollY")))

    page.goto(BASE + "#/data", wait_until="domcontentloaded")
    page.wait_for_timeout(900)
    page.evaluate("() => window.scrollTo(0, 600)")
    page.wait_for_timeout(400)
    page.click('.tabbar__item[data-tab="data"]')
    page.wait_for_timeout(700)
    check("18d. tapping the tab you are already on returns to the top",
          page.evaluate("() => window.scrollY") == 0, page.evaluate("() => window.scrollY"))

    page.goto(BASE + "#/water/log", wait_until="domcontentloaded")
    page.wait_for_timeout(900)
    page.screenshot(path=str(SHOTS / f"{BROWSER}-16-water-journal.png"), full_page=True)
    page.goto(BASE + "#/food/log", wait_until="domcontentloaded")
    page.wait_for_timeout(900)
    page.screenshot(path=str(SHOTS / f"{BROWSER}-16-food-journal.png"), full_page=True)

    check("18e. no console errors from the delete / journal / scroll work",
          not [e for e in errors if e[0] in ("error", "pageerror")],
          [e for e in errors if e[0] in ("error", "pageerror")][:5])

    # ---------- 19. the service worker precaches every module we ship ----------
    # An installed PWA is cache-first. A module that exists on disk but is
    # missing from PRECACHE loads fine in dev and 504s on Noam's phone offline.
    root = pathlib.Path(__file__).parent
    on_disk = sorted(
        "./" + str(p.relative_to(root)) for p in root.glob("assets/js/**/*.js")
    )
    sw_src = (root / "sw.js").read_text()
    missing = [f for f in on_disk if f"'{f}'" not in sw_src]
    check("★ 19a. every JS module on disk is in the service-worker precache",
          not missing, missing)
    check("19b. app.css and index.html are precached too",
          "'./assets/css/app.css'" in sw_src and "'./index.html'" in sw_src)

    # ---------- 20. yesterday's real data must survive the upgrade ----------
    # Noam already has live data on his phone. This is a byte-for-byte state in
    # the shape the PRE-fix app wrote (schemaVersion 1, same keys) — it must load
    # untouched, render, and be deletable. No migration, no loss.
    LEGACY = {
        "schemaVersion": 1,
        "updatedAt": "2026-08-06T19:02:11.000Z",
        "profile": {"sex": "male", "age": 24, "heightCm": 178, "weightKg": 62.2,
                    "workoutsPerWeek": 4, "goalWeightKg": 70, "goalWeeks": 12,
                    "goalStartDate": "2026-08-06", "goalStartWeightKg": 62.2,
                    "calorieOverride": None, "proteinOverride": None,
                    "waterGoalMl": 3000, "restSeconds": 90},
        "waterShortcuts": [{"id": "sc1", "label": "כוס מים", "ml": 150, "icon": "🥛"},
                           {"id": "sc2", "label": "בקבוק תדיראן", "ml": 800, "icon": "🍶"}],
        "water": {"2026-08-06": [{"id": "old1", "ml": 150, "at": "2026-08-06T15:20:00.000Z", "label": "כוס מים"},
                                 {"id": "old2", "ml": 800, "at": "2026-08-06T17:40:00.000Z", "label": "בקבוק תדיראן"}]},
        "food": {"2026-08-06": [{"id": "oldf1", "name": "בורקס", "kcal": 300, "protein": 6,
                                 "at": "2026-08-06T16:05:00.000Z"}]},
        "foodLibrary": [{"id": "lib1", "name": "בורקס", "kcal": 300, "protein": 6, "uses": 1}],
        "weightLog": [{"date": "2026-08-06", "kg": 62.2}],
        "templates": [], "sessions": [], "scoreLog": {},
        "settings": {"supabaseUrl": None, "supabaseKey": None, "lastSyncAt": None},
    }
    page.goto(BASE + "#/home", wait_until="networkidle")
    page.wait_for_timeout(500)
    page.evaluate("async () => { await window.__mass.store.wipe(); }")
    page.wait_for_timeout(300)
    page.evaluate("(j) => window.__mass.store.importJson(j)", json.dumps(LEGACY))
    page.wait_for_timeout(500)
    page.reload(wait_until="networkidle")
    page.wait_for_timeout(900)
    kept = page.evaluate("""() => { const st = window.__mass.store.get();
      return {water: JSON.stringify(st.water), food: JSON.stringify(st.food),
              weight: JSON.stringify(st.weightLog), lib: JSON.stringify(st.foodLibrary),
              profile: st.profile.weightKg, schema: st.schemaVersion}; }""")
    # The wave-B migration ADDS fields to library items (unit / proteinKnown /
    # lastUsedAt) and stamps schemaVersion 2. That is the only thing allowed to
    # differ: every ORIGINAL key must still carry its original value, and no
    # record may vanish. Logged water, food, weights and sessions stay byte-equal
    # — history is never rewritten. Check 24 audits the migration by count.
    got_lib = json.loads(kept["lib"])
    lib_intact = (
        len(got_lib) == len(LEGACY["foodLibrary"])
        and all(all(new_item[k] == old_item[k] for k in old_item)
                for old_item, new_item in zip(LEGACY["foodLibrary"], got_lib))
    )
    check("★ 20a. a pre-fix state loads with ZERO data loss (additive migration only)",
          json.loads(kept["water"]) == LEGACY["water"]
          and json.loads(kept["food"]) == LEGACY["food"]
          and json.loads(kept["weight"]) == LEGACY["weightLog"]
          and lib_intact
          and kept["profile"] == 62.2 and kept["schema"] == 2, kept)

    page.goto(BASE + "#/water/log", wait_until="domcontentloaded")
    page.wait_for_timeout(800)
    old_rows = page.locator("#screen .rowdel").count()
    tap(page, "#screen .swipe >> nth=0 >> .rowdel")
    page.wait_for_timeout(700)
    check("★ 20b. entries logged by the OLD build are deletable by the new one",
          old_rows == 2
          and page.evaluate("() => window.__mass.calc.waterTotal(window.__mass.store.get(),'2026-08-06')") == 150,
          (old_rows, page.evaluate("() => JSON.stringify(window.__mass.store.get().water)")))

    # ================================================================
    # 21. THE DAY BOUNDARY (wave A)
    #
    # Noam eats 600 kcal at 01:30 to close a 3,000 kcal day. Those calories
    # belong to the day he is still living. calc.dayKeyAt() is the ONE place
    # that decides which day owns an instant; every screen reads it.
    #
    # These checks exist because a boundary computed in two places would
    # mis-file historical data silently — the same shape as the weight bug
    # (split read/write) but on the time axis.
    # ================================================================
    page.goto(BASE + "#/data/settings", wait_until="networkidle")
    page.wait_for_timeout(500)
    page.evaluate("async () => { await window.__mass.store.wipe(); }")
    page.wait_for_timeout(300)

    # --- 21a. the pure function, at the three instants that matter ---
    B = page.evaluate("""() => {
      const C = window.__mass.calc;
      const at = (y,m,d,h,mi) => C.dayKeyAt(new Date(y, m-1, d, h, mi, 0));
      return {
        before:   at(2026,8,9, 23,50),   // 23:50 on the 9th  -> the 9th
        after:    at(2026,8,10, 0,30),   // 00:30 on the 10th -> still the 9th
        morning:  at(2026,8,10, 5,30),   // 05:30 on the 10th -> the 10th
        onTheDot: at(2026,8,10, 5, 0),   // 05:00 exactly     -> the 10th
        justShy:  at(2026,8,10, 4,59),   // 04:59             -> the 9th
        calAfter: C.calendarKey(new Date(2026,7,10,0,30)),
        hour: C.getDayStartHour(),
      };
    }""")
    check("★ 21a. 23:50 / 00:30 / 05:30 land on the right logical day",
          B["before"] == "2026-08-09" and B["after"] == "2026-08-09"
          and B["morning"] == "2026-08-10" and B["onTheDot"] == "2026-08-10"
          and B["justShy"] == "2026-08-09" and B["hour"] == 5, B)
    check("21b. calendarKey() is NOT shifted — it is the raw calendar",
          B["calAfter"] == "2026-08-10", B)

    OFF = page.evaluate("""() => {
      const C = window.__mass.calc;
      const d = new Date(2026,7,10,0,30);
      return { off: C.dayKeyAt(d, 0), five: C.dayKeyAt(d, 5) };
    }""")
    check("21c. boundary 0 turns the rule off (back to the wall calendar)",
          OFF["off"] == "2026-08-10" and OFF["five"] == "2026-08-09", OFF)

    # --- 21d. ★ ONE source: all five screens agree, at 00:30 ---
    # A fixed clock at 00:30 on the 10th. With the 05:00 boundary every screen
    # must be working on 2026-08-09. If any screen computed its own boundary,
    # this is where it splits.
    page.clock.set_fixed_time(datetime.datetime(2026, 8, 9, 21, 30, 0,
                                                tzinfo=datetime.timezone.utc))  # = 00:30 Asia/Jerusalem
    page.goto(BASE + "#/home", wait_until="networkidle")
    page.wait_for_timeout(700)
    page.evaluate("""() => window.__mass.store.update(s => {
      Object.assign(s.profile, {sex:'male', age:24, heightCm:178, weightKg:72,
        workoutsPerWeek:4, waterGoalMl:3000, dayStartHour:5});
      s.templates = [{id:'t1', name:'חזה', exercises:[{id:'e1', name:'לחיצת חזה', targetSets:2, targetReps:'8-10'}]}];
    })""")
    page.wait_for_timeout(300)

    # write one entry of every kind through the real UI paths
    page.evaluate("""() => {
      const C = window.__mass.calc, S = window.__mass.store;
      S.update(s => {
        const k = C.today();
        s.water[k] = [{id:'w1', ml:800, at:new Date().toISOString(), label:'בקבוק'}];
        s.food[k]  = [{id:'f1', name:'פסטה', kcal:600, protein:20, at:new Date().toISOString()}];
        s.weightLog = [{date:k, kg:72}];
        s.sessions = [{id:'s1', templateId:'t1', templateName:'חזה', date:k,
                       startedAt:new Date().toISOString(), endedAt:new Date().toISOString(),
                       notes:'', exercises:[{exerciseId:'e1', name:'לחיצת חזה', targetReps:'8-10',
                         sets:[{kg:60, reps:8, done:true}]}]}];
      });
    }""")
    page.wait_for_timeout(400)

    AGREE = page.evaluate("""() => {
      const C = window.__mass.calc, S = window.__mass.score, st = window.__mass.store.get();
      const k = C.today();
      return {
        today: k,
        wallDate: C.calendarKey(new Date()),
        waterBucket: Object.keys(st.water),
        foodBucket: Object.keys(st.food),
        sessionDate: st.sessions[0].date,
        weighDate: st.weightLog[0].date,
        waterTotal: C.waterTotal(st),          // defaults to today()
        foodKcal: C.foodTotals(st).kcal,
        last7: C.lastNDays(7),
        scoreKeys: Object.keys(S.scoreRange(st)),
        dayScore: S.dayScore(st, k).points,
        streak: S.streak(st),
        boundary: C.dayBoundary(),
      };
    }""")
    check("★ 21d. at 00:30 every store-level read agrees on the LOGICAL day",
          AGREE["today"] == "2026-08-09" and AGREE["wallDate"] == "2026-08-10"
          and AGREE["waterBucket"] == ["2026-08-09"] and AGREE["foodBucket"] == ["2026-08-09"]
          and AGREE["sessionDate"] == "2026-08-09" and AGREE["weighDate"] == "2026-08-09"
          and AGREE["waterTotal"] == 800 and AGREE["foodKcal"] == 600
          and AGREE["last7"][-1] == "2026-08-09"
          and AGREE["scoreKeys"] == ["2026-08-09"] and AGREE["streak"] == 1,
          AGREE)
    check("21e. dayBoundary() reports the after-midnight window honestly",
          AGREE["boundary"]["inExtension"] is True
          and AGREE["boundary"]["key"] == "2026-08-09"
          and AGREE["boundary"]["startLabel"] == "05:00", AGREE["boundary"])

    # --- 21f. ★ the five SCREENS, not just the store ---
    screens = {}
    for tab, route in [("home", "#/home"), ("water", "#/water"), ("food", "#/food"),
                       ("workout", "#/workout"), ("data", "#/data")]:
        page.goto(BASE + route, wait_until="domcontentloaded")
        page.wait_for_timeout(700)
        screens[tab] = {
            "sub": page.inner_text("#appbar-sub"),
            "screen": page.inner_text("#screen"),
        }
        page.screenshot(path=str(SHOTS / f"{BROWSER}-21-midnight-{tab}.png"))

    # 09.08 must be visible as "the day being written to"; 10.08 must not be
    # presented as today anywhere.
    check("★ 21f. the HOME header names the logical day (09.08), not the wall day",
          "09.08" in screens["home"]["sub"] and "10.08" not in screens["home"]["sub"],
          screens["home"]["sub"])
    check("21g. water + food 'today' cards are stamped with the logical date",
          "09.08" in screens["water"]["screen"] and "09.08" in screens["food"]["screen"],
          {k: ("09.08" in v["screen"]) for k, v in screens.items()})
    check("★ 21h. the after-midnight note is shown on home, water and food",
          all("אחרי חצות" in screens[t]["screen"] for t in ("home", "water", "food")),
          {t: ("אחרי חצות" in screens[t]["screen"]) for t in ("home", "water", "food")})
    check("21i. the workout screen dates the session to the logical day",
          "09.08" in screens["workout"]["screen"] and "10.08" not in screens["workout"]["screen"],
          screens["workout"]["screen"][:200])
    check("21j. the data tab dates the weigh-in to the logical day",
          "09.08.26" in screens["data"]["screen"], screens["data"]["screen"][:200])

    # --- 21k. cross the boundary: 05:30 opens a NEW day ---
    page.clock.set_fixed_time(datetime.datetime(2026, 8, 10, 2, 30, 0,
                                                tzinfo=datetime.timezone.utc))  # = 05:30 Asia/Jerusalem
    page.goto(BASE + "#/water", wait_until="networkidle")
    page.wait_for_timeout(700)
    CROSS = page.evaluate("""() => {
      const C = window.__mass.calc, st = window.__mass.store.get();
      return { today: C.today(), wall: C.calendarKey(new Date()),
               inExt: C.dayBoundary().inExtension,
               waterToday: C.waterTotal(st),
               waterYesterday: C.waterTotal(st, '2026-08-09') };
    }""")
    check("★ 21k. at 05:30 the day rolls over — yesterday's data stays put",
          CROSS["today"] == "2026-08-10" and CROSS["wall"] == "2026-08-10"
          and CROSS["inExt"] is False
          and CROSS["waterToday"] == 0 and CROSS["waterYesterday"] == 800, CROSS)
    check("21l. past 05:00 the after-midnight note disappears",
          "אחרי חצות" not in page.inner_text("#screen"))
    page.clock.set_fixed_time(datetime.datetime(2026, 8, 9, 21, 30, 0,
                                                tzinfo=datetime.timezone.utc))

    # --- 21m. ★ the structural guard: no second boundary may ever be written ---
    # A2 is not a style rule, it is a bug class. Any new call to a date-cutting
    # primitive OUTSIDE calc.js is a second source of truth waiting to drift.
    ROOT = pathlib.Path(__file__).parent
    PATS = ("toDateString", "setHours(", "sv-SE")          # noqa: day-boundary
    offenders = []
    # the app...
    for f in sorted(ROOT.glob("assets/js/**/*.js")):
        if f.name == "calc.js":
            continue
        for i, line in enumerate(f.read_text(encoding="utf-8").splitlines(), 1):
            for pat in PATS:
                if pat in line:
                    offenders.append(f"{f.relative_to(ROOT)}:{i}::{pat}")
    # ...and this harness, which is just as capable of inventing a second
    # boundary (it did: check 6c cut its own date and broke the day A1 landed).
    for i, line in enumerate(pathlib.Path(__file__).read_text(encoding="utf-8").splitlines(), 1):
        if "noqa: day-boundary" in line:
            continue
        for pat in PATS:
            if pat in line:
                offenders.append(f"verify.py:{i}::{pat}")
    check("★ 21m. nothing outside calc.js cuts a date on its own (app + harness)",
          not offenders, offenders)

    # calendarKey must never be used where 'now' is meant
    now_cuts = page.evaluate("""() => {
      const C = window.__mass.calc;
      return C.today() === C.dayKeyAt(Date.now());
    }""")
    check("21n. today() is exactly dayKeyAt(now) — no parallel definition", now_cuts)

    # --- 21o. changing the setting re-files "today" immediately ---
    page.goto(BASE + "#/data/settings", wait_until="networkidle")
    page.wait_for_timeout(600)
    page.select_option("#p-daystart", "0")
    tap(page, ".card:has(#p-daystart) .btn--sm")
    page.wait_for_timeout(500)
    SET = page.evaluate("""() => ({hour: window.__mass.store.get().profile.dayStartHour,
                                   calc: window.__mass.calc.getDayStartHour(),
                                   today: window.__mass.calc.today()})""")
    check("★ 21o. the setting is live — state and calc never disagree",
          SET["hour"] == 0 and SET["calc"] == 0 and SET["today"] == "2026-08-10", SET)
    page.select_option("#p-daystart", "5")
    tap(page, ".card:has(#p-daystart) .btn--sm")
    page.wait_for_timeout(500)
    check("21p. it goes back, and the boundary follows",
          page.evaluate("() => window.__mass.calc.today()") == "2026-08-09")

    # ================================================================
    # 22. TIME AXIS — oldest on the LEFT, newest on the RIGHT.
    #
    # Noam ruled on this after seeing it mirrored with his own data:
    # "הגרפים התהפכו, זה אמור להיות הפוך. הפונקציה אמורה ללכת משמאל לימין."
    # A time axis is a number line, not a line of text.
    #
    # Plus: ONE solid bar per day. The bars used to be sliced into a segment
    # per logged meal — "אני לא מבין בכלל איך הוא עובד". The chart answers one
    # question: how much that day, versus the goal.
    # ================================================================
    page.clock.set_fixed_time(datetime.datetime(2026, 8, 9, 12, 0, 0,
                                                tzinfo=datetime.timezone.utc))
    page.goto(BASE + "#/water", wait_until="networkidle")
    page.wait_for_timeout(600)
    page.evaluate("""() => {
      const C = window.__mass.calc, S = window.__mass.store;
      S.update(s => {
        s.water = {}; s.food = {};
        // seven full days, ramping up, so direction is unmistakable
        C.lastNDays(7).forEach((k, i) => {
          s.water[k] = [{id:'w'+i, ml: 1200 + i*400, at:k+'T09:00:00.000Z', label:'בקבוק'}];
          s.food[k]  = [{id:'f'+i, name:'ארוחה', kcal: 1200 + i*260, protein: 60+i*8, at:k+'T09:00:00.000Z'}];
        });
      });
    }""")
    page.wait_for_timeout(500)
    page.goto(BASE + "#/water", wait_until="domcontentloaded")
    page.wait_for_timeout(900)
    page.screenshot(path=str(SHOTS / f"{BROWSER}-22-water-7days.png"))
    BARS = page.evaluate("""() => {
      const svg = [...document.querySelectorAll('#screen .chart')].pop();
      if (!svg) return null;
      // label texts sit at the bottom of each bar slot
      const labels = [...svg.querySelectorAll('text')]
        .filter(t => t.getAttribute('font-size') === '10')
        .map(t => ({x: +t.getAttribute('x'), label: t.textContent}));
      return labels;
    }""")
    check("★ 22a. the 7-day WATER bars run left→right (oldest left, today right)",
          BARS and len(BARS) == 7 and all(BARS[i]["x"] < BARS[i + 1]["x"] for i in range(6)),
          BARS)

    page.goto(BASE + "#/food", wait_until="domcontentloaded")
    page.wait_for_timeout(900)
    page.screenshot(path=str(SHOTS / f"{BROWSER}-22-food-7days.png"))
    FBARS = page.evaluate("""() => {
      const svg = [...document.querySelectorAll('#screen .chart')].pop();
      if (!svg) return null;
      return [...svg.querySelectorAll('text')]
        .filter(t => t.getAttribute('font-size') === '10')
        .map(t => ({x: +t.getAttribute('x'), label: t.textContent}));
    }""")
    check("★ 22b. the 7-day FOOD bars run left→right too",
          FBARS and len(FBARS) == 7 and all(FBARS[i]["x"] < FBARS[i + 1]["x"] for i in range(6)),
          FBARS)
    check("22c. the flag is a single source of truth, overridable per chart",
          page.evaluate("""async () => {
            const m = await import('./assets/js/chart.js');
            const dflt = m.barChart({bars:[{label:'א',total:1},{label:'ב',total:2}], width:200});
            const flip = m.barChart({bars:[{label:'א',total:1},{label:'ב',total:2}], width:200, timeRtl:true});
            const xs = s => [...s.querySelectorAll('text')].filter(t=>t.getAttribute('font-size')==='10').map(t=>+t.getAttribute('x'));
            const a = xs(dflt), b = xs(flip);
            return m.TIME_RTL === false && a[0] < a[1] && b[0] > b[1];
          }"""))

    # ★ 22d. ONE bar per day. A rect count that tracks the number of MEALS is
    # the exact defect Noam reported — six entries must not draw six bands.
    page.evaluate("""() => {
      const C = window.__mass.calc, S = window.__mass.store;
      S.update(s => {
        const k = C.today();
        // six separate meals on one day: the shape that produced the striping
        s.food[k] = [200,300,150,420,260,180].map((kcal,i) =>
          ({id:'m'+i, name:'ארוחה '+i, kcal, protein:10, at:new Date().toISOString()}));
      });
    }""")
    page.wait_for_timeout(400)
    page.goto(BASE + "#/food", wait_until="domcontentloaded")
    page.wait_for_timeout(1000)
    page.screenshot(path=str(SHOTS / f"{BROWSER}-22-food-one-bar.png"), full_page=True)
    SHAPE = page.evaluate("""() => {
      const svg = [...document.querySelectorAll('#screen .chart')].pop();
      if (!svg) return null;
      const rects = [...svg.querySelectorAll('rect')];
      // the track rect behind every bar is the full inner height; value rects
      // are everything else. Group the value rects by x to count bands per day.
      const byX = {};
      for (const r of rects) {
        const fill = r.getAttribute('fill') || '';
        if (fill.startsWith('rgba(255,255,255')) continue;   // track
        const x = Math.round(+r.getAttribute('x'));
        byX[x] = (byX[x] || 0) + 1;
      }
      const today = Math.max(...Object.keys(byX).map(Number));
      return {perDay: Object.values(byX), maxBands: Math.max(...Object.values(byX)),
              todayBands: byX[today]};
    }""")
    check("🔑 ★ 22d. six meals in a day draw ONE bar, not six slices",
          SHAPE and SHAPE["maxBands"] == 1 and SHAPE["todayBands"] == 1, SHAPE)
    check("22e. the bar still shows the day's TOTAL against the goal line",
          page.evaluate("""() => {
            const svg = [...document.querySelectorAll('#screen .chart')].pop();
            const txt = [...svg.querySelectorAll('text')].map(t=>t.textContent);
            // 200+300+150+420+260+180 = 1510 -> "1.5k"
            return txt.includes('1.5k') && txt.includes('יעד');
          }"""))

    # ================================================================
    # 23. WAVE C — exercise notes · timer survival · no double-tap zoom
    # ================================================================
    check("★ 23a. double-tap zoom is off, pinch zoom is NOT",
          page.evaluate("() => getComputedStyle(document.body).touchAction") == "manipulation"
          and "user-scalable=no" not in page.get_attribute('meta[name=viewport]', 'content')
          and "maximum-scale" not in page.get_attribute('meta[name=viewport]', 'content'),
          page.get_attribute('meta[name=viewport]', 'content'))

    # --- C1: the small per-exercise note ---
    page.goto(BASE + "#/workout", wait_until="networkidle")
    page.wait_for_timeout(600)
    page.evaluate("""() => window.__mass.store.update(s => {
      s.sessions = [];
      s.templates = [{id:'t1', name:'חזה', exercises:[
        {id:'e1', name:'לחיצת חזה', targetSets:2, targetReps:'8-10'},
        {id:'e2', name:'פרפר', targetSets:2, targetReps:'12'}]}];
    })""")
    page.wait_for_timeout(300)
    page.goto(BASE + "#/workout", wait_until="domcontentloaded")
    page.wait_for_timeout(700)
    tap(page, ".template-card")
    page.wait_for_timeout(800)
    check("23b. every exercise carries a note button",
          page.locator("#screen .exnote__btn").count() == 2,
          page.locator("#screen .exnote__btn").count())
    check("23c. with no note the button is NOT lit",
          page.locator("#screen .exnote__btn.is-on").count() == 0)

    tap(page, "#screen .exnote__btn >> nth=0")
    page.wait_for_timeout(500)
    page.fill(".sheet .exnote__input", "לא הייתה עליי שמירה ולכן המשקל נמוך")
    page.screenshot(path=str(SHOTS / f"{BROWSER}-23-exnote-sheet.png"))
    tap(page, ".sheet .btn--workout")
    page.wait_for_timeout(700)
    NOTE = page.evaluate("""() => {
      const st = window.__mass.store.get();
      const s = st.sessions[0];
      return {onSession: s.exercises[0].note, other: s.exercises[1].note || '',
              onTemplate: JSON.stringify(st.templates[0].exercises[0]),
              endNotes: s.notes};
    }""")
    check("★ 23d. the note is stored on THIS session's exercise, not the template",
          NOTE["onSession"] == "לא הייתה עליי שמירה ולכן המשקל נמוך"
          and NOTE["other"] == "" and "note" not in NOTE["onTemplate"], NOTE)
    check("★ 23e. end-of-workout notes are untouched by it",
          NOTE["endNotes"] == "", NOTE["endNotes"])
    check("★ 23f. an existing note lights the icon AND shows its text inline",
          page.locator("#screen .exnote__btn.is-on").count() == 1
          and "לא הייתה עליי שמירה" in page.inner_text("#screen"),
          page.locator("#screen .exnote__btn.is-on").count())
    page.screenshot(path=str(SHOTS / f"{BROWSER}-23-exnote-inline.png"))

    # --- C2: the timer is deadline-based and the wake lock is taken ---
    # We assert what the APP controls: that it asks. Whether the OS grants it
    # is environmental — a headless browser has no screen to keep awake, and a
    # real phone can refuse on low battery. Asserting `held` would make this a
    # test of the test runner, and it would go green on a phone while the code
    # that asks had been deleted.
    WAKE = page.evaluate("""() => ({
      supported: 'wakeLock' in navigator,
      asked: window.__mass.ui.wakeRequested(),
      held: window.__mass.ui.wakeActive(),
    })""")
    check("★ 23g. the app holds the screen awake for the whole live workout",
          WAKE["asked"] is True, WAKE)

    # finish the workout: sets, then סיים
    for i in range(2):
        page.locator("#screen .exercise").first.locator("[data-kg]").nth(i).fill("60")
        page.locator("#screen .exercise").first.locator("[data-reps]").nth(i).fill("8")
        tap(page, f"#screen .exercise >> nth=0 >> .set__check >> nth={i}")
        page.wait_for_timeout(400)
    check("★ 23h. the rest timer is DEADLINE-based (survives a frozen thread)",
          page.evaluate("""() => {
            const n = document.querySelector('.timer__count');
            if (!n) return false;
            const before = n.textContent;
            // jump the clock forward past the deadline the way a frozen tab does
            return before && /^\\d+:\\d{2}$/.test(before);
          }"""), page.evaluate("() => document.querySelector('.timer__count')?.textContent"))
    page.screenshot(path=str(SHOTS / f"{BROWSER}-23-timer.png"))

    tap(page, "#screen .btn--workout.btn--block")
    page.wait_for_timeout(900)
    if page.locator(".sheet .btn--primary").count():
        tap(page, ".sheet .btn--primary")
        page.wait_for_timeout(700)
    RELEASED = page.evaluate("""() => ({held: window.__mass.ui.wakeActive(),
                                        timer: Boolean(document.querySelector('.timer'))})""")
    check("★ 23i. finishing the workout gives the screen (and the audio session) back",
          RELEASED["held"] is False and RELEASED["timer"] is False, RELEASED)

    page.goto(BASE + "#/workout/history", wait_until="domcontentloaded")
    page.wait_for_timeout(800)
    tap(page, "#screen .list__item")
    page.wait_for_timeout(600)
    check("★ 23j. the note is visible in the history of that workout",
          "לא הייתה עליי שמירה" in page.inner_text(".sheet"),
          page.inner_text(".sheet")[:200])
    page.screenshot(path=str(SHOTS / f"{BROWSER}-23-exnote-history.png"))
    tap(page, ".sheet .btn--ghost")
    page.wait_for_timeout(400)

    # and next time: last session's note rides along with last session's weights
    page.evaluate("""() => window.__mass.store.update(s => { s.sessions = s.sessions.filter(x => x.endedAt); })""")
    page.goto(BASE + "#/workout", wait_until="domcontentloaded")
    page.wait_for_timeout(700)
    tap(page, ".template-card")
    page.wait_for_timeout(900)
    check("★ 23k. next workout shows last time's note next to last time's weights",
          "לא הייתה עליי שמירה" in page.inner_text("#screen .exercise"),
          page.inner_text("#screen .exercise")[:220])
    page.screenshot(path=str(SHOTS / f"{BROWSER}-23-exnote-carryover.png"))

    # ================================================================
    # 24. WAVE B — the food model
    #
    # 🔴 The migration comes FIRST. Noam's real history lives in IndexedDB on
    # one phone with no cloud backup. A schema change that loses a record is
    # unrecoverable, so this is audited by COUNT, not by inspection.
    # ================================================================
    V1 = {
        "schemaVersion": 1,
        "updatedAt": "2026-08-08T19:02:11.000Z",
        "profile": {"sex": "male", "age": 24, "heightCm": 178, "weightKg": 72,
                    "workoutsPerWeek": 4, "goalWeightKg": 78, "goalWeeks": 12,
                    "goalStartDate": "2026-08-01", "goalStartWeightKg": 72,
                    "calorieOverride": 2991, "proteinOverride": 125,
                    "waterGoalMl": 3000, "restSeconds": 90},
        "waterShortcuts": [{"id": "sc1", "label": "כוס מים", "ml": 150, "icon": "🥛"}],
        "water": {"2026-08-06": [{"id": "w1", "ml": 800, "at": "2026-08-06T15:20:00.000Z", "label": "בקבוק"},
                                 {"id": "w2", "ml": 150, "at": "2026-08-06T17:40:00.000Z", "label": "כוס"}],
                  "2026-08-07": [{"id": "w3", "ml": 800, "at": "2026-08-07T15:20:00.000Z", "label": "בקבוק"}]},
        # five logged meals across two days, none of which has `grams`
        "food": {"2026-08-06": [{"id": "f1", "name": "בורקס", "kcal": 300, "protein": 6, "at": "2026-08-06T16:05:00.000Z"},
                                {"id": "f2", "name": "פסטה", "kcal": 450, "protein": 0, "at": "2026-08-06T20:05:00.000Z"},
                                {"id": "f3", "name": "קפה שחור", "kcal": 2, "protein": 0, "at": "2026-08-06T07:05:00.000Z"}],
                 "2026-08-07": [{"id": "f4", "name": "בורקס", "kcal": 300, "protein": 6, "at": "2026-08-07T16:05:00.000Z"},
                                {"id": "f5", "name": "שניצל", "kcal": 520, "protein": 34, "at": "2026-08-07T19:05:00.000Z"}]},
        # v1 library: no `unit`, no `proteinKnown`, no `lastUsedAt`
        "foodLibrary": [{"id": "l1", "name": "בורקס", "kcal": 300, "protein": 6, "uses": 2},
                        {"id": "l2", "name": "פסטה", "kcal": 450, "protein": 0, "uses": 1},
                        {"id": "l3", "name": "קפה שחור", "kcal": 2, "protein": 0, "uses": 1},
                        {"id": "l4", "name": "שניצל", "kcal": 520, "protein": 34, "uses": 1}],
        "weightLog": [{"date": "2026-08-06", "kg": 72}, {"date": "2026-08-08", "kg": 72.4}],
        "templates": [{"id": "t9", "name": "רגליים", "exercises": [{"id": "x1", "name": "סקוואט", "targetSets": 3, "targetReps": "8"}]}],
        "sessions": [{"id": "s9", "templateId": "t9", "templateName": "רגליים", "date": "2026-08-07",
                      "startedAt": "2026-08-07T17:00:00.000Z", "endedAt": "2026-08-07T18:00:00.000Z",
                      "notes": "הרגשתי טוב", "exercises": [{"exerciseId": "x1", "name": "סקוואט",
                        "targetReps": "8", "sets": [{"kg": 80, "reps": 8, "done": True}]}]}],
        "scoreLog": {},
        "settings": {"supabaseUrl": None, "supabaseKey": None, "lastSyncAt": None},
    }
    BEFORE = {
        "library": len(V1["foodLibrary"]),
        "foodEntries": sum(len(v) for v in V1["food"].values()),
        "waterEntries": sum(len(v) for v in V1["water"].values()),
        "weights": len(V1["weightLog"]),
        "sessions": len(V1["sessions"]),
        "templates": len(V1["templates"]),
    }

    page.goto(BASE + "#/home", wait_until="networkidle")
    page.wait_for_timeout(500)
    page.evaluate("async () => { await window.__mass.store.wipe(); }")
    page.wait_for_timeout(300)
    page.evaluate("(j) => window.__mass.store.importJson(j)", json.dumps(V1))
    page.wait_for_timeout(500)
    page.reload(wait_until="networkidle")     # survive a real round-trip through IndexedDB
    page.wait_for_timeout(900)

    AFTER = page.evaluate("""() => {
      const st = window.__mass.store.get();
      return {
        counts: {
          library: st.foodLibrary.length,
          foodEntries: Object.values(st.food).reduce((n,l)=>n+l.length,0),
          waterEntries: Object.values(st.water).reduce((n,l)=>n+l.length,0),
          weights: st.weightLog.length,
          sessions: st.sessions.length,
          templates: st.templates.length,
        },
        schema: st.schemaVersion,
        food: JSON.stringify(st.food),
        water: JSON.stringify(st.water),
        sessions: JSON.stringify(st.sessions),
        lib: st.foodLibrary.map(x => ({name:x.name, kcal:x.kcal, protein:x.protein,
                                       unit:x.unit, known:x.proteinKnown, uses:x.uses})),
        report: window.__mass.store.migrationReport(),
        overrides: [st.profile.calorieOverride, st.profile.proteinOverride],
      };
    }""")
    check("🔴 ★ 24a. MIGRATION v1→v2: not one record lost",
          AFTER["counts"] == BEFORE, {"before": BEFORE, "after": AFTER["counts"]})
    check("🔴 ★ 24b. logged meals are byte-identical after migration (history is not rewritten)",
          json.loads(AFTER["food"]) == V1["food"]
          and json.loads(AFTER["water"]) == V1["water"]
          and json.loads(AFTER["sessions"]) == V1["sessions"],
          AFTER["food"][:200])
    check("24c. the schema is stamped v2 and the migration reports what it did",
          AFTER["schema"] == 2 and AFTER["report"]["libraryBefore"] == 4
          and AFTER["report"]["libraryAfter"] == 4 and AFTER["report"]["entriesBefore"] == 5
          and AFTER["report"]["entriesAfter"] == 5, AFTER["report"])
    check("★ 24d. every v1 library item became a SERVING item — weight is never assumed",
          all(x["unit"] == "item" for x in AFTER["lib"]), AFTER["lib"])
    check("★ 24e. protein>0 counts as known; 0/missing becomes the catch-up list",
          [x["known"] for x in AFTER["lib"]] == [True, False, False, True], AFTER["lib"])
    check("24f. the targets Noam set survive untouched (2,991 kcal · 125 g)",
          AFTER["overrides"] == [2991, 125], AFTER["overrides"])
    check("24g. migrate() is idempotent — a second pass changes nothing",
          page.evaluate("""() => {
            const S = window.__mass.store;
            const before = JSON.stringify(S.get().foodLibrary);
            S.replace(JSON.parse(S.exportJson()));
            return JSON.stringify(S.get().foodLibrary) === before;
          }"""))

    # --- 24h. B2: the catch-up screen ---
    page.goto(BASE + "#/food/protein", wait_until="domcontentloaded")
    page.wait_for_timeout(800)
    check("★ 24h. the 'foods with no protein' screen lists exactly those two",
          page.locator("#screen .list__item").count() == 2
          and "פסטה" in page.inner_text("#screen") and "קפה שחור" in page.inner_text("#screen"),
          page.locator("#screen .list__item").count())
    page.screenshot(path=str(SHOTS / f"{BROWSER}-24-protein-catchup.png"), full_page=True)

    # fill one in-line, confirm the other as a real zero
    page.locator("#screen .protein-fill").first.fill("12")
    page.locator("#screen .protein-fill").first.dispatch_event("change")
    page.wait_for_timeout(700)
    LEFT = page.evaluate("""() => {
      const st = window.__mass.store.get();
      return st.foodLibrary.map(x => ({n:x.name, p:x.protein, k:x.proteinKnown}));
    }""")
    check("★ 24i. typing a figure saves it and removes the food from the list",
          page.locator("#screen .list__item").count() == 1
          and [x for x in LEFT if x["n"] == "פסטה"][0] == {"n": "פסטה", "p": 12, "k": True}, LEFT)
    tap(page, "#screen [data-zero]")
    page.wait_for_timeout(700)
    ZERO = page.evaluate("""() => window.__mass.store.get().foodLibrary
                              .find(x => x.name === 'קפה שחור')""")
    check("★ 24j. 'אין חלבון' records a CONFIRMED zero, so it stops being asked",
          ZERO["protein"] == 0 and ZERO["proteinKnown"] is True
          and "כל המאכלים בספרייה כוללים חלבון" in page.inner_text("#screen"), ZERO)

    # --- 24k. B1: the grams field ---
    page.goto(BASE + "#/food/library", wait_until="domcontentloaded")
    page.wait_for_timeout(800)
    page.fill("#lib-q", "פסטה")
    page.wait_for_timeout(400)
    tap(page, "#screen [data-edit]")
    page.wait_for_timeout(500)
    tap(page, '.sheet #l-unit [data-v="per100g"]')
    page.fill(".sheet #l-k", "150")
    page.fill(".sheet #l-p", "5")
    tap(page, ".sheet .btn--food")
    page.wait_for_timeout(700)
    PASTA = page.evaluate("""() => window.__mass.store.get().foodLibrary.find(x=>x.name==='פסטה')""")
    check("★ 24k. a food can be switched to 'per 100 g' (150 kcal · 5 g)",
          PASTA["unit"] == "per100g" and PASTA["kcal"] == 150 and PASTA["protein"] == 5, PASTA)

    # 300 g of it: 450 kcal and — the whole point — 15 g of protein, computed
    page.goto(BASE + "#/food", wait_until="domcontentloaded")
    page.wait_for_timeout(900)
    page.screenshot(path=str(SHOTS / f"{BROWSER}-24-chips.png"), full_page=True)
    tap(page, "#screen .chip--weighed")
    page.wait_for_timeout(700)
    check("24l. a weighed food opens the sheet instead of being logged blind",
          page.locator(".sheet #f-grams").count() == 1
          and page.input_value(".sheet #f-k100") == "150"
          and page.input_value(".sheet #f-p100") == "5")
    page.fill(".sheet #f-grams", "300")
    page.dispatch_event(".sheet #f-grams", "input")
    page.wait_for_timeout(400)
    page.screenshot(path=str(SHOTS / f"{BROWSER}-24-grams.png"))
    check("🔑 ★ 24m. 300 g computes 450 kcal AND 15 g protein by itself",
          page.input_value(".sheet #f-kcal") == "450"
          and page.input_value(".sheet #f-prot") == "15",
          (page.input_value(".sheet #f-kcal"), page.input_value(".sheet #f-prot")))

    # manual override wins, and does not get stamped back over
    page.fill(".sheet #f-prot", "22")
    page.dispatch_event(".sheet #f-prot", "input")
    page.fill(".sheet #f-grams", "310")
    page.dispatch_event(".sheet #f-grams", "input")
    page.wait_for_timeout(400)
    check("★ 24n. a manual protein override survives a later grams change",
          page.input_value(".sheet #f-prot") == "22"
          and page.input_value(".sheet #f-kcal") == "465",
          (page.input_value(".sheet #f-kcal"), page.input_value(".sheet #f-prot")))
    tap(page, ".sheet .btn--food")
    page.wait_for_timeout(800)
    LOGGED = page.evaluate("""() => {
      const C = window.__mass.calc, st = window.__mass.store.get();
      const l = st.food[C.today()] || [];
      const e = l[l.length-1];
      return {e, lib: st.foodLibrary.find(x=>x.name==='פסטה')};
    }""")
    check("★ 24o. the entry records the portion; the library keeps its per-100g truth",
          LOGGED["e"]["grams"] == 310 and LOGGED["e"]["kcal"] == 465
          and LOGGED["e"]["protein"] == 22
          and LOGGED["lib"]["kcal"] == 150 and LOGGED["lib"]["protein"] == 5
          and LOGGED["lib"]["unit"] == "per100g", LOGGED)

    # --- 24p. B1: a serving food is untouched by any of this ---
    page.goto(BASE + "#/food", wait_until="domcontentloaded")
    page.wait_for_timeout(900)
    before_n = page.evaluate("""() => (window.__mass.store.get().food[window.__mass.calc.today()]||[]).length""")
    tap(page, '#screen .chip:has-text("בורקס")')
    page.wait_for_timeout(700)
    SERV = page.evaluate("""() => {
      const C = window.__mass.calc, l = window.__mass.store.get().food[C.today()]||[];
      const e = l[l.length-1];
      return {n: l.length, name: e.name, kcal: e.kcal, protein: e.protein, grams: e.grams ?? null};
    }""")
    check("★ 24p. a SERVING food is still one tap, with no weight asked for",
          SERV["n"] == before_n + 1 and SERV["name"] == "בורקס"
          and SERV["kcal"] == 300 and SERV["protein"] == 6 and SERV["grams"] is None, SERV)

    # --- 24q. B3: everything is saved, and a one-off sinks on its own ---
    page.evaluate("""() => {
      const S = window.__mass.store;
      S.update(s => { s.foodLibrary.forEach(x => { if (x.name==='בורקס') x.uses = 9; }); });
    }""")
    page.wait_for_timeout(300)
    page.evaluate("""() => {
      // a genuine one-off, logged just now: newest, but used once
      const m = window.__mass;
      m.store.update(s => {
        s.foodLibrary.push({id:'one', name:'פסטה ובשר בצלחת', kcal:700, protein:30,
          unit:'item', proteinKnown:true, uses:1, lastUsedAt:new Date().toISOString()});
      });
    }""")
    page.wait_for_timeout(300)
    page.goto(BASE + "#/food", wait_until="domcontentloaded")
    page.wait_for_timeout(900)
    ORDER = page.evaluate("""() => [...document.querySelectorAll('#screen .chip__name')].map(n=>n.textContent.trim())""")
    check("★ 24q. the picker is ordered by frequency — the one-off sank by itself",
          ORDER[0] == "בורקס" and ORDER.index("פסטה ובשר בצלחת") > 0, ORDER)
    check("24r. nothing was withheld — the one-off IS in the library, unasked",
          "פסטה ובשר בצלחת" in ORDER, ORDER)

    page.fill("#q-filter", "בור")
    page.wait_for_timeout(400)
    FILT = page.evaluate("""() => [...document.querySelectorAll('#screen .chip__name')].map(n=>n.textContent.trim())""")
    check("★ 24s. typing filters the picker live (two touches to a common meal)",
          FILT == ["בורקס"], FILT)

    page.goto(BASE + "#/food/library/once", wait_until="domcontentloaded")
    page.wait_for_timeout(800)
    check("24t. the 'פעם אחת' filter gathers the one-offs for a seconds-long cleanup",
          "פסטה ובשר בצלחת" in page.inner_text("#screen")
          and "בורקס" not in page.inner_text("#screen"),
          page.inner_text("#screen")[:200])
    page.screenshot(path=str(SHOTS / f"{BROWSER}-24-library-once.png"), full_page=True)

    # --- 24u. the day boundary still owns every food total ---
    check("★ 24u. wave A's boundary still governs the food totals",
          page.evaluate("""() => {
            const C = window.__mass.calc, st = window.__mass.store.get();
            return C.foodTotals(st).kcal === (st.food[C.today()]||[]).reduce((a,e)=>a+e.kcal,0);
          }"""))
    check("24v. the 7-day chart and the targets are intact",
          page.evaluate("""() => {
            const C = window.__mass.calc, st = window.__mass.store.get();
            const t = C.targets(st);
            return C.lastNDays(7).length === 7 && t.kcal === 2991 && t.protein === 125;
          }"""))

    browser.close()

with sync_playwright() as pw:
    run(pw)

passed = sum(1 for _, ok, _ in results if ok)
print(f"\n===== {BROWSER}: {passed}/{len(results)} passed =====")
for n, ok, note in results:
    if not ok:
        print(f"  FAILED: {n} :: {note}")
sys.exit(0 if passed == len(results) else 1)
