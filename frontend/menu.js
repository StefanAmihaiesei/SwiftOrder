const params = new URLSearchParams(window.location.search);
const qrToken = params.get("token");
let isSubmitting = false;
let tableIsValid = false;
let tableCheckFailed = false;
let productsLoaded = false;
let cartHydrated = false;
let productsLoadPromise = null;
const cart = [];
const storageKey = "swiftorder-cart:" + (qrToken || "preview");
const orderMessage = document.getElementById("order-message");
const cartMessage = document.getElementById("cart-message");
const acceptCartChangesButton = document.getElementById("accept-cart-changes");
const searchInput = document.getElementById("menu-search");
let pendingOrder = null;

let products = [];
const productsContainer = document.getElementById("products");
const cartSection = document.getElementById("cart-section");
const cartContainer = document.getElementById("cart");
const placeOrderButton = document.getElementById("place-order");
const categoriesContainer = document.getElementById("categories");
const categoryTitle = document.getElementById("category-title");
const foodButton = document.getElementById("show-food");
const drinksButton = document.getElementById("show-drinks");
const cartDesktopSlot = document.getElementById("cart-desktop-slot");
const cartDialog = document.getElementById("cart-dialog");
const openCartButton = document.getElementById("open-cart");
const closeCartButton = document.getElementById("close-cart");
const cartCount = document.getElementById("cart-count");
const cartButtonTotal = document.getElementById("cart-button-total");
const cartTotal = document.getElementById("cart-total");
const mobileCartBar = document.getElementById("mobile-cart-bar");
const openCartBottomButton = document.getElementById("open-cart-bottom");
const mobileCartLabel = document.getElementById("mobile-cart-label");
const mobileCartTotal = document.getElementById("mobile-cart-total");
const mobileView = window.matchMedia("(max-width: 700px)");
const priceFormatter = new Intl.NumberFormat("ro-RO", {
    style: "currency",
    currency: "RON"
});

function serializeCartItem(item) {
    const entry = {
        id: item.id,
        name: item.name,
        price: item.price,
        quantity: item.quantity
    };
    if (typeof item.version === "string" && item.version) {
        entry.version = item.version;
    }
    return entry;
}

function saveCart() {
    try {
        localStorage.setItem(storageKey, JSON.stringify({
            items: cart.map(serializeCartItem),
            pendingOrder
        }));
    } catch (_) { /* Ordering still works when browser storage is unavailable. */ }
}

function setOrderMessage(message, isError = false) {
    orderMessage.textContent = message;
    orderMessage.classList.toggle("message-error", Boolean(message) && isError);
}

function setCartMessage(message, isError = false) {
    cartMessage.textContent = message;
    cartMessage.hidden = !message;
    cartMessage.classList.toggle("message-error", Boolean(message) && isError);
}

function setOrderFeedback(message, isError = false) {
    setOrderMessage(message, isError);
    setCartMessage(message, isError);
}

function cartHasConflicts() {
    return cart.some(item => Boolean(item.conflict));
}

function buildConflictSummary() {
    return cartHasConflicts() ? "Verifică modificările din coș și confirmă actualizarea." : "";
}

function serverUsesProductVersions() {
    return products.some(product => typeof product.version === "string" && product.version.length > 0);
}

function reconcileCartWithProducts() {
    if (!productsLoaded || pendingOrder) {
        return false;
    }
    const requireVersion = serverUsesProductVersions();
    for (const item of cart) {
        const current = products.find(product => product.id === item.id);
        if (!current) {
            item.conflict = {
                type: "removed",
                current: null,
                summary: "„" + item.name + "” nu mai există în meniu și va fi eliminat din coș."
            };
            continue;
        }
        if (current.available !== 1) {
            const renamedUnavailable = current.name !== item.name;
            item.conflict = {
                type: "unavailable",
                current: null,
                summary: renamedUnavailable
                    ? "„" + item.name + "” nu mai este disponibil în meniu și va fi eliminat din coș."
                    : "„" + current.name + "” a devenit indisponibil și va fi eliminat din coș."
            };
            continue;
        }
        const missingVersion = requireVersion && (typeof item.version !== "string" || !item.version);
        const versionChanged = requireVersion && !missingVersion && current.version !== item.version;
        const nameChanged = current.name !== item.name;
        const priceChanged = Number(current.price) !== Number(item.price);

        if (nameChanged) {
            item.conflict = {
                type: "replaced",
                current,
                summary: "„" + item.name + "” (" + priceFormatter.format(item.price) + ") s-a modificat în „" + current.name + "” (" + priceFormatter.format(current.price) + ")."
            };
        } else if (priceChanged) {
            item.conflict = {
                type: "price",
                current,
                summary: "Prețul pentru „" + item.name + "” s-a schimbat: " + priceFormatter.format(item.price) + " → " + priceFormatter.format(current.price) + "."
            };
        } else if (missingVersion) {
            item.conflict = {
                type: "legacy",
                current,
                summary: "„" + item.name + "” provine dintr-un coș salvat anterior și necesită reconfirmare."
            };
        } else if (versionChanged) {
            item.conflict = {
                type: "version",
                current,
                summary: "„" + item.name + "” a fost actualizat în meniu și necesită reconfirmare."
            };
        } else {
            item.conflict = null;
        }
    }
    return cartHasConflicts();
}

function acceptCartChanges() {
    if (isSubmitting || pendingOrder) {
        return;
    }
    const updatedItems = [];
    for (const item of cart) {
        if (!item.conflict) {
            updatedItems.push(item);
            continue;
        }
        if (item.conflict.current && item.conflict.current.available === 1) {
            const fresh = item.conflict.current;
            const existing = updatedItems.find(entry => entry.id === fresh.id);
            if (existing) {
                existing.quantity = Math.min(99, existing.quantity + item.quantity);
            } else {
                updatedItems.push({
                    id: fresh.id,
                    name: fresh.name,
                    price: fresh.price,
                    version: fresh.version,
                    quantity: item.quantity,
                    conflict: null
                });
            }
        }
    }
    cart.length = 0;
    cart.push(...updatedItems);
    saveCart();
    if (cart.length > 0) {
        setOrderFeedback("Coșul a fost actualizat cu meniul curent. Poți plasa comanda.", false);
    } else {
        setOrderFeedback("Produsele indisponibile au fost eliminate. Coșul este gol.", false);
    }
    renderCart();
}

acceptCartChangesButton.addEventListener("click", acceptCartChanges);

function restoreCart() {
    if (cartHydrated || !tableIsValid || !productsLoaded) {
        return;
    }
    cartHydrated = true;
    try {
        const saved = JSON.parse(localStorage.getItem(storageKey) || "null");
        if (!saved) {
            renderCart();
            return;
        }
        const hasPending = Boolean(
            saved.pendingOrder &&
            typeof saved.pendingOrder.key === "string" &&
            saved.pendingOrder.key.length >= 16 &&
            saved.pendingOrder.data?.qr_token === qrToken &&
            Array.isArray(saved.pendingOrder.data?.items) &&
            saved.pendingOrder.data.items.length > 0
        );
        if (hasPending) {
            pendingOrder = saved.pendingOrder;
        }
        if (Array.isArray(saved.items)) {
            for (const rawItem of saved.items.slice(0, 100)) {
                if (!rawItem || !Number.isInteger(rawItem.id) || rawItem.id <= 0) continue;
                if (!Number.isInteger(rawItem.quantity) || rawItem.quantity <= 0 || rawItem.quantity > 99) continue;
                const current = products.find(product => product.id === rawItem.id);
                const savedName = typeof rawItem.name === "string" && rawItem.name.trim()
                    ? rawItem.name.trim()
                    : (current ? current.name : "Produs #" + rawItem.id);
                const parsedPrice = Number(rawItem.price);
                const savedPrice = Number.isFinite(parsedPrice) && parsedPrice >= 0
                    ? parsedPrice
                    : (current ? current.price : 0);
                const existing = cart.find(entry => entry.id === rawItem.id);
                if (existing) {
                    existing.quantity = Math.min(99, existing.quantity + rawItem.quantity);
                } else {
                    cart.push({
                        id: rawItem.id,
                        name: savedName,
                        price: savedPrice,
                        version: typeof rawItem.version === "string" && rawItem.version ? rawItem.version : undefined,
                        quantity: rawItem.quantity,
                        conflict: null
                    });
                }
            }
        } else if (hasPending) {
            for (const pendingItem of pendingOrder.data.items.slice(0, 100)) {
                if (!pendingItem || !Number.isInteger(pendingItem.product_id) || !Number.isInteger(pendingItem.quantity)) continue;
                const current = products.find(product => product.id === pendingItem.product_id);
                cart.push({
                    id: pendingItem.product_id,
                    name: current ? current.name : "Produs #" + pendingItem.product_id,
                    price: current ? current.price : 0,
                    version: typeof pendingItem.version === "string" ? pendingItem.version : undefined,
                    quantity: pendingItem.quantity,
                    conflict: null
                });
            }
        }

        if (pendingOrder) {
            setOrderFeedback("O comandă așteaptă confirmare. Apasă Plasează comanda pentru a verifica fără dublare.", false);
        } else if (reconcileCartWithProducts()) {
            setOrderFeedback(buildConflictSummary(), true);
        }
    } catch (_) { /* Ignore malformed browser storage without overwriting valid pending state on transient errors. */ }
    renderCart();
}

searchInput.addEventListener("input", renderProducts);

function updateCartLayout() {
    if (mobileView.matches) {
        cartDialog.append(cartSection);
    } else {
        if (cartDialog.open) {
            cartDialog.close();
        }
        cartDesktopSlot.append(cartSection);
    }
    renderCart();
}

function openMobileCart() {
    if (tableIsValid && mobileView.matches && !cartDialog.open) {
        cartDialog.showModal();
        document.body.classList.add("cart-open");
        closeCartButton.focus();
    }
}

openCartButton.addEventListener("click", openMobileCart);
openCartBottomButton.addEventListener("click", openMobileCart);

closeCartButton.addEventListener("click", function () {
    cartDialog.close();
});

cartDialog.addEventListener("close", function () {
    document.body.classList.remove("cart-open");
});

cartDialog.addEventListener("click", function (event) {
    if (event.target === cartDialog) {
        cartDialog.close();
    }
});

mobileView.addEventListener("change", updateCartLayout);

const defaultGroups = {
    food: [
        "Pizza", "Burgeri", "Paste", "Salate",
        "Garnituri", "Patiserie", "Deserturi"
    ],
    drinks: [
        "Băuturi calde", "Băuturi reci", "Băuturi alcoolice"
    ]
};
const drinkCategoryPattern = /^(băuturi|bauturi|cafea|ceai|vin|vinuri|bere|cocktail|răcoritoare|racoritoare|sucuri)\b/i;

const menuGroups = {food: [], drinks: []};
let selectedGroup = "food";
let selectedCategory = "";

function isDrinkCategory(category) {
    return defaultGroups.drinks.includes(category) || drinkCategoryPattern.test(category.trim());
}

function updateGroups() {
    const categories = [...new Set(products.map(product => product.category))];
    menuGroups.drinks = categories.filter(isDrinkCategory);
    menuGroups.food = categories.filter(category => !isDrinkCategory(category));
    foodButton.hidden = menuGroups.food.length === 0;
    drinksButton.hidden = menuGroups.drinks.length === 0;
    if (!menuGroups[selectedGroup].length) selectedGroup = menuGroups.food.length ? "food" : "drinks";
    if (!menuGroups[selectedGroup].includes(selectedCategory)) selectedCategory = menuGroups[selectedGroup][0] || "";
}

function selectGroup(group) {
    if (searchInput.value) {
        searchInput.value = "";
    }
    selectedGroup = group;
    selectedCategory = menuGroups[group][0] || "";
    renderCategories();
    renderProducts();
}

foodButton.addEventListener("click", function () {
    selectGroup("food");
});
drinksButton.addEventListener("click", function () {
    selectGroup("drinks");
});

function renderMenuLoadError(messageText) {
    productsContainer.replaceChildren();
    const msg = document.createElement("p");
    msg.textContent = messageText;
    const retryButton = document.createElement("button");
    retryButton.type = "button";
    retryButton.className = "secondary-action";
    retryButton.textContent = "Reîncearcă";
    retryButton.addEventListener("click", function () {
        retryInitialLoad();
    });
    productsContainer.append(msg, retryButton);
}

async function loadProducts(options = {}) {
    if (productsLoadPromise) {
        return productsLoadPromise;
    }
    productsLoadPromise = (async function () {
        try {
            const response = await fetch("/products");
            if (!response.ok) {
                if (!productsLoaded) {
                    renderMenuLoadError("Nu am putut încărca meniul. Reîncarcă pagina sau încearcă din nou.");
                }
                return false;
            }
            products = await response.json();
            productsLoaded = true;
            updateGroups();
            renderCategories();
            renderProducts();
            if (cartHydrated && !pendingOrder && !options.skipReconcile) {
                if (reconcileCartWithProducts()) {
                    setOrderFeedback(buildConflictSummary(), true);
                }
            }
            return true;
        } catch (error) {
            console.error(error);
            if (!productsLoaded) {
                renderMenuLoadError("Nu am putut încărca meniul. Verifică conexiunea și încearcă din nou.");
            }
            return false;
        } finally {
            productsLoadPromise = null;
        }
    })();
    return productsLoadPromise;
}

function setCurrentToggle(button, isCurrent) {
    button.classList.toggle("selected", isCurrent);
    if (isCurrent) {
        button.setAttribute("aria-current", "true");
    } else {
        button.removeAttribute("aria-current");
    }
}

function renderCategories() {
    const hadCategoryFocus = categoriesContainer.contains(document.activeElement);
    setCurrentToggle(foodButton, selectedGroup === "food");
    setCurrentToggle(drinksButton, selectedGroup === "drinks");
    categoriesContainer.replaceChildren();
    const categories = menuGroups[selectedGroup];
    for (const category of categories) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = category;
        setCurrentToggle(button, category === selectedCategory);
        button.addEventListener("click", function () {
            if (searchInput.value) {
                searchInput.value = "";
            }
            selectedCategory = category;
            renderCategories();
            renderProducts();
        });

        categoriesContainer.append(button);
    }
    const selectedButton = categoriesContainer.querySelector(".selected");
    if (selectedButton) {
        // Keep the active category visible without scrolling the page vertically.
        categoriesContainer.scrollLeft = mobileView.matches ? Math.max(0, selectedButton.offsetLeft - 8) : 0;
        if (hadCategoryFocus) {
            selectedButton.focus({ preventScroll: true });
        }
    }
}

function syncProductCardStates() {
    document.querySelectorAll("#products .product-add").forEach(function (button) {
        const productId = Number(button.dataset.productId);
        const inCart = cart.find(item => item.id === productId);
        const qty = inCart ? inCart.quantity : 0;
        const badge = button.querySelector(".product-in-cart-badge");
        if (badge) {
            badge.textContent = qty > 0 ? String(qty) : "";
            badge.hidden = qty === 0;
        }
        button.hidden = !tableIsValid;
        button.classList.toggle("has-quantity", qty > 0);
        button.disabled = !tableIsValid || button.dataset.available !== "1" || isSubmitting || Boolean(pendingOrder);
    });
}

function renderProducts() {
    categoryTitle.textContent = searchInput.value.trim() ? "Rezultatele căutării" : selectedCategory || "Meniu";
    productsContainer.replaceChildren();

    const search = searchInput.value.trim().toLocaleLowerCase("ro");
    for (const product of products) {
        if (search ? !product.name.toLocaleLowerCase("ro").includes(search) : product.category !== selectedCategory) {
            continue;
        }
        const card = document.createElement("div");
        card.className = "product-card";
        card.classList.toggle("is-unavailable", product.available !== 1);
        const addButton = document.createElement("button");
        addButton.type = "button";
        const name = document.createElement("h3");
        const price = document.createElement("p");
        const availability = document.createElement("p");
        price.className = "product-price";
        price.textContent = priceFormatter.format(product.price);
        name.textContent = product.name;
        availability.className = "product-availability";
        if (product.available !== 1) {
            availability.textContent = "Indisponibil";
        }
        availability.hidden = product.available === 1;
        addButton.className = "product-add";
        addButton.dataset.available = String(product.available);
        addButton.dataset.productId = String(product.id);
        const addLabel = document.createElement("span");
        addLabel.className = "product-add-text";
        addLabel.textContent = "Adaugă";
        const qtyBadge = document.createElement("span");
        qtyBadge.className = "product-in-cart-badge";
        qtyBadge.setAttribute("aria-hidden", "true");
        qtyBadge.hidden = true;
        addButton.append(addLabel, qtyBadge);
        addButton.hidden = !tableIsValid;
        addButton.disabled = product.available !== 1 || isSubmitting || Boolean(pendingOrder);
        addButton.setAttribute("aria-label", "Adaugă " + product.name + " în coș");
        addButton.addEventListener("click", function () {
            addToCart(product);
        });
        card.append(name, price, availability, addButton);
        productsContainer.append(card);
    }
    if (!productsContainer.children.length) {
        productsContainer.textContent = "Nu există produse în această selecție.";
    } else {
        syncProductCardStates();
    }
}

function effectiveItemUnitPrice(item) {
    if (item.conflict) {
        if (!item.conflict.current || item.conflict.current.available !== 1) {
            return null;
        }
        return item.conflict.current.price;
    }
    return item.price;
}

function renderCart() {
    document.querySelector("main").classList.toggle("ordering-enabled", tableIsValid);
    cartSection.hidden = !tableIsValid;
    cartDesktopSlot.hidden = !tableIsValid || mobileView.matches;
    openCartButton.hidden = !tableIsValid || !mobileView.matches;
    if (!tableIsValid && cartDialog.open) {
        cartDialog.close();
    }

    const total = cart.reduce(function (sum, item) {
        const unitPrice = effectiveItemUnitPrice(item);
        return unitPrice === null ? sum : sum + unitPrice * item.quantity;
    }, 0);
    const quantity = cart.reduce((sum, item) => sum + item.quantity, 0);
    const hasConflicts = cartHasConflicts();

    cartCount.textContent = quantity;
    cartTotal.textContent = priceFormatter.format(total);
    cartButtonTotal.textContent = priceFormatter.format(total);
    openCartButton.setAttribute("aria-label", "Deschide coșul: " + quantity + " produse, total " + priceFormatter.format(total));

    const showBottomBar = tableIsValid && mobileView.matches && (quantity > 0 || Boolean(pendingOrder));
    mobileCartBar.hidden = !showBottomBar;
    document.body.classList.toggle("has-mobile-cart-bar", showBottomBar);
    mobileCartLabel.textContent = pendingOrder
        ? "Confirmă comanda (" + quantity + ")"
        : hasConflicts
            ? "Actualizează coșul (" + quantity + ")"
            : "Vezi comanda (" + quantity + ")";
    mobileCartTotal.textContent = priceFormatter.format(total);
    openCartBottomButton.setAttribute("aria-label", "Deschide coșul: " + quantity + " produse, total " + priceFormatter.format(total));

    const activeEl = document.activeElement;
    const hadCartFocus = Boolean(activeEl && cartContainer.contains(activeEl));
    const focusedProductId = hadCartFocus ? activeEl.dataset?.productId : null;
    const focusedQtyAction = hadCartFocus ? activeEl.dataset?.qtyAction : null;

    cartContainer.replaceChildren();
    acceptCartChangesButton.hidden = !hasConflicts || Boolean(pendingOrder);
    acceptCartChangesButton.disabled = isSubmitting || Boolean(pendingOrder);
    const onlyRemovals = hasConflicts && cart.every(item => item.conflict && !item.conflict.current);
    acceptCartChangesButton.textContent = onlyRemovals
        ? "Elimină produsele indisponibile"
        : "Acceptă actualizarea coșului";

    placeOrderButton.disabled = (cart.length === 0 && !pendingOrder) || hasConflicts || isSubmitting || !tableIsValid;
    placeOrderButton.textContent = isSubmitting
        ? "Se trimite comanda..."
        : pendingOrder
            ? "Plasează comanda"
            : "Plasează comanda";

    syncProductCardStates();

    if (cart.length === 0) {
        const emptyMessage = document.createElement("p");
        emptyMessage.className = "cart-empty";
        emptyMessage.textContent = "Coșul este gol. Alege ceva bun din meniu.";
        cartContainer.append(emptyMessage);
        if (focusedProductId && cartDialog.open) {
            closeCartButton.focus();
        }
        return;
    }

    for (const product of cart) {
        const item = document.createElement("div");
        item.className = "cart-item";
        item.classList.toggle("cart-item-conflict", Boolean(product.conflict));

        const details = document.createElement("div");
        const name = document.createElement("strong");
        name.textContent = product.name;
        const linePrice = document.createElement("p");
        linePrice.textContent = product.quantity + " × " + priceFormatter.format(product.price);
        details.append(name, linePrice);

        if (product.conflict) {
            const changeNote = document.createElement("p");
            changeNote.className = "cart-item-change";
            changeNote.textContent = product.conflict.summary;
            details.append(changeNote);
        }

        const controls = document.createElement("div");
        controls.className = "cart-item-controls";
        const unitPrice = effectiveItemUnitPrice(product);
        const subtotal = document.createElement("strong");
        subtotal.textContent = unitPrice === null
            ? "Indisponibil"
            : priceFormatter.format(unitPrice * product.quantity);

        const stepper = document.createElement("div");
        stepper.className = "quantity-stepper";

        if (product.conflict && !product.conflict.current) {
            const removeButton = document.createElement("button");
            removeButton.type = "button";
            removeButton.className = "secondary-action cart-remove-button";
            removeButton.textContent = "Elimină";
            removeButton.disabled = isSubmitting || Boolean(pendingOrder);
            removeButton.dataset.productId = String(product.id);
            removeButton.dataset.qtyAction = "remove";
            removeButton.setAttribute("aria-label", "Elimină " + product.name + " din coș");
            removeButton.addEventListener("click", function () {
                removeFromCart(product.id);
            });
            stepper.append(removeButton);
        } else {
            const decreaseButton = document.createElement("button");
            decreaseButton.type = "button";
            decreaseButton.className = "quantity-button";
            decreaseButton.textContent = "−";
            decreaseButton.disabled = isSubmitting || Boolean(pendingOrder);
            decreaseButton.dataset.productId = String(product.id);
            decreaseButton.dataset.qtyAction = "decrease";
            decreaseButton.setAttribute("aria-label", "Scade cantitatea pentru " + product.name);
            decreaseButton.addEventListener("click", function () {
                decreaseQuantity(product.id);
            });

            const qtyValue = document.createElement("span");
            qtyValue.className = "quantity-value";
            qtyValue.textContent = String(product.quantity);
            qtyValue.setAttribute("aria-hidden", "true");

            const increaseButton = document.createElement("button");
            increaseButton.type = "button";
            increaseButton.className = "quantity-button";
            increaseButton.textContent = "+";
            increaseButton.disabled = isSubmitting || Boolean(pendingOrder) || Boolean(product.conflict) || product.quantity >= 99;
            increaseButton.dataset.productId = String(product.id);
            increaseButton.dataset.qtyAction = "increase";
            increaseButton.setAttribute("aria-label", "Crește cantitatea pentru " + product.name);
            increaseButton.addEventListener("click", function () {
                increaseQuantity(product.id);
            });

            stepper.append(decreaseButton, qtyValue, increaseButton);
        }

        controls.append(subtotal, stepper);
        item.append(details, controls);
        cartContainer.append(item);
    }

    if (focusedProductId) {
        const candidates = Array.from(cartContainer.querySelectorAll("button[data-product-id]"));
        const exactMatch = candidates.find(
            button => button.dataset.productId === focusedProductId && button.dataset.qtyAction === focusedQtyAction && !button.disabled
        );
        const sameProductFallback = candidates.find(
            button => button.dataset.productId === focusedProductId && !button.disabled
        );
        const anyFallback = candidates.find(button => !button.disabled);
        const nextFocus = exactMatch || sameProductFallback || anyFallback;
        if (nextFocus) {
            nextFocus.focus({ preventScroll: true });
        } else if (cartDialog.open) {
            closeCartButton.focus();
        }
    }
}

function addToCart(product) {
    if (isSubmitting || pendingOrder || !tableIsValid || product.available !== 1) {
        return;
    }
    const existingItem = cart.find(item => item.id === product.id);
    if (existingItem) {
        if (existingItem.conflict) {
            setOrderFeedback("Produsul „" + existingItem.name + "” are modificări neconfirmate în coș. Confirmă actualizarea coșului.", true);
            if (mobileView.matches && !cartDialog.open) {
                openMobileCart();
            }
            return;
        }
        if (existingItem.quantity >= 99) return;
        existingItem.quantity += 1;
    } else {
        cart.push({
            id: product.id,
            name: product.name,
            price: product.price,
            version: product.version,
            quantity: 1,
            conflict: null
        });
    }
    saveCart();
    if (!cartHasConflicts()) {
        setCartMessage("", false);
    }
    renderCart();
}

function increaseQuantity(productId) {
    if (isSubmitting || pendingOrder || !tableIsValid) {
        return;
    }
    const item = cart.find(entry => entry.id === productId);
    if (!item || item.conflict || item.quantity >= 99) {
        return;
    }
    item.quantity += 1;
    saveCart();
    renderCart();
}

function refreshConflictNoticeAfterRemoval() {
    if (cartHasConflicts()) {
        setOrderFeedback(buildConflictSummary(), true);
    } else {
        setCartMessage("", false);
        if (orderMessage.classList.contains("message-error")) {
            setOrderMessage("", false);
        }
    }
}

function removeFromCart(productId) {
    if (isSubmitting || pendingOrder) {
        return;
    }
    const index = cart.findIndex(item => item.id === productId);
    if (index === -1) return;
    cart.splice(index, 1);
    saveCart();
    refreshConflictNoticeAfterRemoval();
    renderCart();
}

function decreaseQuantity(productId) {
    if (isSubmitting || pendingOrder) {
        return;
    }
    const index = cart.findIndex(item => item.id === productId);
    if (index === -1) {
        return;
    }
    if (cart[index].quantity > 1) {
        cart[index].quantity -= 1;
    } else {
        cart.splice(index, 1);
    }
    saveCart();
    refreshConflictNoticeAfterRemoval();
    renderCart();
}

async function loadTable() {
    const tableInfo = document.getElementById("table-info");

    if (!qrToken) {
        tableInfo.textContent = "Scanează codul QR pentru a comanda!";
        tableIsValid = false;
        tableCheckFailed = false;
        return false;
    }
    try {
        const response = await fetch("/tables/by-token/" + encodeURIComponent(qrToken));
        if (response.status === 404) {
            tableInfo.textContent = "Masa nu a fost găsită. Scanează din nou QR-ul.";
            tableIsValid = false;
            tableCheckFailed = false;
            return false;
        }
        if (!response.ok) {
            if (!tableIsValid) {
                tableInfo.textContent = "Nu am putut verifica masa. Reîncarcă pagina.";
                tableCheckFailed = true;
            }
            return tableIsValid;
        }
        const table = await response.json();
        tableInfo.textContent = "Masa " + table.number;
        tableIsValid = true;
        tableCheckFailed = false;
        return true;
    } catch (error) {
        console.error(error);
        if (!tableIsValid) {
            tableInfo.textContent = "Nu am putut verifica masa. Reîncarcă pagina.";
            tableCheckFailed = true;
            renderCart();
        }
        return tableIsValid;
    }
}

async function placeOrder() {
    if (isSubmitting || (!pendingOrder && (cart.length === 0 || cartHasConflicts())) || !tableIsValid) {
        return;
    }
    isSubmitting = true;
    renderCart();
    try {
        const orderData = pendingOrder?.data || {
            qr_token: qrToken,
            items: cart.map(function (product) {
                const entry = {
                    product_id: product.id,
                    quantity: product.quantity
                };
                if (typeof product.version === "string" && product.version) {
                    entry.version = product.version;
                }
                return entry;
            })
        };

        if (!pendingOrder) {
            pendingOrder = {
                key: Array.from(crypto.getRandomValues(new Uint8Array(24)), b => b.toString(16).padStart(2, "0")).join(""),
                data: orderData
            };
            saveCart();
        }
        const response = await fetch("/orders", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Idempotency-Key": pendingOrder.key
            },
            body: JSON.stringify(orderData)
        });

        const result = await response.json();
        if (response.ok && (!Number.isInteger(result?.order_id) || !Number.isFinite(result.total))) {
            throw new Error("Confirmare incompletă");
        }
        if (!response.ok) {
            if (response.status >= 500) {
                setOrderFeedback("Nu am putut confirma comanda. Încearcă din nou; aceeași comandă nu va fi dublată.", true);
                return;
            }
            pendingOrder = null;
            saveCart();

            if (response.status === 409 || response.status === 404) {
                const refreshed = await loadProducts({ skipReconcile: true });
                if (refreshed && reconcileCartWithProducts()) {
                    setOrderFeedback(buildConflictSummary(), true);
                    return;
                }
                if (response.status === 404) {
                    await loadTable();
                }
            }
            setOrderFeedback(
                typeof result.detail === "string"
                    ? result.detail
                    : "Comanda nu a fost trimisă. Verifică meniul și încearcă din nou.",
                true
            );
            return;
        }

        // A retry can recover a receipt after staff have already closed the order.
        const statusText = {
            NEW: "a fost plasată! Personalul o va prelua în curând.",
            PREPARING: "este în preparare.",
            DELIVERED: "a fost livrată.",
            CANCELED: "a fost anulată de personal."
        };
        const confirmation = "Comanda #" + result.order_id + " " +
            (statusText[result.status] || "a fost înregistrată.") +
            (result.status === "CANCELED" ? "" : " Total: " + priceFormatter.format(result.total) + ".");
        pendingOrder = null;
        cart.length = 0;
        saveCart();
        setCartMessage("", false);
        setOrderMessage(confirmation, false);
        if (cartDialog.open) {
            cartDialog.close();
        }
        renderCart();
        orderMessage.scrollIntoView({ block: "nearest" });
    } catch (error) {
        console.error(error);
        setOrderFeedback("Nu am putut confirma comanda. Încearcă din nou; aceeași comandă nu va fi dublată.", true);
    } finally {
        isSubmitting = false;
        renderCart();
    }
}

placeOrderButton.addEventListener("click", placeOrder);

async function retryInitialLoad() {
    if (qrToken && !tableIsValid) {
        await loadTable();
    }
    if (!productsLoaded) {
        await loadProducts();
    }
    if (tableIsValid && productsLoaded && !cartHydrated) {
        restoreCart();
    } else {
        renderCart();
    }
}

async function init() {
    await Promise.all([loadTable(), loadProducts()]);
    if (tableIsValid && productsLoaded) {
        restoreCart();
    } else if (tableCheckFailed && productsLoaded) {
        setOrderMessage("Nu am putut verifica masa din cauza conexiunii. Reîncarcă pagina; coșul salvat a fost păstrat.", true);
    }
}

init().then(updateCartLayout);
