"""Exercise the installed collector and the shared purchase input in Chromium. All HTTP is fulfilled locally."""
import base64
import hashlib
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import re
import shutil
import ssl
import subprocess
import tempfile
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
EXT = Path(os.environ.get("SUPPLIER_TEST_EXTENSION") or ROOT / "public" / "keyword-lab-collector")
LIB = ROOT / "public" / "product-launch-tracker-app" / "lib"
OPS = "https://commerce-os-ops-center.vercel.app"
DETAIL = "https://detail.1688.com"
BLOCKED = "shop900000000001.1688.com"
OTHER = "samplefactory.1688.com"
SAME, SECOND, NORMAL, NAME, AMBIGUOUS, LOGIN, REPLACED, COLLAPSED = (str(910000005000 + i) for i in range(8))


def seller_card(host, name, extra="", link=True):
    title = (f'<a class="company-name" href="https://{host}/?offerId={SAME}">{name}</a>'
             if link else f'<span class="company-name">{name}</span>')
    return (f'<section>{title}<nav><button><svg></svg>+ 关注</button><button>客服</button></nav>'
            f'<p>店铺回头率 59%</p><p>店铺服务分 3.5分</p>{extra}</section>')


def detail_html(offer):
    recommended = '<aside class="recommend-list">' + seller_card(BLOCKED, "推荐商行") + '</aside>'
    if offer == LOGIN:
        return '<form><label>登录<input type="password"></label></form>' + recommended
    if offer == COLLAPSED:
        return recommended
    host = OTHER if offer == NORMAL else BLOCKED
    name = "其他商行" if offer == NORMAL else "测试商行"
    extra = f'<a href="https://{OTHER}/">进入店铺</a>' if offer == AMBIGUOUS else ""
    return '<div hidden><input type="password"></div>' + seller_card(host, name, extra, offer != NAME) + '<main><button>立即下单</button><button>加采购车</button></main>' + recommended


APP = """<html lang="ko"><meta charset="utf-8"><body>
<div data-supplier-field><input aria-label="상품 링크"><supplier-purchase-notice></supplier-purchase-notice></div>
<button id="save">저장</button><p id="result"></p>
<script type="module">
import {checkNewPurchaseLinks} from "/lib/supplier-notice.mjs";
const field=document.querySelector('input'), notice=document.querySelector('supplier-purchase-notice');
field.oninput=() => notice.setAttribute('link',field.value);
document.querySelector('#save').onclick=async () => {
  const value=field.value; try {await checkNewPurchaseLinks([value]); document.querySelector('#result').textContent='saved '+value;}
  catch(error){document.querySelector('#result').textContent=error.message;}
};
</script></body></html>"""


def loopback_market(profile, seen):
    # Chromium may request an extension-created tab before Playwright attaches its route.
    # Bind that host only to this loopback TLS fixture. All other DNS is disabled.
    openssl = shutil.which("openssl") or str(Path("C:/Program Files/Git/usr/bin/openssl.exe"))
    cert, key = Path(profile) / "fixture.pem", Path(profile) / "fixture.key"
    subprocess.run([openssl, "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                    "-subj", "/CN=seller-fixture.invalid", "-keyout", str(key), "-out", str(cert)],
                   check=True, capture_output=True)
    public = subprocess.check_output([openssl, "x509", "-in", str(cert), "-pubkey", "-noout"])
    der = subprocess.check_output([openssl, "pkey", "-pubin", "-outform", "der"], input=public)
    pin = base64.b64encode(hashlib.sha256(der).digest()).decode()

    class Market(BaseHTTPRequestHandler):
        def do_GET(self):
            path = urlsplit(self.path).path
            offer = path.split("/")[-1].removesuffix(".html")
            if self.headers.get("Host") != "detail.1688.com" or not path.startswith("/offer/") or offer not in (
                SAME, SECOND, NORMAL, NAME, AMBIGUOUS, LOGIN, REPLACED, COLLAPSED
            ):
                self.send_error(404)
                return
            seen.append(offer)
            body = ('<meta charset="utf-8">' + detail_html(offer)).encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Market)
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(str(cert), str(key))
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    Thread(target=server.serve_forever, daemon=True).start()
    return server, pin


def main():
    seen, writes, links, unexpected = [], [], {}, []
    policy = lambda status, message: {"status": status, "message": message}

    def check(value, name):
        offer = value.rsplit("/", 1)[-1].split(".")[0]
        if links.get(offer) == BLOCKED or value == "https://" + BLOCKED + "/":
            return policy("blocked", "주문불가 · 상점 测试商行 · 기타")
        if name == "测试商行":
            return policy("name", "등록 업체명 일치 · 测试商行 · 상점 주소를 확인하세요.")
        return policy("clear", "확인된 상점") if offer in links else policy("unknown", "판매자 미확인")

    def serve(route):
        req, url = route.request, urlsplit(route.request.url)
        if url.scheme == "chrome-extension":
            return route.continue_()
        if url.hostname == urlsplit(OPS).hostname:
            if url.path == "/keyword-lab-collector/supplier-shop.mjs":
                return route.fulfill(content_type="text/javascript", body=(EXT / "supplier-shop.mjs").read_bytes())
            if url.path == "/test":
                return route.fulfill(content_type="text/html; charset=utf-8", body=APP)
            if url.path.startswith("/lib/") and url.path.split("/")[-1] in (
                "supplier-notice.mjs", "supplier-identity.mjs", "supplier-lookup.mjs"
            ):
                return route.fulfill(content_type="text/javascript", body=(LIB / url.path.split("/")[-1]).read_bytes())
            if url.path == "/api/supplier-guard/check":
                return route.fulfill(json={"ok": True, "decisions": [check(i["link"], i["name"]) for i in req.post_data_json["items"]]})
            if url.path == "/api/supplier-guard":
                body = req.post_data_json
                assert body["action"] == "observe" and body["detailUrl"] == f'{DETAIL}/offer/{body["offerId"]}.html', body
                links[body["offerId"]] = body["shop"]
                writes.append(body["offerId"])
                return route.fulfill(json={"ok": True, "offerId": body["offerId"], "shop": body["shop"],
                                           "decision": check(body["offerId"], "")})
        if url.hostname == "detail.1688.com" and url.path.startswith("/offer/"):
            offer = url.path.split("/")[-1].removesuffix(".html")
            assert offer in [SAME, SECOND, NORMAL, NAME, AMBIGUOUS, LOGIN, REPLACED, COLLAPSED]
            seen.append(offer)
            return route.fulfill(content_type="text/html; charset=utf-8", body=detail_html(offer))
        if url.path != "/favicon.ico":
            unexpected.append(req.url)
        return route.abort()

    with sync_playwright() as p, tempfile.TemporaryDirectory() as profile:
        market, pin = loopback_market(profile, seen)
        context = p.chromium.launch_persistent_context(Path(profile) / "browser", channel="chromium", headless=True, args=[
            f"--disable-extensions-except={EXT}", f"--load-extension={EXT}", "--disable-background-networking",
            "--no-proxy-server", f"--ignore-certificate-errors-spki-list={pin}",
            f"--host-resolver-rules=MAP detail.1688.com 127.0.0.1:{market.server_port}, MAP * ~NOTFOUND, EXCLUDE localhost",
        ])
        try:
            context.route("**/*", serve)
            detail = context.new_page()
            detail.goto(f"{DETAIL}/offer/{SAME}.html?spm=fixture")
            detail.bring_to_front()
            worker = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker")
            with context.expect_page() as opened:
                worker.evaluate("chrome.tabs.create({url: chrome.runtime.getURL('supplier-check.html'), active: false})")
            popup = opened.value
            expect(popup.locator("#shop")).to_have_text(BLOCKED, timeout=15000)
            expect(popup.locator("#offer")).to_have_text(SAME)
            assert not writes
            popup.close()
            ops = context.new_page()
            ops.goto(OPS + "/test")
            ops.bring_to_front()
            ops.wait_for_function("document.documentElement.dataset.commerceOsSellerReader === '1' && customElements.get('supplier-purchase-notice') !== undefined")
            field, notice = ops.get_by_role("textbox"), ops.locator("supplier-purchase-notice")
            assert seen == [SAME] and writes == []

            # An existing tab, followed by an immediate save before the lookup can finish.
            field.fill(f"{DETAIL}/offer/{SAME}.html?spm=example")
            ops.get_by_role("button", name="저장", exact=True).click()
            expect(ops.locator("#result")).to_contain_text("주문불가", timeout=16000)
            expect(notice).to_have_attribute("data-status", "blocked")
            assert not detail.is_closed() and seen.count(SAME) == 1

            # A new number from the same shop, with a stale different offerId in its shop anchor.
            field.fill(SECOND)
            expect(notice).to_have_attribute("data-status", "blocked", timeout=16000)
            assert links[SECOND] == BLOCKED and seen.count(SECOND) == 1

            # Normal shop includes a recommendation for the blocked seller.
            field.fill(NORMAL)
            ops.get_by_role("button", name="저장", exact=True).click()
            expect(ops.locator("#result")).to_have_text("saved " + NORMAL, timeout=16000)
            assert links[NORMAL] == OTHER
            field.fill(NAME)
            expect(notice).to_have_attribute("data-status", "name", timeout=16000)
            assert NAME not in links
            for offer in (AMBIGUOUS, LOGIN, COLLAPSED):
                field.fill(offer)
                expect(notice).to_have_text(re.compile("미확인"), timeout=16000)
                assert offer not in links

            # Replace a still-debouncing field. The replaced offer never navigates or persists.
            field.fill(REPLACED)
            field.fill(NORMAL)
            expect(notice).to_have_attribute("data-status", "clear", timeout=16000)
            assert REPLACED not in seen and REPLACED not in links
            assert writes == [SAME, SECOND, NORMAL] and not unexpected, (writes, unexpected)
            print("PASS read-only popup; pre-save block; exact open tab; new shop offer; clean replacement; name-only; ambiguous; login; recommendations; stale input")
        except Exception:
            print("Offline fixture trace", {"offered_pages": seen, "observed_offers": writes,
                  "open_pages": [p.url for p in context.pages], "unexpected": unexpected}, flush=True)
            raise
        finally:
            context.close()
            market.shutdown()
            market.server_close()


if __name__ == "__main__":
    main()
