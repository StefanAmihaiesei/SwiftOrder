from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import delete, update
from sqlalchemy.exc import IntegrityError
from database import SessionLocal
from dependencies import require_manager
from models import OrderItem, Product, new_version
from schemas import ProductCreate, ProductUpdate

router = APIRouter()

# Changing any of these invalidates carts built from the old menu.
VERSIONED_FIELDS = {"name", "price", "available"}
STALE_PRODUCT = "Produsul a fost modificat între timp. Reîncarcă lista și încearcă din nou."


@router.get("/products")
def get_products():
    with SessionLocal() as db:
        return db.query(Product).order_by(Product.id).all()


@router.post("/products", dependencies=[Depends(require_manager)])
def create_product(product: ProductCreate):
    with SessionLocal() as db:
        new_product = Product(**product.model_dump(), version=new_version())
        db.add(new_product)
        db.commit()
        db.refresh(new_product)
        return new_product


@router.get("/products/{product_id}")
def get_product(product_id: int):
    with SessionLocal() as db:
        product = db.get(Product, product_id)
        if product is None:
            raise HTTPException(404, "Produsul nu există.")
        return product


@router.patch("/products/{product_id}", dependencies=[Depends(require_manager)])
def update_product(product_id: int, changes: ProductUpdate):
    updates = changes.model_dump(exclude_unset=True)
    expected_version = updates.pop("version", None)
    if any(value is None for value in updates.values()):
        raise HTTPException(400, "Date de actualizare invalide.")
    with SessionLocal() as db:
        product = db.get(Product, product_id)
        if product is None:
            raise HTTPException(404, "Produsul nu există.")
        current_version = product.version
        if expected_version is not None and expected_version != current_version:
            raise HTTPException(409, STALE_PRODUCT)
        if any(key in VERSIONED_FIELDS and getattr(product, key) != value for key, value in updates.items()):
            updates["version"] = new_version()
        if updates:
            same_version = (Product.version == current_version if current_version is not None
                            else Product.version.is_(None))
            # Conditional write: a concurrent edit makes this match zero rows.
            result = db.execute(
                update(Product).where(Product.id == product_id, same_version)
                .values(**updates).execution_options(synchronize_session=False)
            )
            if result.rowcount != 1:
                db.rollback()
                raise HTTPException(409, STALE_PRODUCT)
            db.commit()
        db.refresh(product)
        return product


@router.delete("/products/{product_id}", dependencies=[Depends(require_manager)])
def delete_product(product_id: int, version: str | None = None):
    with SessionLocal() as db:
        product = db.get(Product, product_id)
        if product is None:
            raise HTTPException(404, "Produsul nu există.")
        if db.query(OrderItem.id).filter(OrderItem.product_id == product_id).first():
            raise HTTPException(
                409,
                "Produsul apare în comenzi și nu poate fi șters. Editează-l și debifează disponibilitatea.",
            )
        expected = version if version is not None else product.version
        try:
            result = db.execute(
                delete(Product).where(Product.id == product_id, Product.version == expected)
                .execution_options(synchronize_session=False)
            )
            if result.rowcount != 1:
                raise HTTPException(409, STALE_PRODUCT)
            db.commit()
        except IntegrityError:
            db.rollback()
            raise HTTPException(
                409,
                "Produsul este folosit în comenzi și nu poate fi șters. Marchează-l indisponibil.",
            )
        return {"message": "Produsul a fost șters."}
