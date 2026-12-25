"""Real-browser regression for the progress manager, using a temporary SQLite server.
Run after npm run build: python tests/browser/training_manager.py
Requires Python Playwright and Chromium (playwright install chromium or CHROMIUM_PATH).
"""
import os
import shutil
import socket
import subprocess
import tempfile
import time
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[2]
PREFIX = "tactix.training."
GUEST = PREFIX + "guest.v2"
LEGACY = PREFIX + "legacy.v2"
UNASSIGNED = PREFIX + "unassigned.v2"
JOURNAL = PREFIX + "journal.v1"

def seed(page, key, value):
    page.evaluate("([k,v])=>localStorage.setItem(k,JSON.stringify(v))", [key, value])

def saved(page, key):
    return page.evaluate("k=>JSON.parse(localStorage.getItem(k))", key)

def progress(*ids):
    return {"version": 2, "completed": list(ids), "pending": []}

def account_key(user):
    return PREFIX + "account.v2:local:" + user

def register(context, base, username):
    result = context.request.post(base + "/auth/register", headers={"Origin": base},
                                  data={"username": username, "password": "qa-local-test-password"})
    assert result.status == 201, result.text()
    return result.json()["userId"]

def run(base, browser):
    ctx = browser.new_context(service_workers="block", viewport={"width": 1280, "height": 900})
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(base + "/#tutorial")
    page.locator("[data-progress-manager] summary").click()
    expect(page.locator("[data-manager-identity]")).to_contain_text("Guest")
    expect(page.locator('[data-import-source="guest"]')).to_be_disabled()
    # Exercise a real tutorial completion, preserving the solved position.
    page.locator('button[data-board="4"][data-cell="4"]').click()
    expect(page.locator('[data-manager-count="completed"]')).to_have_text("1")
    assert saved(page, GUEST)["completed"] == ["lesson:opening"]
    print("PASS guest completion and account import isolation")
    seed(page, GUEST, progress("lesson:opening", "lesson:redirect", "puzzle:cut-row"))
    seed(page, LEGACY, progress("lesson:opening", "daily:2026-12-01"))
    seed(page, UNASSIGNED, progress("lesson:redirect"))
    seed(page, JOURNAL, {"version": 1, "entries": [{"id": "qa-recovery", "items": ["daily:2026-12-02"]}]})
    user = register(ctx, base, "qa_account_a")
    page.reload()
    page.locator("[data-progress-manager] summary").click()
    expect(page.locator('[data-import-source="guest"]')).to_be_enabled()
    expect(page.locator('[data-manager-count="guest"]')).to_have_text("3")
    expect(page.locator('[data-manager-count="journal"]')).to_have_text("1")
    page.locator('[data-import-source="guest"]').click()
    expect(page.locator('[data-import-destination]')).to_contain_text(user)
    expect(page.locator('[data-import-submit]')).to_be_disabled()
    page.locator('[data-import-records] input[value="lesson:opening"]').check()
    expect(page.locator('[data-import-submit]')).to_be_disabled()
    page.locator('[data-import-confirm]').check()
    page.locator('[data-import-records] input[value="lesson:redirect"]').check()
    expect(page.locator('[data-import-confirm]')).not_to_be_checked()
    expect(page.locator('[data-import-submit]')).to_be_disabled()
    page.locator('[data-import-records] input[value="lesson:redirect"]').uncheck()
    before = saved(page, GUEST)
    board_before = page.locator(".play-panel").inner_html()
    page.locator('[data-import-confirm]').check()
    page.locator('[data-import-submit]').click()
    expect(page.locator('[data-manager-count="completed"]')).to_have_text("1")
    expect(page.locator('[data-manager-count="pending"]')).to_have_text("0")
    assert saved(page, GUEST) == before
    assert saved(page, account_key(user))["completed"] == ["lesson:opening"]
    assert page.locator(".play-panel").inner_html() == board_before
    print("PASS selective confirmed import, server synchronization, source and board preservation")
    page.locator('[data-import-source="guest"]').click()
    expect(page.locator('[data-import-records] input[value="lesson:opening"]')).to_be_disabled()
    page.locator('[data-import-all]').click()
    expect(page.locator('[data-import-selected]')).to_have_text("2 of 2 eligible records selected")
    page.locator('[data-import-none]').click()
    expect(page.locator('[data-import-submit]')).to_be_disabled()
    page.locator('[data-import-cancel]').click()
    expect(page.locator('[data-import-review]')).not_to_be_visible()
    assert saved(page, account_key(user))["completed"] == ["lesson:opening"]
    print("PASS duplicates, select all, clear and cancel")
    # Recover without assigning account ownership.
    recovery = page.locator('[data-recovery-entry="qa-recovery"]')
    expect(recovery).to_be_disabled()
    page.locator('[data-recovery-confirm="qa-recovery"]').check()
    recovery.click()
    expect(page.locator('[data-manager-count="journal"]')).to_have_text("0")
    assert "daily:2026-12-02" in saved(page, UNASSIGNED)["completed"]
    assert saved(page, JOURNAL)["entries"] == []
    assert saved(page, account_key(user))["completed"] == ["lesson:opening"]
    page.locator('[data-import-source="unassigned"]').click()
    expect(page.locator('[data-import-records] input[value="daily:2026-12-02"]')).to_be_enabled()
    print("PASS journal recovery remains unassigned")
    # A changed session cannot use a review belonging to the previous account.
    page.locator('[data-import-all]').click()
    page.locator('[data-import-confirm]').check()
    user_b = register(ctx, base, "qa_account_b")
    page.locator('[data-import-submit]').click()
    expect(page.locator('[data-manager-feedback]')).to_contain_text("Identity could not be confirmed")
    assert saved(page, account_key(user_b)) is None
    assert saved(page, account_key(user))["completed"] == ["lesson:opening"]
    expect(page.locator('[data-import-review]')).not_to_be_visible()
    page.evaluate("window.dispatchEvent(new Event('focus'))")
    expect(page.locator('[data-import-source="legacy"]')).to_be_enabled()
    page.locator('[data-import-source="legacy"]').click()
    expect(page.locator('[data-import-destination]')).to_contain_text(user_b)
    print("PASS stale-account rejection and new-account review")
    # Collapse cancels selection; mobile layout and keyboard accessibility.
    page.locator('[data-import-all]').click()
    page.locator('[data-import-confirm]').check()
    page.locator("[data-progress-manager] summary").click()
    page.locator("[data-progress-manager] summary").click()
    expect(page.locator('[data-import-review]')).not_to_be_visible()
    page.set_viewport_size({"width": 360, "height": 800})
    page.locator('[data-import-source="legacy"]').click()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    page.locator('[data-import-all]').focus()
    page.keyboard.press("Enter")
    expect(page.locator('[data-import-selected]')).to_have_text("2 of 2 eligible records selected")
    page.locator('[data-import-confirm]').check()
    assert not page.locator('[data-import-submit]').is_disabled()
    page.locator('[data-import-submit]').click()
    expect(page.locator('[data-manager-count="completed"]')).to_have_text("2")
    expect(page.locator('[data-manager-count="pending"]')).to_have_text("0")
    assert saved(page, LEGACY) == progress("lesson:opening", "daily:2026-12-01")
    page.reload()
    page.locator("[data-progress-manager] summary").click()
    expect(page.locator('[data-manager-count="completed"]')).to_have_text("2")
    print("PASS historical import and authenticated reload durability")
    # Network failure at confirmation must not copy records into an account.
    page.locator('[data-import-source="unassigned"]').click()
    page.locator('[data-import-all]').click()
    page.locator('[data-import-confirm]').check()
    ctx.route("**/auth/info", lambda route: route.abort())
    page.locator('[data-import-submit]').click()
    expect(page.locator('[data-manager-feedback]')).to_contain_text("Identity could not be confirmed")
    assert saved(page, account_key(user_b))["completed"] == ["daily:2026-12-01", "lesson:opening"]
    expect(page.locator('[data-import-source="guest"]')).to_be_disabled()
    ctx.unroute("**/auth/info")
    page.evaluate("window.dispatchEvent(new Event('online'))")
    expect(page.locator('[data-import-source="guest"]')).to_be_enabled()
    print("PASS unknown identity protection and reconnect recovery")
    page.goto(base + "/#home")
    expect(page.locator('[data-progress-manager]')).to_have_count(0)
    assert not errors, errors
    print("PASS collapsed selection reset, responsive layout, keyboard, route cleanup and no page errors")
    ctx.close()

def gameplay_smoke(base, browser):
    ctx = browser.new_context(service_workers="block")
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(base + "/#modes")
    page.get_by_role("button", name="Start local match").click()
    board = page.locator("button.cell")
    expect(board).to_have_count(81)
    page.locator('button[data-board="4"][data-cell="4"]').click()
    expect(page.locator('button[data-board="4"][data-cell="4"] .mark.x')).to_be_visible()
    page.locator('button[data-board="4"][data-cell="0"]').click()
    expect(page.locator('button[data-board="4"][data-cell="0"] .mark.o')).to_be_visible()
    page.locator('[data-command="undo"]').click()
    expect(page.locator('button[data-board="4"][data-cell="0"] .mark.o')).to_have_count(0)
    page.locator('[data-command="redo"]').click()
    expect(page.locator('button[data-board="4"][data-cell="0"] .mark.o')).to_be_visible()
    page.reload()
    expect(page.locator('button[data-board="4"][data-cell="0"] .mark.o')).to_be_visible()
    page.locator('[data-command="resign"]').click()
    page.locator('#modal').get_by_role("button", name="Resign", exact=True).click()
    expect(page.locator('#match-result-modal')).to_be_visible()
    page.locator('[data-result-action="review"]').click()
    expect(page.locator("#match-result-modal")).not_to_be_visible()
    page.goto(base + "/#history")
    page.get_by_role("button", name="Replay", exact=True).first.click()
    expect(page.get_by_role("heading", name="Match replay")).to_be_visible()
    page.locator('[data-practice="end"]').click()
    expect(page.locator('[data-practice="end"]')).to_be_disabled()
    print("PASS local match, alternation, undo/redo, reload, result modal and replay")
    page.goto(base + "/#modes")
    page.get_by_role("button", name="Start AI match").click()
    page.locator('button[data-board="4"][data-cell="4"]').click()
    expect(page.locator("button.cell .mark.o")).to_have_count(1, timeout=10000)
    print("PASS AI responds to a legal move in the browser")
    page.goto(base + "/#tutorial?id=control-other")
    expect(page.get_by_role("heading", name="Choose for your opponent")).to_be_visible()
    page.locator('button.select-sector[data-board="0"]').click()
    expect(page.locator(".board-caption")).to_contain_text("O to mark board 1")
    print("PASS Positional Control preserves the opponent marking turn")
    for route, heading in [("home", "Every Move Matters."), ("history", "Match history"),
                           ("leaderboard", "Leaderboard"), ("login", "Account"),
                           ("friends", "Friends"), ("settings", "Settings")]:
        page.goto(base + "/#" + route)
        expect(page.get_by_role("heading", name=heading, exact=True)).to_be_visible()
    assert not errors, errors
    print("PASS core route smoke checks without browser exceptions")
    ctx.close()

def multiplayer_smoke(base, browser):
    first = browser.new_context(service_workers="block")
    second = browser.new_context(service_workers="block")
    register(first, base, "qa_online_x")
    register(second, base, "qa_online_o")
    x, o = first.new_page(), second.new_page()
    failures = []
    for page in (x, o):
        page.on("pageerror", lambda error: failures.append(str(error)))
    x.goto(base + "/#lobby")
    x.get_by_role("button", name="Create private room").click()
    expect(x.locator(".tx-code")).to_be_visible()
    code = x.locator(".tx-code").inner_text()
    o.goto(base + "/#lobby")
    o.locator('input[name="code"]').fill(code)
    o.get_by_role("button", name="Join room").click()
    expect(x.locator('button[data-board="4"][data-cell="4"]')).to_be_enabled(timeout=12000)
    expect(o.locator('button[data-board="4"][data-cell="4"]')).to_be_disabled()
    x.locator('button[data-board="4"][data-cell="4"]').click()
    expect(o.locator('button[data-board="4"][data-cell="4"] .mark.x')).to_be_visible(timeout=12000)
    o.locator('button[data-board="4"][data-cell="0"]').click()
    expect(x.locator('button[data-board="4"][data-cell="0"] .mark.o')).to_be_visible(timeout=12000)
    x.reload()
    expect(x.locator('button[data-board="4"][data-cell="0"] .mark.o')).to_be_visible(timeout=12000)
    o.locator('[data-command="resign"]').click()
    o.locator('#modal').get_by_role("button", name="Resign", exact=True).click()
    expect(x.locator('#match-result-modal')).to_be_visible(timeout=12000)
    expect(o.locator('#match-result-modal')).to_be_visible(timeout=12000)
    assert not failures, failures
    first.close()
    second.close()
    print("PASS two independent authenticated browsers: private room, reciprocal moves, refresh and resignation")

def offline_smoke(base, browser):
    ctx = browser.new_context(service_workers="allow")
    page = ctx.new_page()
    page.goto(base + "/#modes")
    page.evaluate("navigator.serviceWorker.ready")
    page.wait_for_function("!!navigator.serviceWorker.controller")
    ctx.set_offline(True)
    page.reload()
    page.get_by_role("button", name="Start local match").click()
    page.locator('button[data-board="4"][data-cell="4"]').click()
    expect(page.locator('button[data-board="4"][data-cell="4"] .mark.x')).to_be_visible()
    page.goto(base + "/#tutorial")
    page.locator('button[data-board="4"][data-cell="4"]').click()
    expect(page.locator('[data-recording-feedback]')).to_contain_text("Review is required")
    assert "lesson:opening" in saved(page, UNASSIGNED)["completed"]
    ctx.set_offline(False)
    ctx.close()
    print("PASS service worker offline reload, local gameplay and safe unassigned training completion")

def cross_tab_storage(base, browser):
    ctx = browser.new_context(service_workers="block")
    user = register(ctx, base, "qa_concurrent")
    a, b = ctx.new_page(), ctx.new_page()
    for page in (a, b):
        page.goto(base + "/#menu")
        page.evaluate("""async () => {
            const {TrainingProgressController} = await import('/client/training-controller.js');
            const {createBrowserTrainingCoordination} = await import('/client/training-coordination.js');
            const {resolveTrainingIdentity} = await import('/client/training-identity.js');
            window.abort = new AbortController();
            window.ctrl = new TrainingProgressController({
                storage: localStorage, signal: abort.signal,
                coordination: createBrowserTrainingCoordination(),
                resolveIdentity: async signal => {
                    if (window.holdIdentity) await new Promise(r => window.releaseIdentity = r);
                    return resolveTrainingIdentity(signal);
                }
            });
            await ctrl.initialize();
        }""")
    key = account_key(user)
    seed(a, GUEST, progress("lesson:concurrent-import-a", "lesson:concurrent-import-b"))
    # Hold the write lock until both separate pages have queued commits.
    a.evaluate("""() => {
        window.locked = false;
        void navigator.locks.request('tactix.training.write', async () => {
            window.locked = true;
            await new Promise(r => window.releaseWrite = r);
        });
    }""")
    a.wait_for_function("window.locked")
    for page, item in ((a, "lesson:concurrent-import-a"), (b, "lesson:concurrent-import-b")):
        page.evaluate("""id => {
            const result = ctrl.getImportReview('guest');
            if (!result.ok) throw new Error(result.reason);
            window.job = ctrl.importVerifiedProgress(result.review, [id], true);
        }""", item)
    a.wait_for_function("""async () => (await navigator.locks.query()).pending.filter(
        l => l.name === 'tactix.training.write').length >= 2""")
    a.evaluate("releaseWrite()")
    for page in (a, b):
        result = page.evaluate("job")
        assert result["ok"] and len(result["imported"]) == 1, result
    assert saved(a, key)["completed"] == ["lesson:concurrent-import-a", "lesson:concurrent-import-b"]
    assert saved(a, GUEST) == progress("lesson:concurrent-import-a", "lesson:concurrent-import-b")
    print("PASS cross-tab simultaneous imports retain both records and original source")
    # Overlap two genuine staged completions and forbid recovery during either one.
    for page, item in ((a, "lesson:concurrent-a"), (b, "lesson:concurrent-b")):
        page.evaluate("""id => {
            window.holdIdentity = true;
            window.job = ctrl.recordVerifiedCompletion([id], ctrl.beginAttempt());
        }""", item)
        page.wait_for_function("typeof window.releaseIdentity === 'function'")
    entries = saved(a, JOURNAL)["entries"]
    assert len(entries) == 2, entries
    denied = b.evaluate("id=>ctrl.recoverCompletionCoordinated(id)", entries[0]["id"])
    assert denied == {"ok": False, "reason": "busy"}, denied
    for page in (a, b):
        page.evaluate("() => {window.holdIdentity = false; releaseIdentity();}")
    for page in (a, b):
        result = page.evaluate("job")
        assert result["ok"] and result["destination"] == "account", result
    assert saved(a, JOURNAL)["entries"] == []
    assert saved(a, key)["completed"] == sorted([
        "lesson:concurrent-a", "lesson:concurrent-b",
        "lesson:concurrent-import-a", "lesson:concurrent-import-b"])
    print("PASS two-tab journal staging, completion preservation and active recovery exclusion")
    # Concurrent server reconciliations must retain all four locally staged IDs.
    a.evaluate("() => {window.job = ctrl.synchronize();}")
    b.evaluate("() => {window.job = ctrl.synchronize();}")
    for page in (a, b):
        page.evaluate("job")
    assert saved(a, key)["pending"] == [], saved(a, key)
    assert len(saved(a, key)["completed"]) == 4
    print("PASS cross-tab synchronization preserves the union and drains pending records")
    seed(a, JOURNAL, {"version": 1, "entries": [{"id":"recover-race","items":["lesson:recover-race"]}]})
    a.evaluate("() => {window.job = ctrl.recoverCompletionCoordinated('recover-race');}")
    b.evaluate("() => {window.job = ctrl.recoverCompletionCoordinated('recover-race');}")
    results = [page.evaluate("job") for page in (a, b)]
    assert sum(r["ok"] for r in results) == 1, results
    assert saved(a, JOURNAL)["entries"] == []
    assert saved(a, UNASSIGNED)["completed"] == ["lesson:recover-race"]
    assert len(saved(a, key)["completed"]) == 4
    print("PASS exclusive cross-tab recovery cannot double-consume or attribute records")
    ctx.close()

if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as folder, socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        sock.close()
        base = f"http://127.0.0.1:{port}"
        env = {**os.environ, "DATABASE_PATH": str(Path(folder) / "test.sqlite"),
               "PUBLIC_ORIGIN": base, "DATABASE_BACKEND": "sqlite"}
        proc = subprocess.Popen(["node", "server/local.mjs", "--port", str(port)],
                                cwd=ROOT, env=env, stdout=subprocess.DEVNULL)
        try:
            for _ in range(100):
                try:
                    with urlopen(base + "/auth/info", timeout=0.5): break
                except OSError: time.sleep(0.1)
            else: raise RuntimeError("Test server did not start")
            with sync_playwright() as playwright:
                chromium = os.environ.get("CHROMIUM_PATH")
                if not chromium and not os.environ.get("PLAYWRIGHT_BUNDLED_CHROMIUM"):
                    chromium = shutil.which("chromium")
                browser = playwright.chromium.launch(executable_path=chromium, args=["--no-sandbox"])
                try:
                    run(base, browser)
                    gameplay_smoke(base, browser)
                    multiplayer_smoke(base, browser)
                    offline_smoke(base, browser)
                    cross_tab_storage(base, browser)
                finally: browser.close()
        finally:
            proc.terminate()
            proc.wait(timeout=10)
