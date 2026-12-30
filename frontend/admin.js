const ordersContainer = document.getElementById("orders");
const ordersMessage = document.getElementById("orders-message");
const historyCount = document.getElementById("history-count");
const newerHistoryButton = document.getElementById("newer-history");
const loadMoreHistoryButton = document.getElementById("load-more-history");
const refreshStatus = document.getElementById("refresh-status");
const activeCount = document.getElementById("active-count");
const newCount = document.getElementById("new-count");
const preparingCount = document.getElementById("preparing-count");
const pendingStatusOrders = new Set();
const logoutButton = document.getElementById("logout-button");
const statusLabels = {
    NEW: "Nouă",
    PREPARING: "În preparare",
    DELIVERED: "Livrată",
    CANCELED: "Anulată"
};
const priceFormatter = new Intl.NumberFormat("ro-RO", { style: "currency", currency: "RON" });
const historyPageSize = 20;
let historyOffset = 0;
let showHistory = false;
let renderedOrdersView = null;
const staffInfo = document.getElementById("staff-info");
let currentStaff = null;
let latestRequestId = 0;
let leavingAdmin = false;
let isLoggingOut = false;
let refreshTimer;

const staffNavigation = document.getElementById("staff-navigation");
const ordersSection = document.getElementById("orders-section");
const menuManagementSection = document.getElementById("menu-management-section");
const showOrdersButton = document.getElementById("show-orders");
const showMenuButton = document.getElementById("show-menu-management");
const showActiveButton = document.getElementById("show-active");
const showHistoryButton = document.getElementById("show-history");

const managedProducts = document.getElementById("managed-products");
const addProductButton = document.getElementById("add-product");
const menuMessage = document.getElementById("menu-message");
const productEditor = document.getElementById("product-editor");
const productForm = document.getElementById("product-form");
const productFields = document.getElementById("product-fields");
const productName = document.getElementById("product-name");
const productCategory = document.getElementById("product-category");
const productPrice = document.getElementById("product-price");
const productAvailable = document.getElementById("product-available");
const productEditorTitle = document.getElementById("product-editor-title");
const productDeleteWarning = document.getElementById("product-delete-warning");
const productFormMessage = document.getElementById("product-form-message");
const cancelProductButton = document.getElementById("cancel-product");
const saveProductButton = document.getElementById("save-product");

const cancelOrderDialog = document.getElementById("cancel-order-dialog");
const cancelOrderForm = document.getElementById("cancel-order-form");
const cancelOrderDescription = document.getElementById("cancel-order-description");
const cancelOrderMessage = document.getElementById("cancel-order-message");
const dismissCancelOrderButton = document.getElementById("dismiss-cancel-order");
const confirmCancelOrderButton = document.getElementById("confirm-cancel-order");

const suggestedCategories = [
    "Pizza", "Burgeri", "Paste", "Salate", "Garnituri",
    "Patiserie", "Deserturi", "Băuturi calde", "Băuturi reci",
    "Băuturi alcoolice", "Altele"
];

let productRequestId = 0;
let editedProductId = null;
let editedProductVersion = null;
let productEditorMode = "add";
let savingProduct = false;
let cancelingOrder = null;
let isCancelingOrder = false;

function setStatusMessage(element, message, isError = false) {
    if (!element) return;
    element.textContent = message;
    element.hidden = !message;
    element.classList.toggle("message-error", Boolean(message) && isError);
}

function setCurrentNavButton(button, isCurrent) {
    button.classList.toggle("selected", isCurrent);
    if (isCurrent) {
        button.setAttribute("aria-current", "true");
    } else {
        button.removeAttribute("aria-current");
    }
}

function syncModalBodyClass() {
    document.body.classList.toggle(
        "product-editor-open",
        Boolean(productEditor.open || cancelOrderDialog.open)
    );
}

function populateCategoryOptions(extraCategories = []) {
    const datalist = document.getElementById("product-categories");
    const unique = [...new Set([...suggestedCategories, ...extraCategories.filter(Boolean)])]
        .sort((a, b) => a.localeCompare(b, "ro"));
    const fragment = document.createDocumentFragment();
    for (const categoryName of unique) {
        const option = document.createElement("option");
        option.value = categoryName;
        option.textContent = categoryName;
        fragment.append(option);
    }
    datalist.replaceChildren(fragment);
}

populateCategoryOptions();

function openProductEditor(product = null, mode = "edit") {
    if (currentStaff?.role !== "MANAGER" || leavingAdmin || isLoggingOut || savingProduct) {
        return;
    }
    productForm.reset();
    editedProductId = product?.id ?? null;
    editedProductVersion = product?.version ?? null;
    productEditorMode = product ? mode : "add";
    const deleting = productEditorMode === "delete";
    productEditorTitle.textContent = deleting ? "Șterge produs" : product ? "Editează produs" : "Adaugă produs";
    productName.value = product?.name ?? "";
    if (product?.category && ![...document.getElementById("product-categories").options].some(option => option.value === product.category)) {
        const option = document.createElement("option");
        option.value = product.category;
        option.textContent = product.category;
        document.getElementById("product-categories").append(option);
    }
    // Keep empty on "add" so <datalist> does not filter out all other categories.
    productCategory.value = product ? (product.category ?? "Altele") : "";
    productPrice.value = product?.price ?? "";
    productAvailable.checked = product ? product.available === 1 : true;
    productFields.hidden = deleting;
    productFields.disabled = deleting;
    productDeleteWarning.hidden = !deleting;
    productDeleteWarning.textContent = deleting
        ? "Ștergi „" + product.name + "”? Acțiunea este permanentă. Produsele folosite în comenzi trebuie marcate indisponibile."
        : "";
    saveProductButton.textContent = deleting ? "Șterge produs" : "Salvează";
    saveProductButton.classList.toggle("danger-action", deleting);
    saveProductButton.disabled = false;
    cancelProductButton.disabled = false;
    setStatusMessage(productFormMessage, "");
    productEditor.showModal();
    syncModalBodyClass();
    (deleting ? cancelProductButton : productName).focus();
}

addProductButton.addEventListener("click", () => openProductEditor());
cancelProductButton.addEventListener("click", () => {
    if (!savingProduct) productEditor.close();
});
productEditor.addEventListener("cancel", event => {
    if (savingProduct) event.preventDefault();
});
productEditor.addEventListener("close", syncModalBodyClass);

productForm.addEventListener("submit", async function (event) {
    event.preventDefault();
    if (savingProduct || leavingAdmin || isLoggingOut || currentStaff?.role !== "MANAGER") return;
    const deleting = productEditorMode === "delete";
    let data;
    if (!deleting) {
        if (!productForm.reportValidity()) return;
        const name = productName.value.trim();
        const category = productCategory.value.trim() || "Altele";
        const price = Number(productPrice.value);
        if (!name || !Number.isFinite(price) || price < 0) {
            setStatusMessage(productFormMessage, "Completează numele și un preț valid.", true);
            return;
        }
        data = { name, category, price, available: productAvailable.checked ? 1 : 0 };
    }
    savingProduct = true;
    productFields.disabled = true;
    saveProductButton.disabled = true;
    cancelProductButton.disabled = true;
    setStatusMessage(productFormMessage, deleting ? "Se șterge..." : "Se salvează...");
    try {
        const method = deleting ? "DELETE" : editedProductId === null ? "POST" : "PATCH";
        let url = editedProductId === null ? "/products" : "/products/" + editedProductId;
        if (editedProductVersion) {
            if (deleting) url += "?version=" + encodeURIComponent(editedProductVersion);
            else data.version = editedProductVersion;
        }
        const options = { method };
        if (data) {
            options.headers = { "Content-Type": "application/json" };
            options.body = JSON.stringify(data);
        }
        const response = await fetch(url, options);
        if (response.status === 401) {
            redirectToLogin();
            return;
        }
        if (!response.ok) {
            const result = await response.json().catch(() => ({}));
            const message = response.status === 403 ? "Acces permis doar managerului."
                : response.status === 404 ? "Produsul nu mai există. Închide formularul și redeschide lista."
                : typeof result.detail === "string" ? result.detail
                : "Datele nu au putut fi salvate. Verifică formularul și încearcă din nou.";
            setStatusMessage(productFormMessage, message, true);
            if (response.status === 409 || response.status === 404) await loadManagedProducts();
            return;
        }
        if (leavingAdmin) return;
        productEditor.close();
        setStatusMessage(menuMessage, deleting ? "Produsul a fost șters." : "Produsul a fost salvat.");
        await loadManagedProducts();
    } catch (error) {
        if (!leavingAdmin) setStatusMessage(productFormMessage, "Nu putem contacta serverul. Încearcă din nou.", true);
    } finally {
        savingProduct = false;
        productFields.disabled = deleting;
        saveProductButton.disabled = false;
        cancelProductButton.disabled = false;
    }
});

async function loadManagedProducts() {
    if (currentStaff?.role !== "MANAGER" || leavingAdmin || isLoggingOut) {
        return;
    }
    const requestId = ++productRequestId;
    if (!managedProducts.children.length) {
        managedProducts.textContent = "Se încarcă produsele...";
    }
    try {
        const response = await fetch("/products");
        if (requestId !== productRequestId || leavingAdmin || isLoggingOut) return;
        if (!response.ok) {
            if (!managedProducts.querySelector(".product-card")) {
                managedProducts.textContent = "Nu putem încărca produsele.";
            } else {
                setStatusMessage(menuMessage, "Lista de produse nu a putut fi actualizată.", true);
            }
            return;
        }
        const products = await response.json();
        if (requestId !== productRequestId || leavingAdmin || isLoggingOut) {
            return;
        }
        const typedCategory = productCategory.value;
        populateCategoryOptions(products.map(product => product.category));
        if (productEditor.open) {
            productCategory.value = typedCategory;
        }
        if (products.length === 0) {
            managedProducts.textContent = "Nu există produse.";
            return;
        }
        const fragment = document.createDocumentFragment();
        for (const product of products) {
            const card = document.createElement("div");
            card.className = "product-card";
            const name = document.createElement("h3");
            name.textContent = product.name;
            const category = document.createElement("p");
            category.textContent = product.category;
            const price = document.createElement("p");
            price.textContent = priceFormatter.format(product.price);
            const availability = document.createElement("p");
            availability.textContent = product.available === 1
                ? "Disponibil"
                : "Indisponibil";
            availability.className = product.available === 1 ? "product-stock" : "product-stock unavailable";
            price.className = "managed-product-price";
            const actions = document.createElement("div");
            actions.className = "managed-product-actions";
            const editButton = document.createElement("button");
            editButton.type = "button";
            editButton.textContent = "Editează";
            editButton.setAttribute("aria-label", "Editează " + product.name);
            editButton.addEventListener("click", () => openProductEditor(product));
            const deleteButton = document.createElement("button");
            deleteButton.type = "button";
            deleteButton.className = "danger-action";
            deleteButton.textContent = "Șterge";
            deleteButton.setAttribute("aria-label", "Șterge " + product.name);
            deleteButton.addEventListener("click", () => openProductEditor(product, "delete"));
            actions.append(editButton, deleteButton);
            card.append(name, category, price, availability, actions);
            fragment.append(card);
        }
        managedProducts.replaceChildren(fragment);
    } catch (error) {
        if (requestId === productRequestId && !leavingAdmin && !isLoggingOut) {
            if (!managedProducts.querySelector(".product-card")) {
                managedProducts.textContent = "Verifică conexiunea la server.";
            } else {
                setStatusMessage(menuMessage, "Nu putem contacta serverul pentru actualizarea produselor.", true);
            }
        }
    }
}

function selectAdminSection(showMenu) {
    if (showMenu && currentStaff?.role !== "MANAGER") {
        return;
    }

    ordersSection.hidden = showMenu;
    menuManagementSection.hidden = !showMenu;

    setCurrentNavButton(showOrdersButton, !showMenu);
    setCurrentNavButton(showMenuButton, showMenu);

    if (showMenu) {
        loadManagedProducts();
    } else {
        triggerOrdersRefresh();
    }
}

showOrdersButton.addEventListener("click", function () {
    selectAdminSection(false);
});

showMenuButton.addEventListener("click", function () {
    selectAdminSection(true);
});

function redirectToLogin() {
    if (leavingAdmin) {
        return;
    }
    leavingAdmin = true;
    latestRequestId++;
    productRequestId++;
    if (productEditor.open) productEditor.close();
    if (cancelOrderDialog.open) cancelOrderDialog.close();
    managedProducts.replaceChildren();
    clearTimeout(refreshTimer);
    ordersContainer.replaceChildren();
    window.location.replace("/login");
}

logoutButton.addEventListener("click", async function () {
    if (isLoggingOut || leavingAdmin) {
        return;
    }
    isLoggingOut = true;
    latestRequestId++;
    clearTimeout(refreshTimer);
    logoutButton.disabled = true;
    try {
        const response = await fetch("/auth/logout", { method: "POST" });
        if (!response.ok && response.status !== 401) {
            setStatusMessage(ordersMessage, "Deconectarea nu a reușit. Încearcă din nou.", true);
            return;
        }
        redirectToLogin();
    } catch (error) {
        setStatusMessage(ordersMessage, "Nu putem contacta serverul pentru deconectare. Încearcă din nou.", true);
    } finally {
        isLoggingOut = false;
        logoutButton.disabled = leavingAdmin;
        if (!leavingAdmin) {
            scheduleOrdersRefresh();
        }
    }
});

function openCancelOrderDialog(order) {
    if (leavingAdmin || isLoggingOut || isCancelingOrder || pendingStatusOrders.has(order.order_id)) {
        return;
    }
    cancelingOrder = order;
    cancelOrderDescription.textContent =
        "Anulezi comanda #" + order.order_id + " de la Masa " + order.table_number +
        " (" + priceFormatter.format(order.total) + ")? Comanda va fi mutată în istoric cu statusul Anulată.";
    setStatusMessage(cancelOrderMessage, "");
    dismissCancelOrderButton.disabled = false;
    confirmCancelOrderButton.disabled = false;
    cancelOrderDialog.showModal();
    syncModalBodyClass();
    dismissCancelOrderButton.focus();
}

dismissCancelOrderButton.addEventListener("click", function () {
    if (!isCancelingOrder) {
        cancelOrderDialog.close();
    }
});

cancelOrderDialog.addEventListener("cancel", function (event) {
    if (isCancelingOrder) {
        event.preventDefault();
    }
});

cancelOrderDialog.addEventListener("close", function () {
    if (!isCancelingOrder) {
        cancelingOrder = null;
    }
    syncModalBodyClass();
});

cancelOrderForm.addEventListener("submit", async function (event) {
    event.preventDefault();
    if (!cancelingOrder || isCancelingOrder || leavingAdmin || isLoggingOut) {
        return;
    }
    isCancelingOrder = true;
    dismissCancelOrderButton.disabled = true;
    confirmCancelOrderButton.disabled = true;
    setStatusMessage(cancelOrderMessage, "Se anulează comanda...");
    const targetOrderId = cancelingOrder.order_id;
    try {
        const outcome = await changeOrderStatus(targetOrderId, "CANCELED", { fromCancelDialog: true });
        if (leavingAdmin) return;
        if (outcome.ok) {
            cancelOrderDialog.close();
            setStatusMessage(ordersMessage, "Comanda #" + targetOrderId + " a fost anulată.");
        } else if (outcome.conflict) {
            cancelOrderDialog.close();
            setStatusMessage(ordersMessage, outcome.message, true);
        } else {
            setStatusMessage(cancelOrderMessage, outcome.message, true);
        }
    } finally {
        isCancelingOrder = false;
        dismissCancelOrderButton.disabled = false;
        confirmCancelOrderButton.disabled = false;
    }
});

showActiveButton.addEventListener("click", function () {
    showHistory = false;
    setStatusMessage(ordersMessage, "");
    triggerOrdersRefresh();
});

showHistoryButton.addEventListener("click", function () {
    if (!showHistory) {
        historyOffset = 0;
    }
    showHistory = true;
    setStatusMessage(ordersMessage, "");
    triggerOrdersRefresh();
});

async function changeHistoryPage(delta) {
    newerHistoryButton.disabled = loadMoreHistoryButton.disabled = true;
    clearTimeout(refreshTimer);
    try {
        await loadOrders(Math.max(0, historyOffset + delta));
    } finally {
        newerHistoryButton.disabled = loadMoreHistoryButton.disabled = false;
        scheduleOrdersRefresh();
    }
}

newerHistoryButton.addEventListener("click", () => changeHistoryPage(-historyPageSize));
loadMoreHistoryButton.addEventListener("click", () => changeHistoryPage(historyPageSize));

function formatOrderTimestamp(createdAt, isActive) {
    const timestamp = /Z$|[+-]\d{2}:\d{2}$/i.test(createdAt)
        ? createdAt : createdAt + "Z";
    const orderDate = new Date(timestamp);
    const formatted = orderDate.toLocaleString("ro-RO", {
        day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit"
    });
    if (!isActive || Number.isNaN(orderDate.getTime())) {
        return "Plasată: " + formatted;
    }
    const elapsedMinutes = Math.max(0, Math.floor((Date.now() - orderDate.getTime()) / 60000));
    const elapsedText = elapsedMinutes < 1 ? "acum <1 min" : "acum " + elapsedMinutes + " min";
    return "Plasată: " + formatted + " · " + elapsedText;
}

function handleOrdersLoadFailure(historyView, statusText, emptyErrorText) {
    refreshStatus.textContent = statusText;
    refreshStatus.classList.add("refresh-error");
    const targetView = historyView ? "history" : "active";
    const hasCurrentViewCards = renderedOrdersView === targetView && Boolean(ordersContainer.querySelector(".order-card"));
    if (!hasCurrentViewCards) {
        renderedOrdersView = null;
        historyCount.hidden = true;
        newerHistoryButton.hidden = loadMoreHistoryButton.hidden = true;
        ordersContainer.textContent = emptyErrorText;
    }
}

async function loadOrders(offset = historyOffset) {
    if (leavingAdmin || isLoggingOut) {
        return;
    }
    const requestId = ++latestRequestId;
    const historyView = showHistory;

    setCurrentNavButton(showActiveButton, !historyView);
    setCurrentNavButton(showHistoryButton, historyView);
    if (!historyView) {
        historyCount.hidden = true;
        newerHistoryButton.hidden = loadMoreHistoryButton.hidden = true;
    }

    let activeOrders = [];
    let historyOrders = [];
    try {
        const requests = [fetch("/orders?view=active")];
        if (historyView) {
            // One extra row tells us whether an older page exists.
            requests.push(fetch(`/orders?view=history&limit=${historyPageSize + 1}&offset=${offset}`));
        }
        const responses = await Promise.all(requests);
        if (requestId !== latestRequestId) return;
        if (responses.some(response => response.status === 401)) {
            redirectToLogin();
            return;
        }
        if (responses.some(response => !response.ok)) {
            handleOrdersLoadFailure(historyView, "Actualizarea a eșuat", "Nu am putut încărca comenzile.");
            return;
        }
        [activeOrders, historyOrders = []] = await Promise.all(responses.map(response => response.json()));
    } catch (error) {
        if (requestId === latestRequestId) {
            console.error(error);
            handleOrdersLoadFailure(
                historyView,
                "Conexiune întreruptă · se reîncearcă",
                "Nu am putut încărca comenzile. Verifică conexiunea."
            );
        }
        return;
    }

    if (requestId !== latestRequestId) {
        return;
    }

    newCount.textContent = activeOrders.filter(order => order.status === "NEW").length;
    preparingCount.textContent = activeOrders.filter(order => order.status === "PREPARING").length;
    activeCount.textContent = activeOrders.length;
    refreshStatus.textContent = "Actualizat la " + new Date().toLocaleTimeString("ro-RO", { hour: "2-digit", minute: "2-digit" });
    refreshStatus.classList.remove("refresh-error");

    const visibleOrders = historyView ? historyOrders.slice(0, historyPageSize) : activeOrders;
    const targetView = historyView ? "history" : "active";

    const activeEl = document.activeElement;
    const hadOrderFocus = Boolean(activeEl && ordersContainer.contains(activeEl));
    const focusedOrderId = hadOrderFocus ? activeEl.dataset?.orderId : null;
    const focusedOrderAction = hadOrderFocus ? activeEl.dataset?.orderAction : null;

    if (visibleOrders.length === 0) {
        renderedOrdersView = targetView;
        historyCount.hidden = true;
        newerHistoryButton.hidden = loadMoreHistoryButton.hidden = true;
        const emptyMessage = document.createElement("p");
        emptyMessage.className = "orders-empty";
        emptyMessage.textContent = historyView
            ? "Nu există comenzi în istoric."
            : "Toate mesele sunt la zi. Comenzile noi vor apărea aici.";
        ordersContainer.replaceChildren(emptyMessage);
        return;
    }

    const fragment = document.createDocumentFragment();
    for (const order of visibleOrders) {
        const isActiveOrder = order.status === "NEW" || order.status === "PREPARING";
        const card = document.createElement("div");
        card.className = "order-card";
        card.classList.toggle("order-is-new", order.status === "NEW");
        card.classList.toggle("order-is-canceled", order.status === "CANCELED");

        const heading = document.createElement("div");
        heading.className = "order-card-heading";
        const title = document.createElement("div");
        const table = document.createElement("h3");
        table.textContent = "Masa " + order.table_number;
        const orderNumber = document.createElement("span");
        orderNumber.className = "order-number";
        orderNumber.textContent = "Comanda #" + order.order_id;
        title.append(table, orderNumber);
        const status = document.createElement("span");
        status.className = "order-status status-" + order.status.toLowerCase();
        status.textContent = statusLabels[order.status] || order.status;
        heading.append(title, status);
        card.append(heading);

        const dateLine = document.createElement("p");
        dateLine.className = "order-date";
        dateLine.textContent = formatOrderTimestamp(order.created_at, isActiveOrder);
        card.append(dateLine);

        const productsList = document.createElement("ul");
        productsList.className = "order-products";
        for (const product of order.items) {
            const productLine = document.createElement("li");
            const quantity = document.createElement("span");
            quantity.className = "order-quantity";
            quantity.textContent = product.quantity + "×";
            const name = document.createElement("span");
            name.textContent = product.name;
            productLine.append(quantity, name);
            productsList.append(productLine);
        }
        card.append(productsList);

        const footer = document.createElement("div");
        footer.className = "order-footer";
        const totalLine = document.createElement("p");
        totalLine.className = "order-total";
        const totalLabel = document.createElement("span");
        totalLabel.textContent = "Total";
        const totalValue = document.createElement("strong");
        totalValue.textContent = priceFormatter.format(order.total);
        totalLine.append(totalLabel, totalValue);
        footer.append(totalLine);

        if (isActiveOrder) {
            const isBusy = pendingStatusOrders.has(order.order_id);
            const actionsRow = document.createElement("div");
            actionsRow.className = "order-actions";

            const statusButton = document.createElement("button");
            statusButton.type = "button";
            statusButton.className = "order-action";
            statusButton.disabled = isBusy;
            statusButton.dataset.orderId = String(order.order_id);
            statusButton.dataset.orderAction = "advance";
            const nextStatus = order.status === "NEW" ? "PREPARING" : "DELIVERED";
            statusButton.textContent = order.status === "NEW"
                ? "Începe prepararea"
                : "Marchează livrată";

            const cancelButton = document.createElement("button");
            cancelButton.type = "button";
            cancelButton.className = "order-cancel-action danger-action";
            cancelButton.disabled = isBusy;
            cancelButton.dataset.orderId = String(order.order_id);
            cancelButton.dataset.orderAction = "cancel";
            cancelButton.textContent = "Anulează comanda";

            statusButton.addEventListener("click", async function () {
                statusButton.disabled = true;
                cancelButton.disabled = true;
                try {
                    const outcome = await changeOrderStatus(order.order_id, nextStatus);
                    if (!outcome.ok && !leavingAdmin) {
                        setStatusMessage(ordersMessage, outcome.message, true);
                    } else if (outcome.ok) {
                        setStatusMessage(ordersMessage, "");
                    }
                } finally {
                    statusButton.disabled = false;
                    cancelButton.disabled = false;
                }
            });

            cancelButton.addEventListener("click", function () {
                openCancelOrderDialog(order);
            });

            actionsRow.append(statusButton, cancelButton);
            footer.append(actionsRow);
        }

        card.append(footer);
        fragment.append(card);
    }

    if (requestId !== latestRequestId) {
        return;
    }

    const changedPage = historyView && offset !== historyOffset;
    const scrollPosition = window.scrollY;
    renderedOrdersView = targetView;
    ordersContainer.replaceChildren(fragment);

    if (historyView) {
        historyOffset = offset;
        historyCount.textContent = `Comenzile ${offset + 1}–${offset + visibleOrders.length} din istoric`;
        historyCount.hidden = false;
        newerHistoryButton.hidden = offset === 0;
        loadMoreHistoryButton.hidden = historyOrders.length <= historyPageSize;
    }

    if (focusedOrderId && !productEditor.open && !cancelOrderDialog.open) {
        const actionButtons = Array.from(ordersContainer.querySelectorAll("button[data-order-id]"));
        const exact = actionButtons.find(
            btn => btn.dataset.orderId === focusedOrderId && btn.dataset.orderAction === focusedOrderAction && !btn.disabled
        );
        const sameOrder = actionButtons.find(
            btn => btn.dataset.orderId === focusedOrderId && !btn.disabled
        );
        const target = exact || sameOrder;
        if (target) {
            target.focus({ preventScroll: true });
        }
    }

    if (changedPage) {
        showHistoryButton.focus({preventScroll: true});
        showHistoryButton.scrollIntoView({block: "start"});
    } else {
        window.scrollTo(0, scrollPosition);
    }
}

async function changeOrderStatus(orderId, newStatus, options = {}) {
    if (leavingAdmin || isLoggingOut || pendingStatusOrders.has(orderId)) {
        return { ok: false, conflict: false, message: "Operațiune deja în curs." };
    }
    pendingStatusOrders.add(orderId);
    clearTimeout(refreshTimer);
    let outcome = { ok: false, conflict: false, message: "Nu am putut schimba statusul comenzii." };
    try {
        const response = await fetch("/orders/" + orderId + "/status", {
            method: "PATCH",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ status: newStatus })
        });

        if (response.status === 401) {
            redirectToLogin();
            return { ok: false, conflict: false, message: "Sesiunea a expirat." };
        }
        if (!response.ok) {
            const result = await response.json().catch(() => ({}));
            const conflict = response.status === 409 || response.status === 404;
            const message = response.status === 409
                ? "Statusul comenzii #" + orderId + " s-a modificat deja. Lista a fost actualizată."
                : response.status === 404
                    ? "Comanda #" + orderId + " nu a fost găsită."
                    : typeof result.detail === "string"
                        ? result.detail
                        : "Nu am putut schimba statusul comenzii.";
            outcome = { ok: false, conflict, message };
            return outcome;
        }
        outcome = { ok: true, conflict: false, message: "" };
        return outcome;
    } catch (error) {
        console.error(error);
        outcome = { ok: false, conflict: false, message: "Nu putem contacta serverul. Verifică conexiunea." };
        return outcome;
    } finally {
        pendingStatusOrders.delete(orderId);
        if (!leavingAdmin) {
            if (!options.fromCancelDialog || outcome.ok || outcome.conflict) {
                await loadOrders();
            }
            scheduleOrdersRefresh();
        }
    }
}

function scheduleOrdersRefresh(delay = 5000) {
    clearTimeout(refreshTimer);
    if (!leavingAdmin && !isLoggingOut) {
        refreshTimer = setTimeout(refreshOrders, delay);
    }
}

async function triggerOrdersRefresh() {
    clearTimeout(refreshTimer);
    try {
        await loadOrders();
    } catch (error) {
        console.error(error);
    } finally {
        scheduleOrdersRefresh();
    }
}

async function refreshOrders() {
    try {
        if (!ordersSection.hidden) {
            await loadOrders();
        }
    } catch (error) {
        console.error(error);
    } finally {
        scheduleOrdersRefresh();
    }
}

async function loadStaff() {
    try {
        const response = await fetch("/auth/me");
        if (response.status === 401) {
            redirectToLogin();
            return false;
        }
        if (!response.ok) {
            staffInfo.textContent = "Nu putem verifica utilizatorul.";
            refreshStatus.textContent = "Actualizarea a eșuat";
            refreshStatus.classList.add("refresh-error");
            ordersContainer.textContent = "Nu am putut verifica sesiunea. Se reîncearcă automat...";
            return false;
        }
        const user = await response.json();
        if (leavingAdmin || isLoggingOut) {
            return false;
        }
        currentStaff = user;
        staffNavigation.hidden = user.role !== "MANAGER";
        const roleLabel = user.role === "MANAGER"
            ? "Manager"
            : "Ospătar";
        staffInfo.textContent = user.username + " · " + roleLabel;
        return true;
    } catch (error) {
        staffInfo.textContent = "Conexiune întreruptă.";
        refreshStatus.textContent = "Conexiune întreruptă · se reîncearcă";
        refreshStatus.classList.add("refresh-error");
        ordersContainer.textContent = "Nu putem contacta serverul. Se reîncearcă automat...";
        return false;
    }
}

async function initAdmin() {
    clearTimeout(refreshTimer);
    if (leavingAdmin) return;
    if (await loadStaff()) {
        await refreshOrders();
    } else if (!leavingAdmin) {
        refreshTimer = setTimeout(initAdmin, 5000);
    }
}

initAdmin();
