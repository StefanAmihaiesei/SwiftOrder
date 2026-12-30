from datetime import datetime, timezone
from uuid import uuid4
from sqlalchemy import (Boolean, CheckConstraint, Column, DateTime, Float, ForeignKey, Integer, String)
from sqlalchemy.orm import declarative_base

Base = declarative_base()

ORDER_STATUSES = ("NEW", "PREPARING", "DELIVERED", "CANCELED")
ACTIVE_STATUSES = ("NEW", "PREPARING")
CLOSED_STATUSES = ("DELIVERED", "CANCELED")
STAFF_ROLES = ("WAITER", "MANAGER")


def new_version() -> str:
    """Opaque product version; random, so it never repeats after deletion or ID reuse."""
    return uuid4().hex


def _in(column, values):
    return f"{column} IN ({', '.join(repr(value) for value in values)})"


# CHECK constraints only apply to databases created by create_all; older SQLite
# files keep their original tables and rely on API validation.
class Product(Base):
    __tablename__ = "products"
    __table_args__ = (
        CheckConstraint("price >= 0", name="ck_products_price"),
        CheckConstraint("available IN (0, 1)", name="ck_products_available"),
        {"sqlite_autoincrement": True},
    )

    id = Column(Integer, primary_key=True)
    name = Column(String, nullable=False)
    price = Column(Float, nullable=False)
    available = Column(Integer, nullable=False)
    category = Column(String, nullable=False, default="Altele")
    version = Column(String, nullable=False, default=new_version)

class RestaurantTable(Base):
    __tablename__ = "restaurant_tables"

    id = Column(Integer, primary_key=True)
    number = Column(Integer, nullable=False, unique=True)
    qr_token = Column(String, nullable=False, unique=True)

class Order(Base):
    __tablename__ = "orders"
    __table_args__ = (CheckConstraint(_in("status", ORDER_STATUSES), name="ck_orders_status"),)

    id = Column(Integer, primary_key=True)
    table_id = Column(Integer, ForeignKey("restaurant_tables.id"), nullable=False)
    status = Column(String, nullable=False, default="NEW")
    created_at = Column(DateTime, nullable=False, default=lambda: datetime.now(timezone.utc))

class OrderItem(Base):
    __tablename__ = "order_items"
    __table_args__ = (
        CheckConstraint("quantity > 0", name="ck_order_items_quantity"),
        CheckConstraint("unit_price >= 0", name="ck_order_items_unit_price"),
    )

    id = Column(Integer, primary_key=True)
    order_id = Column(Integer, ForeignKey("orders.id"), nullable=False)
    product_id = Column(Integer, ForeignKey("products.id"), nullable=False)
    product_name = Column(String, nullable=True)
    quantity = Column(Integer, nullable=False)
    unit_price = Column(Float, nullable=False)

class StaffUser(Base):
    __tablename__ = "staff_users"
    __table_args__ = (CheckConstraint(_in("role", STAFF_ROLES), name="ck_staff_users_role"),)

    id = Column(Integer, primary_key = True)
    username = Column(String, nullable=False, unique=True)
    password_hash = Column(String, nullable=False)
    role = Column(String, nullable=False)
    is_active = Column(Boolean, nullable=False, default=True)

class StaffSession(Base):
    __tablename__ = "staff_sessions"

    id = Column(Integer, primary_key=True)
    user_id = Column(
        Integer, ForeignKey("staff_users.id"), nullable=False
    )
    token_hash = Column(String, nullable=False, unique=True)
    created_at = Column(
        DateTime,
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
    )
    expires_at = Column(DateTime, nullable=False)

class OrderReceipt(Base):
    __tablename__ = "order_receipts"

    key = Column(String, primary_key=True)
    payload_hash = Column(String, nullable=False)
    order_id = Column(Integer, ForeignKey("orders.id"), nullable=False)
