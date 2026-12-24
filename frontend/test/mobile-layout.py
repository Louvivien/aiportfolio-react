# Optional mobile browser regression: pip install playwright; playwright install chromium;
# start local frontend (npm run dev), then python test/mobile-layout.py.
from playwright.sync_api import sync_playwright
from datetime import date
import os
# Run against npm run dev or a local static build, never against live records.
BASE_URL = os.environ.get("MOBILE_TEST_URL", "http://127.0.0.1:5173/")
assert BASE_URL.startswith(("http://127.0.0.1:", "http://localhost:")), "Local fixture tests only"
pos=[
 dict(id="test1",symbol="TEST.PA",display_name="Example long share name International Holdings",quantity=5,cost_price=100,current_price=120,previous_close=119,quote_date=str(date.today()),currency="EUR",tags=["AI","Growth"],purchase_date="2026-03-01",purchase_lots=[dict(id="l1",quantity=2,cost_price=90,purchase_date="2026-03-01"),dict(id="l2",quantity=3,cost_price=106.67,purchase_date="2026-04-01")]),
 dict(id="test2",symbol="ZZZZ.PA",display_name="Example second holding",quantity=2,cost_price=25,current_price=30,previous_close=29,quote_date=str(date.today()),currency="EUR",tags=["Growth"],purchase_date="2026-05-01")
  ,dict(id="test3",symbol="SMALL.PA",display_name="Small slice with a very long company name visible in the legend",quantity=0.1,cost_price=40,current_price=50,previous_close=49,quote_date=str(date.today()),currency="EUR",tags=["Growth"],purchase_date="2026-05-01")
]
for holding in pos:
    cost=holding["quantity"]*holding["cost_price"]
    value=holding["quantity"]*holding["current_price"]
    gain=value-cost
    period=dict(basis=cost,gain=gain,percent=(gain/cost)*100)
    holding["valuation"]=holding["native_valuation"]=dict(currency="EUR",open_cost=cost,closed_cost=0,market_value=value,realized_pl=0,unrealized_pl=gain,total_pl=gain,intraday=period,ten_day=period,one_year=period)
tag=[dict(tag="AI",total_quantity=5,total_market_value=600,total_unrealized_pl=100,intraday_change_pct=0.8,change_10d_pct=2,change_1y_pct=20),dict(tag="Growth",total_quantity=7,total_market_value=660,total_unrealized_pl=110,intraday_change_pct=0.9,change_10d_pct=3,change_1y_pct=21)]
report=dict(status="complete",effective_return_pct=9.95,net_gain_eur=1772.69,as_of="2026-12-24",cash_evidence={},opening=dict(cash_eur=0,total_eur=100),missing=[],methodology="Example")
manage=dict(report=report,input=dict(current_cash_eur=100,dated_movements=[],opening_cash_eur=0),today="2026-12-24",closed=False,years=[2026],revision=1,opening_snapshot={})
def route(r):
    path=r.request.url.split("/api/")[-1].split("?")[0]
    if r.request.method!="GET": return r.fulfill(status=400,json={"detail":"Mock: no writes"})
    v={"positions":pos,"tags":[{"name":"AI"},{"name":"Growth"}],"positions/tags/summary":tag,"performance/2026":report,"performance/2026/manage":manage,"monthly-reports":{"reports":[]},"positions/news-agenda":{"news":[],"agenda":[],"symbols":[],"deduped_count":0,"errors":{},"generated_at":"2026-12-24"},"positions/tags/timeseries":{"tags":{"AI":[{"date":"2026-12-23","market_value":600,"unrealized_pl":100}]},"total":[{"date":"2026-12-23","market_value":660,"unrealized_pl":110}]}}.get(path,{})
    return r.fulfill(json=v)
def check(page,label):
    info=page.evaluate("({w:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth})")
    assert info["scroll"]<=info["w"]+1,(label,info)
    print(label,info)
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_EXECUTABLE") or None, args=["--no-sandbox","--disable-dev-shm-usage"])
    for width in [320,375,390,430,1280]:
        context=browser.new_context(viewport={"width":width,"height":844},is_mobile=width<500,has_touch=width<500,device_scale_factor=1)
        context.route("**/api/**",route)
        page=context.new_page()
        errors=[]
        page.on("pageerror",lambda e: errors.append(str(e)))
        page.goto(BASE_URL)
        page.locator(".position-row").first.wait_for(timeout=20000)
        check(page,f"{width} overview")
        if width<500:
            page.locator(".mobile-nav a").filter(has_text="Positions").click()
            assert page.locator(".positions-table thead").is_visible()
            assert page.locator(".position-row td").first.evaluate("(e)=>getComputedStyle(e.parentElement).display")=="table-row"
            scroll=page.locator(".positions-table").locator("..")
            assert scroll.evaluate("(e)=>e.scrollWidth>e.clientWidth")
            scroll.evaluate("(e)=>e.scrollLeft=600")
            assert page.locator(".position-row td").first.evaluate("(e)=>getComputedStyle(e).position")!="sticky"
            scroll.evaluate("(e)=>e.scrollLeft=0")
            assert page.locator(".mobile-position-detail-actions").count()==0
            # Tap a non-link cell, as in the original table.
            page.locator(".position-row").filter(has_text="TEST.PA").locator("td").nth(1).click()
            assert page.locator(".position-lot-row").count()==2
            check(page,f"{width} expanded")
            page.get_by_role("button",name="Symbol",exact=True).click()
            page.get_by_role("button",name="Symbol ▲",exact=True).click()
            assert page.locator(".position-row").first.inner_text().startswith("ZZZZ")
            page.get_by_role("button",name="Actions for TEST.PA").click()
            page.get_by_role("button",name="Edit position",exact=True).click()
            page.locator(".modal-edit-position").wait_for()
            lot=page.locator(".purchase-lots-row").first
            assert lot.get_by_text("Cost price",exact=True).is_visible()
            assert lot.locator("input").first.evaluate("(e)=>getComputedStyle(e).fontSize")=="16px"
            assert page.locator(".modal-edit-position").evaluate("(e)=>e.scrollWidth<=e.clientWidth+1")
            check(page,f"{width} edit")
            page.get_by_role("button",name="Cancel",exact=True).click()
            page.get_by_role("button",name="Actions for TEST.PA").click()
            page.locator(".mobile-position-action-modal").get_by_role("button",name="Vendre",exact=True).click()
            assert page.locator(".sale-modal").is_visible()
            check(page,f"{width} sell")
            page.get_by_role("button",name="Fermer",exact=True).click()
            page.get_by_role("button",name="Gérer la performance annuelle").click()
            page.get_by_text("Versements, retraits et primes",exact=True).wait_for()
            check(page,f"{width} annual")
            assert page.locator(".annual-manager").evaluate("(e)=>e.scrollWidth<=e.clientWidth+1")
            page.get_by_role("button",name="Fermer",exact=True).click()
            page.locator("#portfolio-add .section-header button").click()
            check(page,f"{width} add")
            legend=page.locator(".portfolio-mix-card .pie-legend-item")
            assert legend.count()==3
            assert all(legend.nth(i).locator(".pie-legend-percent").is_visible() for i in range(3))
            assert "Small slice with a very long company name" in legend.last.inner_text()
            assert legend.last.evaluate("(e)=>e.scrollWidth<=e.clientWidth+1")
            assert page.locator(".tag-summary-table thead").is_visible()
            check(page,f"{width} complete legend")
            # Match the user's screenshot: only symbol, gain and intraday,
            # with no huge per-row controls or sticky column.
            page.evaluate("""() => localStorage.setItem('aiportfolio:positionsColumns', JSON.stringify(Object.fromEntries(['symbol','name','purchaseDate','quantity','cost','stop','current','invest','value','pnl','pnlPct','intradayAbs','intradayPct','tenDayPct','oneYearPct','indicator','tags','actions'].map(k => [k, ['symbol','pnl','intradayPct'].includes(k)]))))""")
            page.reload()
            page.locator(".position-row").first.wait_for()
            compact=page.locator(".position-row").first
            assert compact.locator("td").count()==3
            assert compact.bounding_box()["height"]<65,compact.bounding_box()
            assert compact.locator("button").count()==0
            check(page,f"{width} compact")
            if width==390:
                page.locator(".positions-table").screenshot(path="/tmp/portfolio-compact.png")

        else:
            assert page.locator(".positions-table thead").is_visible()
            assert page.locator(".mobile-position-detail-actions").count()==0
            assert page.locator(".pie-legend-percent").first.is_hidden()
        assert not errors,errors
        context.close()
    browser.close()

