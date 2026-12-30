import json
from datetime import timezone
from decimal import Decimal
from hashlib import sha256
from typing import Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from sqlalchemy import func, update
from sqlalchemy.exc import IntegrityError

from database import SessionLocal
from dependencies import get_current_staff
from models import (ACTIVE_STATUSES, CLOSED_STATUSES, Order, OrderItem, OrderReceipt, Product,
                    RestaurantTable)
from schemas import OrderCreate, OrderStatusUpdate

router = APIRouter()

CENT = Decimal("0.01")
ALLOWED_TRANSITIONS = {
    "NEW": {"PREPARING", "CANCELED"},
    "PREPARING": {"DELIVERED", "CANCELED"},
}


def money(value) -> Decimal:
    return Decimal(str(value))


def as_utc(value):
    # SQLite returns naive datetimes; they are stored in UTC.
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value


def serialize_orders(db, rows):
    """rows: (Order, table_number) pairs, already in the desired order."""
    orders = {}
    totals = {}
    for order, table_number in rows:
        orders[order.id] = {
            "order_id": order.id,
            "table_number": table_number,
            "status": order.status,
            "created_at": as_utc(order.created_at).isoformat(),
            "items": [],
            "total": 0.0,
        }
        totals[order.id] = Decimal(0)
    if not orders:
        return []
    item_rows = (
        db.query(OrderItem, func.coalesce(OrderItem.product_name, Product.name))
        .outerjoin(Product, OrderItem.product_id == Product.id)
        .filter(OrderItem.order_id.in_(list(orders)))
        .order_by(OrderItem.id.asc())
        .all()
    )
    for item, product_name in item_rows:
        subtotal = money(item.unit_price) * item.quantity
        totals[item.order_id] += subtotal
        orders[item.order_id]["items"].append({
            "product_id": item.product_id,
            "name": product_name,
            "quantity": item.quantity,
            "unit_price": item.unit_price,
            "subtotal": float(subtotal.quantize(CENT)),
        })
    for order_id, total in totals.items():
        orders[order_id]["total"] = float(total.quantize(CENT))
    return list(orders.values())


def orders_query(db):
    return db.query(Order, RestaurantTable.number).join(
        RestaurantTable, Order.table_id == RestaurantTable.id
    )


def order_details(db, order_id):
    rows = orders_query(db).filter(Order.id == order_id).all()
    if not rows:
        raise HTTPException(404, "Comanda nu există.")
    return serialize_orders(db, rows)[0]


def order_summary(db, order_id):
    details = order_details(db, order_id)
    return {key: details[key] for key in ("order_id", "table_number", "status", "total")}


def order_fingerprint(data: OrderCreate) -> str:
    # exclude_none keeps the hash of legacy requests (items without version) unchanged.
    payload = data.model_dump(exclude_none=True)
    return sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()


def saved_result(db, idempotency_key, fingerprint):
    if not idempotency_key:
        return None
    receipt = db.get(OrderReceipt, idempotency_key)
    if receipt is None:
        return None
    if receipt.payload_hash != fingerprint:
        raise HTTPException(409, "Aceeași cheie a fost folosită pentru altă comandă.")
    return order_summary(db, receipt.order_id)


@router.post("/orders", status_code=201)
def create_order(data: OrderCreate, idempotency_key: str | None = Header(default=None, min_length=16, max_length=128)):
    fingerprint = order_fingerprint(data)
    quantities = {}
    versions = {}
    for item in data.items:
        quantities[item.product_id] = quantities.get(item.product_id, 0) + item.quantity
        versions.setdefault(item.product_id, set()).add(item.version)
        if quantities[item.product_id] > 99:
            raise HTTPException(422, "Maximum 99 bucăți dintr-un produs.")
    with SessionLocal() as db:
        # A saved receipt always wins, even if the menu changed since.
        previous = saved_result(db, idempotency_key, fingerprint)
        if previous:
            return previous
        table = db.query(RestaurantTable).filter(RestaurantTable.qr_token == data.qr_token).first()
        if table is None:
            raise HTTPException(404, "Masa nu a fost găsită. Scanează din nou QR-ul.")
        try:
            order = Order(table_id=table.id)
            db.add(order)
            # The first INSERT takes SQLite's write lock: from here on, no other
            # request can change products or save this receipt until we finish.
            db.flush()
            previous = saved_result(db, idempotency_key, fingerprint)
            if previous:
                db.rollback()
                return previous
            # A table deleted and recreated before the INSERT can reuse its ID.
            if db.query(RestaurantTable.qr_token).filter_by(id=table.id).scalar() != data.qr_token:
                raise HTTPException(404, "Masa s-a schimbat. Scanează din nou QR-ul.")
            checked = []
            changed = []
            for product_id, quantity in quantities.items():
                product = db.get(Product, product_id)
                if product is None:
                    raise HTTPException(404, "Un produs nu mai există. Reîncarcă meniul.")
                if product.available != 1:
                    raise HTTPException(409, f"{product.name} nu mai este disponibil. Actualizează coșul.")
                if product.version is None or versions[product_id] != {product.version}:
                    changed.append(product.name)
                checked.append((product, quantity))
            if changed:
                raise HTTPException(
                    409,
                    "Meniul s-a schimbat pentru: " + ", ".join(changed)
                    + ". Verifică prețurile din coș și confirmă din nou comanda.",
                )
            for product, quantity in checked:
                db.add(OrderItem(order_id=order.id, product_id=product.id, product_name=product.name,
                                 quantity=quantity, unit_price=product.price))
            if idempotency_key:
                db.add(OrderReceipt(key=idempotency_key, payload_hash=fingerprint, order_id=order.id))
            db.commit()
        except IntegrityError:
            db.rollback()
            previous = saved_result(db, idempotency_key, fingerprint)
            if previous:
                return previous
            raise HTTPException(409, "Meniul sau masa s-au schimbat. Reîncarcă și încearcă din nou.")
        return order_summary(db, order.id)


@router.get("/orders", dependencies=[Depends(get_current_staff)])
def get_orders(
    view: Literal["active", "history"] | None = None,
    limit: int = Query(default=20, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
):
    with SessionLocal() as db:
        query = orders_query(db)
        if view == "active":
            query = query.filter(Order.status.in_(ACTIVE_STATUSES))
        if view == "history":
            query = (query.filter(Order.status.in_(CLOSED_STATUSES))
                     .order_by(Order.created_at.desc(), Order.id.desc())
                     .limit(limit).offset(offset))
        else:
            # Without view: every order, oldest first (original behavior).
            query = query.order_by(Order.created_at.asc(), Order.id.asc())
        return serialize_orders(db, query.all())


@router.get("/orders/{order_id}", dependencies=[Depends(get_current_staff)])
def get_order_details(order_id: int):
    with SessionLocal() as db:
        return order_details(db, order_id)


@router.patch("/orders/{order_id}/status", dependencies=[Depends(get_current_staff)])
def update_order_status(order_id: int, changes: OrderStatusUpdate):
    with SessionLocal() as db:
        order = db.get(Order, order_id)
        if order is None:
            raise HTTPException(404, "Comanda nu există.")
        current = order.status
        if changes.status == current:
            return {"order_id": order.id, "status": current}
        if changes.status not in ALLOWED_TRANSITIONS.get(current, set()):
            raise HTTPException(409, "Tranziție de status nepermisă.")
        # Conditional write: fails if another request changed the status meanwhile.
        result = db.execute(
            update(Order)
            .where(Order.id == order_id, Order.status == current)
            .values(status=changes.status)
            .execution_options(synchronize_session=False)
        )
        if result.rowcount != 1:
            db.rollback()
            latest = db.get(Order, order_id)
            if latest is not None and latest.status == changes.status:
                return {"order_id": order_id, "status": latest.status}
            raise HTTPException(409, "Comanda a fost actualizată între timp. Reîncarcă lista.")
        db.commit()
        return {"order_id": order_id, "status": changes.status}
