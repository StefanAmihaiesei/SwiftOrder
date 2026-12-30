from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker
from config import DATABASE_URL

IS_SQLITE = DATABASE_URL.startswith("sqlite")

engine = create_engine(
    DATABASE_URL,
    connect_args={"check_same_thread": False, "timeout": 15} if IS_SQLITE else {},
)

if IS_SQLITE:
    @event.listens_for(engine, "connect")
    def enable_foreign_keys(dbapi_connection, connection_record):
        dbapi_connection.execute("PRAGMA foreign_keys=ON")

SessionLocal = sessionmaker(bind=engine)


def initialize_database():
    """Create missing tables and apply additive upgrades; existing rows are kept."""
    from models import Base, new_version
    from sqlalchemy import inspect, text
    Base.metadata.create_all(engine)
    inspector = inspect(engine)
    order_item_columns = {column["name"] for column in inspector.get_columns("order_items")}
    product_columns = {column["name"] for column in inspector.get_columns("products")}
    with engine.begin() as connection:
        if "product_name" not in order_item_columns:
            connection.execute(text("ALTER TABLE order_items ADD COLUMN product_name VARCHAR"))
        if "version" not in product_columns:
            connection.execute(text("ALTER TABLE products ADD COLUMN version VARCHAR"))
        # create_all does not add indexes to tables that already exist.
        if IS_SQLITE:
            connection.execute(text("CREATE INDEX IF NOT EXISTS ix_order_items_order_id ON order_items(order_id)"))
            connection.execute(text("CREATE INDEX IF NOT EXISTS ix_orders_status_created ON orders(status, created_at, id)"))
        missing = connection.execute(
            text("SELECT id FROM products WHERE version IS NULL OR version = ''")
        ).scalars().all()
        for product_id in missing:
            connection.execute(
                text("UPDATE products SET version = :version WHERE id = :id"),
                {"version": new_version(), "id": product_id},
            )
