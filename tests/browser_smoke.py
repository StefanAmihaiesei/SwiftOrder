"""Optional browser regression. Always uses a temporary SQLite database."""
import os
import re
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path
import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
_test_dir = tempfile.TemporaryDirectory(prefix="swiftorder-browser-")
os.environ["DATABASE_URL"] = "sqlite:///" + str(Path(_test_dir.name) / "browser.db")
os.environ["COOKIE_SECURE"] = "false"
os.environ.pop("PUBLIC_BASE_URL", None)
from database import initialize_database, SessionLocal
from models import StaffUser, Product, RestaurantTable, Order, OrderItem
from security import hash_password
initialize_database()
with SessionLocal() as db:
    db.add(StaffUser(username="demo-manager", password_hash=hash_password("demo-password-123"), role="MANAGER", is_active=True))
    for name, price, category in [("Pizza Margherita", 35, "Pizza"), ("Espresso", 10, "Băuturi calde"), ("Specialitatea casei", 25, "Recomandări")]:
        db.add(Product(name=name, price=price, available=1, category=category))
    db.add(RestaurantTable(number=5, qr_token="ui-demo-table-token"))
    db.commit()
with socket.socket() as probe:
    probe.bind(("127.0.0.1", 0))
    port = probe.getsockname()[1]
BASE_URL = f"http://127.0.0.1:{port}"
server = subprocess.Popen([sys.executable, "-m", "uvicorn", "main:app", "--host", "127.0.0.1", "--port", str(port), "--log-level", "error"], cwd=ROOT)
import atexit

def cleanup():
    server.terminate()
    try:
        server.wait(timeout=5)
    except subprocess.TimeoutExpired:
        server.kill()
        server.wait()
atexit.register(cleanup)
for attempt in range(100):
    try:
        if httpx.get(BASE_URL + "/health").status_code == 200:
            break
    except httpx.ConnectError:
        pass
    time.sleep(0.05)
else:
    raise RuntimeError("Test server did not start")

from pathlib import Path
from playwright.sync_api import sync_playwright, expect

out = Path(os.getenv('BROWSER_ARTIFACT_DIR', str(ROOT / 'artifacts')))
out.mkdir(parents=True, exist_ok=True)
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.getenv('BROWSER_EXECUTABLE'), headless=True, args=['--no-sandbox'])
    context = browser.new_context(viewport={'width': 390, 'height': 844})
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(f'{BASE_URL}/menu?token=ui-demo-table-token')
    expect(page.locator('#table-info')).to_have_text('Masa 5')
    page.get_by_role('button', name='Adaugă Pizza Margherita în coș').click()
    expect(page.locator('#cart-count')).to_have_text('1')
    page.reload()
    expect(page.locator('#cart-count')).to_have_text('1')
    page.get_by_role('button', name='Recomandări', exact=True).click()
    expect(page.locator('#products')).to_contain_text('Specialitatea casei')
    page.locator('#menu-search').fill('Espresso')
    expect(page.locator('#products')).to_contain_text('Espresso')
    expect(page.locator('#products .product-card')).to_have_count(1)
    page.get_by_role('button', name='Adaugă Espresso în coș').click()
    page.get_by_role('button', name='Pizza', exact=True).click()
    expect(page.locator('#menu-search')).to_have_value('')
    expect(page.locator('#products')).to_contain_text('Pizza Margherita')
    page.screenshot(path=str(out / 'menu-mobile.png'), full_page=True)
    page.locator('#open-cart').click()
    expect(page.locator('#cart-dialog')).to_be_visible()
    expect(page.locator('#cart-total')).to_contain_text('45')
    page.screenshot(path=str(out / 'cart-mobile.png'), full_page=True)
    # Drop first response after server has committed; retry must resolve same order.
    attempts = []
    def record_order(request):
        if request.method == 'POST' and request.url == f'{BASE_URL}/orders':
            attempts.append((request.headers['idempotency-key'], request.post_data_json))
    page.on('request', record_order)

    def drop_response(route):
        assert route.fetch().status == 201
        route.abort('failed')
    page.route('**/orders', drop_response, times=1)
    page.locator('#place-order').click()
    expect(page.locator('#cart-dialog')).to_contain_text('Nu am putut confirma')
    # A second outage during startup must not overwrite the unresolved order.
    page.route('**/tables/by-token/*', lambda route: route.abort(), times=1)
    page.reload()
    expect(page.locator('#table-info')).to_contain_text('Nu am putut verifica')
    page.wait_for_load_state('networkidle')
    page.reload()
    expect(page.locator('#order-message')).to_contain_text('așteaptă confirmare')
    page.locator('#open-cart').click()
    page.locator('#place-order').click()
    expect(page.locator('#order-message')).to_contain_text('Comanda #1 a fost plasată')
    expect(page.locator('#cart-count')).to_have_text('0')
    assert len(attempts) == 2 and attempts[0] == attempts[1], attempts
    page.remove_listener('request', record_order)
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    page.goto(f'{BASE_URL}/login')
    page.locator('#username').fill('demo-manager')
    page.locator('#password').fill('demo-password-123')
    page.get_by_role('button', name='Intră în cont').click()
    expect(page).to_have_url(f'{BASE_URL}/admin')
    expect(page.locator('#staff-info')).to_contain_text('Manager')
    expect(page.locator('#orders .order-card')).to_have_count(1)
    # Change the price from the manager session while a customer has the old menu open.
    customer = browser.new_page(viewport={"width": 360, "height": 740})
    customer.on('pageerror', lambda error: errors.append(str(error)))
    customer.goto(f'{BASE_URL}/menu?token=ui-demo-table-token')
    customer.get_by_role('button', name='Adaugă Pizza Margherita în coș').click()
    customer.locator('#open-cart-bottom').click()
    customer.locator('[data-qty-action="increase"]').click()
    expect(customer.locator('#cart-total')).to_contain_text('70')
    customer.locator('[data-qty-action="decrease"]').click()
    pizza = next(p for p in context.request.get(f'{BASE_URL}/products').json() if p['name'] == 'Pizza Margherita')
    product_url = f'{BASE_URL}/products/{pizza["id"]}'
    assert context.request.patch(product_url, data={"price": 42}).ok
    customer.locator('#place-order').click()
    expect(customer.locator('#accept-cart-changes')).to_be_visible()
    expect(customer.locator('#place-order')).to_be_disabled()
    expect(customer.locator('#cart')).to_contain_text('42')
    assert len(context.request.get(f'{BASE_URL}/orders').json()) == 1
    customer.screenshot(path=str(out / 'price-change.png'))
    customer.reload()
    customer.locator('#open-cart-bottom').click()
    expect(customer.locator('#place-order')).to_be_disabled()
    customer.locator('#accept-cart-changes').click()
    expect(customer.locator('#cart-total')).to_contain_text('42')
    customer.route('**/orders', drop_response, times=1)
    customer.locator('#place-order').click()
    expect(customer.locator('#cart-dialog')).to_contain_text('Nu am putut confirma')
    assert context.request.get(f'{BASE_URL}/orders/2').json()['total'] == 42
    page.locator('#show-active').click()
    cancel = page.locator('[data-order-id="2"][data-order-action="cancel"]')
    cancel.click()
    page.locator('#dismiss-cancel-order').click()
    expect(cancel).to_be_visible()
    cancel.click()
    page.locator('#confirm-cancel-order').click()
    expect(cancel).to_have_count(0)
    assert context.request.get(f'{BASE_URL}/orders/2').json()['status'] == 'CANCELED'
    # A failed refresh must keep the staff's current order on screen.
    page.route('**/orders?view=active', lambda route: route.abort(), times=1)
    page.locator('#show-active').click()
    expect(page.locator('#refresh-status')).to_have_class(re.compile('refresh-error'))
    expect(page.locator('#orders .order-card')).to_have_count(1)
    customer.locator('#place-order').click()
    expect(customer.locator('#order-message')).to_contain_text('Comanda #2 a fost anulată')
    assert len(context.request.get(f'{BASE_URL}/orders').json()) == 2
    customer.close()
    page.get_by_role('button', name='Gestionare meniu', exact=True).click()
    page.locator('#add-product').click()
    page.locator('#product-name').fill('Produs nou')
    page.locator('#product-category').fill('Categorie nouă')
    page.locator('#product-price').fill('19.90')
    page.locator('#save-product').click()
    expect(page.locator('#menu-message')).to_contain_text('salvat')
    expect(page.locator('#managed-products')).to_contain_text('Produs nou')
    page.get_by_role('button', name='Editează Produs nou', exact=True).click()
    page.locator('#product-name').fill('Produs editat')
    page.locator('#save-product').click()
    expect(page.locator('#managed-products')).to_contain_text('Produs editat')
    page.get_by_role('button', name='Șterge Produs editat', exact=True).click()
    page.locator('#save-product').click()
    expect(page.locator('#managed-products')).not_to_contain_text('Produs editat')
    page.get_by_role('button', name='Mese și QR', exact=True).click()
    page.locator('#table-number').fill('12')
    page.locator('#table-form button').click()
    expect(page.locator('#managed-tables')).to_contain_text('Masa 12')
    expect(page.locator('#managed-tables .qr-preview')).to_have_count(2)
    assert page.locator('.qr-preview').first.evaluate('(img) => img.complete && img.naturalWidth > 0')
    page.screenshot(path=str(out / 'tables-mobile.png'), full_page=True)
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    page.get_by_role('button', name='Personal', exact=True).click()
    page.locator('#staff-username').fill('ui-waiter')
    page.locator('#staff-password').fill('waiter-password-123')
    page.locator('#staff-form button').click()
    expect(page.locator('#managed-staff')).to_contain_text('ui-waiter')
    page.locator('#logout-button').click()
    expect(page).to_have_url(f'{BASE_URL}/login')
    page.locator('#username').fill('ui-waiter')
    page.locator('#password').fill('waiter-password-123')
    page.get_by_role('button', name='Intră în cont').click()
    expect(page.locator('#staff-navigation')).to_be_hidden()
    expect(page.locator('#orders .order-card')).to_have_count(1)
    page.get_by_role('button', name='Începe prepararea').click()
    page.get_by_role('button', name='Marchează livrată').click()
    page.get_by_role('button', name='Istoric', exact=True).click()
    expect(page.locator('#orders')).to_contain_text('Livrată')
    expect(page.locator('#orders')).to_contain_text('Anulată')
    page.set_viewport_size({'width': 1280, 'height': 900})
    page.screenshot(path=str(out / 'orders-desktop.png'), full_page=True)
    # Add a second page of completed orders and navigate both ways.
    with SessionLocal() as db:
        for _ in range(20):
            completed = Order(table_id=1, status='DELIVERED')
            db.add(completed)
            db.flush()
            db.add(OrderItem(order_id=completed.id, product_id=pizza['id'], product_name=pizza['name'],
                             quantity=1, unit_price=42))
        db.commit()
    page.locator('#show-history').click()
    expect(page.locator('#orders .order-card')).to_have_count(20)
    page.locator('#load-more-history').click()
    expect(page.locator('#orders .order-card')).to_have_count(2)
    expect(page.locator('#orders')).to_contain_text('Anulată')
    expect(page.locator('#load-more-history')).to_be_hidden()
    page.locator('#newer-history').click()
    expect(page.locator('#orders .order-card')).to_have_count(20)
    expect(page.locator('#newer-history')).to_be_hidden()
    page.goto(f'{BASE_URL}/menu')
    expect(page.locator('#table-info')).to_contain_text('Scanează')
    expect(page.locator('#open-cart')).to_be_hidden()
    assert page.locator('.product-add:visible').count() == 0
    page.emulate_media(color_scheme='dark')
    page.screenshot(path=str(out / 'menu-dark.png'), full_page=True)
    assert errors == [], errors
    browser.close()
print('Browser flow passed: mobile cart persistence, custom categories, search, retry after two outages, price reconfirmation, cancellation, offline refresh, history paging, product CRUD, tables/QR, staff creation, waiter delivery/history, desktop/dark, no JS errors.')
