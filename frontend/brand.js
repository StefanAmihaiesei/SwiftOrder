fetch("/settings").then(response => response.ok ? response.json() : Promise.reject())
    .then(settings => {
        const name = typeof settings.restaurant_name === "string" ? settings.restaurant_name.trim() : "";
        if (!name) return;
        document.querySelectorAll(".restaurant-brand h1").forEach(el => { el.textContent = name; });
        document.querySelectorAll(".restaurant-logo").forEach(el => { el.textContent = name.charAt(0).toUpperCase(); });
        if (document.title.startsWith("Restaurant Demo — ")) {
            document.title = name + document.title.slice("Restaurant Demo".length);
        }
    }).catch(() => {});
