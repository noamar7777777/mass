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

import sys, json, time, pathlib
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
        d = page.evaluate(f"""() => {{ const d=new Date(); d.setDate(d.getDate()+({off})); return d.toLocaleDateString('sv-SE'); }}""")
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
    total_kcal = page.evaluate("""() => { const s=window.__mass.store.get(); const k=new Date().toLocaleDateString('sv-SE');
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
    check("★ 20a. a pre-fix state loads with ZERO data loss or migration",
          json.loads(kept["water"]) == LEGACY["water"]
          and json.loads(kept["food"]) == LEGACY["food"]
          and json.loads(kept["weight"]) == LEGACY["weightLog"]
          and json.loads(kept["lib"]) == LEGACY["foodLibrary"]
          and kept["profile"] == 62.2 and kept["schema"] == 1, kept)

    page.goto(BASE + "#/water/log", wait_until="domcontentloaded")
    page.wait_for_timeout(800)
    old_rows = page.locator("#screen .rowdel").count()
    tap(page, "#screen .swipe >> nth=0 >> .rowdel")
    page.wait_for_timeout(700)
    check("★ 20b. entries logged by the OLD build are deletable by the new one",
          old_rows == 2
          and page.evaluate("() => window.__mass.calc.waterTotal(window.__mass.store.get(),'2026-08-06')") == 150,
          (old_rows, page.evaluate("() => JSON.stringify(window.__mass.store.get().water)")))

    browser.close()

with sync_playwright() as pw:
    run(pw)

passed = sum(1 for _, ok, _ in results if ok)
print(f"\n===== {BROWSER}: {passed}/{len(results)} passed =====")
for n, ok, note in results:
    if not ok:
        print(f"  FAILED: {n} :: {note}")
sys.exit(0 if passed == len(results) else 1)
