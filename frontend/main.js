// ==========================================
// SPA ROUTER LOGIC
// ==========================================

// Global Smart Cache for Fetch API
(function() {
    const originalFetch = window.fetch;
    const cache = new Map();
    const CACHE_TTL = 60000; // 60 seconds

    // Every call to our API carries the signed-in user's token; a rejected session signs out
    let signingOut = false;

    function withAuth(options) {
        let token = null;
        try { token = localStorage.getItem('token'); } catch (e) { /* storage blocked */ }
        if (!token) return options;
        const headers = new Headers(options.headers || {});
        if (!headers.has('Authorization')) headers.set('Authorization', 'Bearer ' + token);
        return Object.assign({}, options, { headers });
    }

    function watchSession(url, response) {
        if (signingOut || url.includes('/auth/login')) return response;
        if (response.status === 401) {
            signingOut = true;
            logoutUser();
        } else if (response.status === 403) {
            response.clone().json().then((data) => {
                if (data && data.code === 'ACCOUNT_BLOCKED' && !signingOut) {
                    signingOut = true;
                    logoutUser();
                }
            }).catch(() => { });
        }
        return response;
    }

    window.fetch = async function(url, options = {}) {
        if (typeof url === 'string' && url.includes('/api/')) {
            const authed = withAuth(options);
            return watchSession(url, await cachedFetch(url, authed));
        }
        return originalFetch(url, options);
    };

    async function cachedFetch(url, options) {
        const isGet = !options.method || options.method.toUpperCase() === 'GET';
        const noCache = options.cache === 'no-store' || (typeof url === 'string' && url.includes('_t='));
        
        // If it's a GET request to our API, use cache
        if (isGet && !noCache && typeof url === 'string' && url.includes('/api/')) {
            const cacheKey = url;
            const cached = cache.get(cacheKey);
            
            if (cached && (Date.now() - cached.timestamp < CACHE_TTL)) {
                return cached.response.clone(); // Return cached response
            }
            
            const response = await originalFetch(url, options);
            if (response.ok) {
                cache.set(cacheKey, {
                    response: response.clone(),
                    timestamp: Date.now()
                });
            }
            return response;
        }
        
        // If it's a mutation (POST, PUT, DELETE), clear the cache.
        // The once-a-minute presence check-in changes no data, so it keeps the cache.
        const presenceOnly = typeof url === 'string' && /\/auth\/(heartbeat|logout)$/.test(url);
        if (!presenceOnly && options.method && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(options.method.toUpperCase())) {
            cache.clear();
        }
        
        return originalFetch(url, options);
    }
})();

// Escape text before it goes into innerHTML (database values can contain markup)
function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

// Best message for a failed API call: the server's own explanation when it sent one
async function apiErrorMessage(response, fallback) {
    try {
        const data = await response.clone().json();
        if (data && data.message) return data.message;
    } catch (e) { /* not JSON */ }
    return fallback;
}

// ==========================================
// CLEAN ADDRESS BAR (security)
// The address bar only shows the site (localhost:5000 or the domain): never index.html,
// auth.html or #page. The open page is kept in sessionStorage so a refresh stays on it.
// The server's "/" sends this dashboard while the itasset_app cookie is set, else sign-in.
// ==========================================
const ROUTE_KEY = 'vpel.route';
const APP_ROUTES = ['#index', '#assets', '#warranty', '#reports', '#settings', '#notifications'];
let openRoute = '#index';

function currentRoute() {
    return openRoute;
}

function setAppCookie(on) {
    const secure = location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = on
        ? 'itasset_app=1; Path=/; Max-Age=86400; SameSite=Lax' + secure
        : 'itasset_app=; Path=/; Max-Age=0; SameSite=Lax' + secure;
}

// "/" on the real server (localhost:5000, Vercel, Ubuntu). Under VS Code Live Server the
// folder is kept ("/frontend/") because that server can't answer "/" - the page name still goes.
const APP_BASE = location.pathname.replace(/[^/]*$/, '') || '/';
function cleanAddressBar() {
    if (location.pathname !== APP_BASE || location.hash || location.search) {
        try { history.replaceState(null, '', APP_BASE); } catch (e) { /* very old browser */ }
    }
}

// The page to open: a #page just clicked, else the one open before a refresh, else Dashboard
function takeRoute() {
    let hash = location.hash;
    if (!APP_ROUTES.includes(hash)) {
        try { hash = sessionStorage.getItem(ROUTE_KEY) || ''; } catch (e) { hash = ''; }
    }
    if (!APP_ROUTES.includes(hash)) hash = '#index';
    openRoute = hash;
    try { sessionStorage.setItem(ROUTE_KEY, hash); } catch (e) { /* storage blocked */ }
    cleanAddressBar();
    return hash;
}

function goToRoute(hash) {
    window.location.hash = hash; // handleRouting picks it up and clears the address bar again
}

// Not signed in: back to "/" (the server shows the sign-in page once the cookie is gone).
// A plain static preview server ignores the cookie, so a second bounce opens auth.html instead.
function goToLogin() {
    setAppCookie(false);
    let bounced = false;
    try {
        bounced = Date.now() - Number(sessionStorage.getItem('vpel.bounce') || 0) < 4000;
        sessionStorage.setItem('vpel.bounce', String(Date.now()));
        sessionStorage.removeItem(ROUTE_KEY);
    } catch (e) { /* storage blocked */ }
    window.location.replace(bounced ? APP_BASE + 'auth.html' : APP_BASE);
}
takeRoute(); // address bar cleaned at once; Login History shows the right page from the start

function currentUserRole() {
    try {
        return (JSON.parse(localStorage.getItem('user')) || {}).role || '';
    } catch (e) {
        return '';
    }
}

function handleRouting() {
    let hash = takeRoute();
    const userStr = localStorage.getItem('user');

    if (!userStr) {
        goToLogin();
        return;
    }

    if (userStr) {
        const user = JSON.parse(userStr);

        // Pre-fill Assigned By name for new assets
        const assignedByInput = document.getElementById('assignedBy');
        if (assignedByInput) {
            assignedByInput.value = user.username;
        }

        fetch(API_URL + '/roles')
            .then(res => res.json())
            .then(roles => {
                const roleObj = roles.find(r => r.name === user.role) || (roles.length === 1 ? roles[0] : null);
                const allowedPages = roleObj ? roleObj.permissions : ['index.html'];

                // Map hash to html page name for permission checking
                let pageName = hash.substring(1) + '.html';
                if (hash === '#index') pageName = 'index.html';

                // Check if they are allowed to access this route
                if (!allowedPages.includes(pageName) && !allowedPages.includes('*')) {
                    showToast(`Access Denied! As a ${user.role}, you cannot view this.`, 'error');
                    goToRoute('#index');
                    return;
                }

                // Hide unauthorized sidebar links
                document.querySelectorAll('.nav-links li a').forEach(link => {
                    const href = link.getAttribute('href'); // e.g. "#assets"
                    if (href) {
                        let linkPage = href.substring(1) + '.html';
                        if (href === '#index') linkPage = 'index.html';
                        if (!allowedPages.includes(linkPage) && !allowedPages.includes('*')) {
                            link.parentElement.style.display = 'none';
                        } else {
                            link.parentElement.style.display = 'block';
                        }
                    }
                });

                executeRoute(hash);
            })
            .catch(err => {
                console.error('Failed to load RBAC roles:', err);
                executeRoute(hash); // Fallback allow
            });
    } else {
        executeRoute(hash);
    }
}

function executeRoute(hash) {
    // Hide all views
    document.querySelectorAll('.page-view').forEach(view => {
        view.style.display = 'none';
    });

    // Show active view
    const viewId = 'view-' + hash.substring(1);
    const activeView = document.getElementById(viewId);
    if (activeView) {
        activeView.style.display = 'block';
    } else {
        const indexView = document.getElementById('view-index');
        if (indexView) indexView.style.display = 'block';
    }

    // Update sidebar active class
    document.querySelectorAll('.nav-links li').forEach(li => li.classList.remove('active'));
    const activeLink = document.querySelector('.nav-links a[href="' + hash + '"]');
    if (activeLink) {
        activeLink.parentElement.classList.add('active');
    }

    // Call page-specific initialization
    if (hash === '#assets' && typeof fetchAssets === 'function') fetchAssets();
    // Add Asset opened from the Rental tab starts as a Rental asset (shows Rental Charges)
    if (hash === '#assets' && typeof presetAddAssetOwnership === 'function') presetAddAssetOwnership();
    if (hash === '#warranty' && typeof loadWarrantyData === 'function') loadWarrantyData();
    if (hash === '#reports' && typeof fetchReportsData === 'function') fetchReportsData();
    if (hash === '#settings' && typeof fetchSettingsData === 'function') fetchSettingsData();
    if (hash === '#notifications' && typeof loadNotifications === 'function') loadNotifications(true);
    if (hash === '#index' && typeof initDashboard === 'function') initDashboard();
}

window.addEventListener('hashchange', handleRouting);
document.addEventListener('DOMContentLoaded', () => {
    // --- Header Scroll Effect ---
    const mainContentArea = document.querySelector('.main-content');
    const topHeaderEl = document.querySelector('.top-header');
    if (mainContentArea && topHeaderEl) {
        mainContentArea.addEventListener('scroll', () => {
            if (mainContentArea.scrollTop > 10) {
                topHeaderEl.classList.add('scrolled');
            } else {
                topHeaderEl.classList.remove('scrolled');
            }
        });
    }

    // Small delay to ensure all DOM is loaded before routing
    setTimeout(handleRouting, 100);
});

// ==========================================
// COMBINED APP LOGIC
// ==========================================


/* --- toast.js --- */

function showToast(message, type = 'success') {
    if (type === 'error' || type === 'warning') {
        const audio = new Audio('freesound_community-beep-warning-6387.mp3');
        audio.play().catch(e => console.log('Audio play failed:', e));
    }

    // Check if toast container exists, if not create it
    let container = document.getElementById('toast-container');
    if (!container) {
        container = document.createElement('div');
        container.id = 'toast-container';
        container.style.position = 'fixed';
        container.style.top = '20px'; // Move to top for better visibility over modals
        container.style.right = '20px';
        container.style.zIndex = '9999999'; // Ensure it's higher than all modals (which are 99999)
        container.style.display = 'flex';
        container.style.flexDirection = 'column';
        container.style.gap = '10px';
        document.body.appendChild(container);
    }

    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    // Visual styling lives in components.css (.toast / .toast-{type})
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(20px)';
    toast.style.transition = 'all 0.3s ease';
    toast.innerText = message;

    // Add Speech Synthesis for Messages (Only for success/info, not for errors playing alarms)
    if ('speechSynthesis' in window && type !== 'error' && type !== 'warning') {
        window.speechSynthesis.cancel(); // Stop any currently playing audio
        const utterance = new SpeechSynthesisUtterance(message);
        utterance.rate = 1.0;
        utterance.pitch = 1.1; // Slightly higher pitch for a more pleasant notification sound
        window.speechSynthesis.speak(utterance);
    }

    container.appendChild(toast);

    // Animate in
    setTimeout(() => {
        toast.style.opacity = '1';
        toast.style.transform = 'translateY(0)';
    }, 10);

    // Remove after 3 seconds
    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateY(20px)';
        setTimeout(() => {
            if (container.contains(toast)) {
                toast.remove();
            }
        }, 300);
    }, 3000);
}


/* --- search.js --- */

// Header search. The dropdown is moved to <body> and positioned under the
// search bar so the header's clipping can never hide it.
document.addEventListener('DOMContentLoaded', () => {
    const searchInput = document.getElementById('global-search-input');
    const dropdown = document.getElementById('global-search-results');
    if (!searchInput || !dropdown) return;

    document.body.appendChild(dropdown);
    dropdown.setAttribute('role', 'listbox');
    searchInput.setAttribute('autocomplete', 'off');
    searchInput.setAttribute('spellcheck', 'false');

    let debounceTimer;
    let searchSeq = 0; // drops responses that arrive after a newer query
    let results = [];
    let activeIndex = -1;
    let lastQuery = '';

    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    const mark = (v, q) => {
        const text = String(v == null ? '' : v);
        const i = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
        if (i < 0) return esc(text);
        return esc(text.slice(0, i)) + '<mark>' + esc(text.slice(i, i + q.length)) + '</mark>' + esc(text.slice(i + q.length));
    };
    const statusClass = (s) => (s || 'unknown').toLowerCase().replace(/\s+/g, '-');

    function position() {
        const bar = searchInput.closest('.search-bar') || searchInput;
        const rect = bar.getBoundingClientRect();
        const zoom = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--app-zoom')) || 1;
        const vw = window.innerWidth;
        const width = Math.min(Math.max(rect.width, 440), vw - 16);
        let left = rect.right - width; // right-align with the search bar
        if (left < 8) left = 8;
        if (left + width > vw - 8) left = vw - 8 - width;
        // The dropdown is zoomed like the app, so its CSS pixels are scaled by `zoom`
        dropdown.style.width = (width / zoom) + 'px';
        dropdown.style.left = (left / zoom) + 'px';
        dropdown.style.top = ((rect.bottom + 6) / zoom) + 'px';
    }

    function open() {
        position();
        dropdown.classList.add('show');
        searchInput.setAttribute('aria-expanded', 'true');
    }

    function close() {
        dropdown.classList.remove('show');
        searchInput.setAttribute('aria-expanded', 'false');
        activeIndex = -1;
    }

    function setActive(index) {
        const items = dropdown.querySelectorAll('.search-result-item');
        if (!items.length) return;
        activeIndex = (index + items.length) % items.length;
        items.forEach((el, i) => el.classList.toggle('active', i === activeIndex));
        items[activeIndex].scrollIntoView({ block: 'nearest' });
    }

    function openInReports(query) {
        close();
        searchInput.blur();
        const reportsSearch = document.getElementById('reports-search');
        if (reportsSearch) reportsSearch.value = query;
        if (currentRoute() === '#reports') {
            if (typeof renderReports === 'function') renderReports();
        } else {
            goToRoute('#reports'); // router loads the data and applies the search
        }
    }

    function choose(asset) {
        if (!asset) return;
        const perms = window.userPermissions || [];
        const canEdit = perms.includes('*') || perms.includes('edit_asset');
        if (canEdit && typeof window.openEditModal === 'function') {
            close();
            searchInput.blur();
            window.openEditModal(asset._id);
        } else {
            openInReports(asset.assetTagNumber || lastQuery);
        }
    }

    function render(message) {
        const q = lastQuery;
        let body;
        if (message) {
            body = '<div class="search-dropdown-empty">' + message + '</div>';
        } else if (!results.length) {
            body = '<div class="search-dropdown-empty"><i class="fa-solid fa-magnifying-glass" style="margin-right:6px;"></i>No assets' + (window.currentOwnershipFilter === 'Rental' ? '' : ' or software') + ' match “' + esc(q) + '”.</div>';
        } else {
            body = '<div class="search-dropdown-list">' + results.map((a, i) => {
                const makeModel = [a.make, a.model && a.model !== a.make ? a.model : ''].filter(Boolean).join(' ');
                const meta = [];
                if (a.serialNumber && a.serialNumber !== a.assetTagNumber) meta.push('S/N ' + mark(a.serialNumber, q));
                if (makeModel) meta.push(mark(makeModel, q));
                const who = [];
                if (a.assignedToName) who.push('<i class="fa-solid fa-user" style="margin-right:4px;"></i>' + mark(a.assignedToName, q));
                if (a.employeeId) who.push('Emp ID ' + mark(a.employeeId, q));
                if (a.vendorName) who.push('Manager ' + mark(a.vendorName, q));
                return '<div class="search-result-item" role="option" data-index="' + i + '">' +
                    '<div class="search-result-info">' +
                    '<h4>' + mark(a.assetTagNumber || 'N/A', q) + ' <small>' + mark(a.deviceType || 'Unknown', q) + '</small></h4>' +
                    (meta.length ? '<p>' + meta.join(' · ') + '</p>' : '') +
                    (who.length ? '<p>' + who.join(' · ') + '</p>' : '') +
                    '</div>' +
                    '<span class="status-badge ' + statusClass(a.status) + '">' + esc(a.status || 'Unknown') + '</span>' +
                    '</div>';
            }).join('') + '</div>';
        }

        const head = results.length && !message
            ? '<div class="search-dropdown-head">' + (results.length >= 10 ? 'Top 10 matches' : results.length + (results.length === 1 ? ' match' : ' matches')) + '</div>'
            : '';
        const foot = q && !message
            ? '<div class="search-dropdown-foot"><span>↑↓ to move · Enter to open · Esc to close</span>' +
              '<button type="button" data-action="reports">See all in Reports <i class="fa-solid fa-arrow-right"></i></button></div>'
            : '';
        dropdown.innerHTML = head + body + foot;
        activeIndex = -1;
        open();
    }

    async function runSearch(query) {
        const seq = ++searchSeq;
        lastQuery = query;
        render('<i class="fa-solid fa-spinner fa-spin" style="margin-right:6px;"></i>Searching…');
        try {
            const ownership = window.getOwnershipQuery(true);
            const response = await fetch(API_URL + '/assets/search' + ownership + (ownership ? '&q=' : '?q=') + encodeURIComponent(query));
            if (!response.ok) throw new Error('Search failed');
            const data = await response.json();
            if (seq !== searchSeq) return;
            results = Array.isArray(data) ? data : [];
            render();
        } catch (err) {
            if (seq !== searchSeq) return;
            console.error(err);
            results = [];
            render('<span style="color:#dc2626;">Search is unavailable. Is the backend running?</span>');
        }
    }

    searchInput.addEventListener('input', () => {
        clearTimeout(debounceTimer);
        const query = searchInput.value.trim();
        if (query.length < 2) {
            searchSeq++;
            results = [];
            lastQuery = '';
            close();
            return;
        }
        debounceTimer = setTimeout(() => runSearch(query), 250);
    });

    searchInput.addEventListener('focus', () => {
        if (searchInput.value.trim().length >= 2 && dropdown.innerHTML) open();
    });

    searchInput.addEventListener('keydown', (e) => {
        const visible = dropdown.classList.contains('show');
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (!visible && searchInput.value.trim().length >= 2) open();
            setActive(activeIndex + 1);
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive(activeIndex - 1);
        } else if (e.key === 'Enter') {
            const query = searchInput.value.trim();
            if (!query) return;
            e.preventDefault();
            clearTimeout(debounceTimer);
            if (activeIndex >= 0) choose(results[activeIndex]);
            else if (results.length === 1 && lastQuery === query) choose(results[0]);
            else openInReports(query);
        } else if (e.key === 'Escape') {
            if (visible) {
                e.preventDefault();
                close();
            } else if (searchInput.value) {
                searchInput.value = '';
            }
        }
    });

    // mousedown (not click) so the input's blur doesn't close the list first
    dropdown.addEventListener('mousedown', (e) => {
        e.preventDefault();
        if (e.target.closest('[data-action="reports"]')) {
            openInReports(searchInput.value.trim() || lastQuery);
            return;
        }
        const item = e.target.closest('.search-result-item');
        if (item) choose(results[Number(item.dataset.index)]);
    });

    dropdown.addEventListener('mousemove', (e) => {
        const item = e.target.closest('.search-result-item');
        if (item && Number(item.dataset.index) !== activeIndex) setActive(Number(item.dataset.index));
    });

    document.addEventListener('mousedown', (e) => {
        if (!searchInput.contains(e.target) && !dropdown.contains(e.target)) close();
    });

    window.addEventListener('resize', () => {
        if (dropdown.classList.contains('show')) position();
    });
    window.addEventListener('hashchange', close);
});

// Closes any edit modal; without an id it closes the asset editor
window.closeEditModal = function (modalId) {
    const modal = document.getElementById(modalId || 'edit-asset-modal');
    if (!modal) return;
    modal.style.opacity = '0';
    const content = modal.querySelector('.modal-content');
    if (content) content.style.transform = 'scale(0.95)';
    setTimeout(() => {
        modal.style.display = 'none';
    }, 300);
};

/* --- auth-guard.js --- */

// auth-guard.js
// This script must be included on every protected page

document.addEventListener('DOMContentLoaded', () => {
    const token = localStorage.getItem('token');
    const userStr = localStorage.getItem('user');

    // Redirect to auth.html if not logged in
    if (!token || !userStr) {
        goToLogin();
        return;
    }

    // Re-check the session against the database: an expired token or a deleted /
    // blocked user is signed out; otherwise the header + sidebar show the user's
    // current database record. Network errors keep the session as it is.
    fetch(`${API_URL}/auth/me`, { headers: { Authorization: 'Bearer ' + token } })
        .then((res) => {
            if (res.status === 401 || res.status === 403) {
                logoutUser();
                return null;
            }
            return res.ok ? res.json() : null;
        })
        .then((data) => {
            if (!data || !data.user) return;
            let saved = {};
            try { saved = JSON.parse(userStr) || {}; } catch (e) { /* replaced below */ }
            localStorage.setItem('user', JSON.stringify(Object.assign(saved, data.user)));
            renderSignedInUser(data.user);
        })
        .catch(() => { });

    // Set User Details in UI on the current page
    try {
        const user = JSON.parse(userStr);
        renderSignedInUser(user);

        // Fetch Role-Based Access Control (RBAC) dynamically
        const userRole = user.role;

        // Fetch role permissions from backend
        fetch(`${API_URL}/roles?_t=${Date.now()}`)
            .then(res => res.json())
            .then(roles => {
                const roleObj = roles.find(r => r.name === userRole) || (roles.length === 1 && userRole !== "Super Admin" ? roles[0] : null);
                const allowedPages = roleObj ? roleObj.permissions : ['index.html'];
                window.userPermissions = allowedPages;

                // Asset Master save and Excel import both add assets
                const canAddAssets = allowedPages.includes('*') || allowedPages.includes('assets.html');
                const saveAssetBtn = document.getElementById('save-asset-btn');
                if (saveAssetBtn) saveAssetBtn.style.display = canAddAssets ? 'inline-block' : 'none';
                const importBtn = document.getElementById('import-excel-btn');
                if (importBtn) importBtn.hidden = !canAddAssets;
                // Clear Data (Reports): Super Admin, or Clear Data access for All / VPEL / Rental
                const clearBtn = document.getElementById('reports-clear-btn');
                if (clearBtn) clearBtn.hidden = !clearScopes().length;
                syncExportButtons();

                // Hide unauthorized sidebar links (the server enforces the same permissions)
                const navLinks = document.querySelectorAll('.nav-links li a');
                navLinks.forEach(link => {
                    const href = link.getAttribute('href')?.substring(1) + '.html'; // e.g. #assets -> assets.html
                    const rawHref = link.getAttribute('href'); // e.g. #assets

                    if (rawHref === '#index') return; // Dashboard always allowed

                    if (href && !allowedPages.includes(href) && !allowedPages.includes('*')) {
                        link.parentElement.style.display = 'none';
                    } else {
                        link.parentElement.style.display = 'block';
                    }
                });
            })
            .catch(err => {
                console.error('Error fetching role permissions:', err);
                // Server unreachable: Super Admin keeps every link, everyone else only the dashboard
                const allowedPages = userRole === 'Super Admin' ? ['*'] : ['index.html'];
                window.userPermissions = allowedPages;

                const navLinks = document.querySelectorAll('.nav-links li a');
                navLinks.forEach(link => {
                    const href = link.getAttribute('href')?.substring(1) + '.html';
                    const rawHref = link.getAttribute('href');

                    if (rawHref === '#index') return;

                    if (href && !allowedPages.includes(href) && !allowedPages.includes('*')) {
                        link.parentElement.style.display = 'none';
                    } else {
                        link.parentElement.style.display = 'block';
                    }
                });
            });

    } catch (e) {
        console.error('Error parsing user data:', e);
        // Fallback or force logout if data is corrupted
        logoutUser();
    }
});

// Shows the signed-in user in the sidebar footer and the header chip
function renderSignedInUser(user) {
    if (!user) return;
    const name = user.username || '';
    const role = user.role || '';
    const setText = (id, text) => {
        const el = document.getElementById(id);
        if (el) el.textContent = text;
    };
    setText('user-name', name);
    setText('user-role', role);
    setText('hdr-user-name', name);
    setText('hdr-user-initial', name.charAt(0));
    const roleEl = document.getElementById('hdr-user-role');
    if (roleEl) {
        roleEl.textContent = role;
        roleEl.dataset.role = role;
    }
    const chip = document.getElementById('hdr-user');
    if (chip) chip.title = user.employeeId ? `My profile · ${name} (${user.employeeId})` : `My profile · ${name}`;
}

// Logout User globally. The server marks this session "Logged out" in Login History
// (keepalive lets the request finish while the page changes).
let loggingOut = false;
function logoutUser() {
    if (loggingOut) return;
    loggingOut = true;
    let token = null;
    try { token = localStorage.getItem('token'); } catch (e) { /* storage blocked */ }
    if (token && typeof API_URL !== 'undefined') {
        try {
            fetch(API_URL + '/auth/logout', { method: 'POST', keepalive: true, headers: { Authorization: 'Bearer ' + token } }).catch(() => { });
        } catch (e) { /* page is leaving anyway */ }
    }
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    goToLogin();
}

// =======================================================
// LIVE PRESENCE (Settings -> Login History)
//  - Every minute, while this tab is visible and someone used it in the last 10 minutes,
//    it checks in with the page being worked on -> "Online · Working on Reports".
//  - No check-in for 3+ minutes (tab hidden / minimised / person away) -> "tab not active".
//  - Tab or browser closed without Logout -> sendBeacon -> "Closed without logout".
//  - A session the admin ended (temp password, block, delete) answers 401 -> signed out here.
// Server: routes/auth.js /heartbeat, /tab-closed, /logout
// =======================================================
const PRESENCE_EVERY_MS = 60 * 1000;
const PRESENCE_AWAY_MS = 10 * 60 * 1000;
const presence = { lastSent: 0, lastInput: Date.now(), timer: null };

function presencePage() {
    const link = document.querySelector('.nav-links a[href="' + currentRoute() + '"] .nav-label');
    const label = link ? link.textContent.trim() : currentRoute().replace('#', '');
    const owner = window.currentOwnershipFilter && window.currentOwnershipFilter !== 'All' ? ' · ' + window.currentOwnershipFilter : '';
    return (label || 'Dashboard') + owner;
}

function sendPresence(force) {
    if (loggingOut || document.hidden || typeof API_URL === 'undefined') return;
    if (Date.now() - presence.lastInput > PRESENCE_AWAY_MS) return; // away from the keyboard
    if (!force && Date.now() - presence.lastSent < PRESENCE_EVERY_MS - 2000) return;
    let token = null;
    try { token = localStorage.getItem('token'); } catch (e) { return; }
    if (!token) return;
    presence.lastSent = Date.now();
    fetch(API_URL + '/auth/heartbeat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ page: presencePage() })
    }).catch(() => { });
}

function startPresence() {
    if (presence.timer) return;
    const markInput = () => {
        const wasAway = Date.now() - presence.lastInput > PRESENCE_AWAY_MS;
        presence.lastInput = Date.now();
        if (wasAway) sendPresence(true); // back at the desk -> Online again at once
    };
    ['pointerdown', 'keydown', 'wheel', 'touchstart', 'mousemove'].forEach((ev) =>
        document.addEventListener(ev, markInput, { passive: true, capture: true }));
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { presence.lastInput = Date.now(); sendPresence(true); } });
    window.addEventListener('hashchange', () => setTimeout(() => sendPresence(true), 50));
    window.addEventListener('pagehide', () => {
        if (loggingOut || !navigator.sendBeacon || typeof API_URL === 'undefined') return;
        let token = null;
        try { token = localStorage.getItem('token'); } catch (e) { return; }
        if (token) navigator.sendBeacon(API_URL + '/auth/tab-closed', new Blob([JSON.stringify({ token })], { type: 'text/plain' }));
    });
    presence.timer = setInterval(() => sendPresence(false), PRESENCE_EVERY_MS);
    sendPresence(true);
}

document.addEventListener('DOMContentLoaded', () => {
    let token = null;
    try { token = localStorage.getItem('token'); } catch (e) { /* storage blocked */ }
    if (token) {
        setAppCookie(true); // keeps "/" opening the dashboard while signed in
        startPresence();
    }
});

// Logout button: ask first (a session that expires still signs out at once via logoutUser)
function confirmLogout() {
    const modal = document.getElementById('logout-modal');
    if (!modal) return logoutUser();
    let name = '';
    try { name = (JSON.parse(localStorage.getItem('user')) || {}).username || ''; } catch (e) { /* ignore */ }
    document.getElementById('lo-user').textContent = name || 'this account';
    const yes = document.getElementById('lo-yes');
    yes.disabled = false;
    yes.innerHTML = '<i class="fa-solid fa-power-off"></i> Yes, Logout';
    modal.hidden = false;
    void modal.offsetWidth;
    modal.classList.add('is-open');
    setTimeout(() => document.getElementById('lo-cancel').focus(), 60);
}

function closeLogoutConfirm() {
    const modal = document.getElementById('logout-modal');
    if (!modal || modal.hidden) return;
    modal.classList.remove('is-open');
    setTimeout(() => { modal.hidden = true; }, 220);
}

document.addEventListener('DOMContentLoaded', () => {
    const modal = document.getElementById('logout-modal');
    if (!modal) return;
    document.getElementById('lo-cancel').addEventListener('click', closeLogoutConfirm);
    document.getElementById('lo-yes').addEventListener('click', (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Logging out…';
        modal.classList.add('is-leaving');
        setTimeout(logoutUser, 450);
    });
    // Click outside the card or press Esc = Cancel
    modal.addEventListener('click', (e) => { if (e.target === modal) closeLogoutConfirm(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modal.hidden) closeLogoutConfirm(); });
});


/* --- app.js --- */

// Global Configuration
var API_URL = (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') ? 'http://localhost:5000/api' : '/api';

window.currentOwnershipFilter = 'All';

window.setGlobalOwnership = function (company, btnElement) {
    window.currentOwnershipFilter = company;

    // Update button UI
    if (btnElement) {
        document.querySelectorAll('.company-switcher .switcher-btn').forEach(b => b.classList.remove('active'));
        btnElement.classList.add('active');
    }

    // Rental tab has no Software or Networking card (VPEL only) - hide them right away, not after the reload
    if (typeof syncVpelOnlyCards === 'function') syncVpelOnlyCards();
    if (typeof syncGlobalSearchPlaceholder === 'function') syncGlobalSearchPlaceholder();

    // Refresh active data
    if (typeof initDashboard === 'function') initDashboard();
    handleRouting(); // Reloads active tab data
};

window.getOwnershipQuery = function (isFirstParam = true) {
    if (window.currentOwnershipFilter === 'All') return '';
    return (isFirstParam ? '?' : '&') + 'ownership=' + encodeURIComponent(window.currentOwnershipFilter);
};

// =======================================================
// DASHBOARD — KPIs + charts, live from /assets/dashboard-stats.
// Charts are created once and updated in place. The dashboard refreshes every
// 30s while it is on screen, when the tab becomes visible again, and right after
// other screens change assets (they call fetchDashboardStats()).
// =======================================================
const DASHBOARD_REFRESH_MS = 30000;
const dashboardCharts = {}; // name -> Chart instance
let dashboardRequest = null; // { query, promise } — collapses duplicate loads
let dashboardLiveStarted = false;
let dashboardLastLoad = { query: null, at: 0 }; // last finished load, to skip an instant repeat

// One palette for every chart, so a status keeps its colour everywhere
const CHART_THEME = {
    text: '#5b6472',
    ink: '#0f172a',
    grid: 'rgba(15, 23, 42, 0.06)',
    font: "'Inter', system-ui, sans-serif",
    // VIRTUOSO maroon leads (IO COUNT look); the rest stay distinct so every device type reads apart
    series: ['#7f1626', '#c35a6c', '#0f766e', '#d97706', '#4a0a14', '#e8a0ab', '#475569', '#a16207', '#9b2c3f', '#64748b'],
    status: {
        'In Use': '#7f1626',
        'In Stock': '#10b981',
        'Under Repair': '#f59e0b',
        'Returned': '#0ea5e9',
        'Damaged': '#f97316',
        'Lost': '#ef4444',
        'Scrapped': '#94a3b8'
    },
    added: '#10b981',
    allocated: '#7f1626',
    returned: '#f59e0b'
};

const CHART_TOOLTIP = {
    backgroundColor: 'rgba(15, 23, 42, 0.92)',
    titleColor: '#fff',
    bodyColor: '#e2e8f0',
    padding: 10,
    cornerRadius: 10,
    boxPadding: 4,
    usePointStyle: true
};

const fmtCount = (n) => Number(n || 0).toLocaleString('en-IN');
const sharePct = (part, whole) => (whole > 0 ? Math.round((part / whole) * 100) : 0);
// "<1%" instead of a misleading "0%" when a non-zero share rounds down
const shareText = (part, whole) => (part > 0 && sharePct(part, whole) === 0 ? '<1%' : `${sharePct(part, whole)}%`);
const sumValues = (values) => (values || []).reduce((total, v) => total + (Number(v) || 0), 0);
const dashText = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
};
// Only ever fed strings this file builds itself (numbers + fixed labels), never database text
const dashHtml = (id, html) => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = html;
};
const dashEscape = (value) => String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

function hexToRgba(hex, alpha) {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

// Kept for any older callers; charts now use CHART_THEME
function getChartColors() {
    return { text: CHART_THEME.text, gridColor: CHART_THEME.grid, bg: CHART_THEME.series, border: CHART_THEME.series };
}

// Create the chart once; afterwards swap its data/options and animate the change
function upsertChart(name, canvasId, config) {
    const canvas = document.getElementById(canvasId);
    if (!canvas || typeof Chart === 'undefined') return null;
    Chart.defaults.font.family = CHART_THEME.font;
    Chart.defaults.color = CHART_THEME.text;

    const existing = dashboardCharts[name];
    if (existing && existing.canvas === canvas) {
        existing.data.labels = config.data.labels;
        config.data.datasets.forEach((dataset, i) => {
            if (existing.data.datasets[i]) Object.assign(existing.data.datasets[i], dataset);
            else existing.data.datasets.push(dataset);
        });
        existing.data.datasets.length = config.data.datasets.length;
        existing.options = config.options;
        existing.update();
        return existing;
    }
    if (existing) existing.destroy();
    dashboardCharts[name] = new Chart(canvas.getContext('2d'), config);
    return dashboardCharts[name];
}

// Initialize Dashboard (also the live refresh entry point)
async function initDashboard({ silent = false } = {}) {
    if (!document.getElementById('kpi-total')) return;
    startDashboardLive();

    const query = window.getOwnershipQuery();
    if (dashboardRequest && dashboardRequest.query === query) return dashboardRequest.promise;
    // Page start asks twice (on load and again once the route is checked): the same numbers
    // loaded a moment ago are still on screen, so don't ask the server again
    if (!silent && dashboardLastLoad.query === query && Date.now() - dashboardLastLoad.at < 3000) return;

    const promise = loadDashboard(query, silent).finally(() => {
        if (dashboardRequest && dashboardRequest.promise === promise) dashboardRequest = null;
        dashboardLastLoad = { query, at: Date.now() };
    });
    dashboardRequest = { query, promise };
    return promise;
}

// Other screens call this after adding, allocating or returning an asset
window.fetchDashboardStats = () => initDashboard({ silent: true });

async function loadDashboard(query, silent) {
    // First load: a loading row. Later (tab switch, refresh): keep the rows, just dim them
    const recentBody = document.getElementById('recent-activities-body');
    let releaseRecent = null;
    if (!silent && recentBody) {
        if (dashboardLastLoad.at) {
            releaseRecent = holdTableWhileLoading(recentBody);
        } else {
            recentBody.innerHTML = '<tr><td colspan="4" style="text-align: center; padding: 20px;"><i class="fa-solid fa-spinner fa-spin" style="margin-right:8px; color:var(--primary);"></i>Loading...</td></tr>';
        }
    }

    try {
        const response = await fetch(`${API_URL}/assets/dashboard-stats${query}`, { cache: 'no-store' });
        if (!response.ok) throw new Error('Failed to fetch dashboard data. Backend may not be connected to DB.');
        const data = await response.json();

        // The ownership filter changed while this was loading; a newer request owns the screen
        if (query !== window.getOwnershipQuery()) return;

        renderDashboardKpis(data);
        try {
            renderDashboardCharts(data);
        } catch (chartErr) {
            console.warn('Charts failed to render, possibly Chart.js is not loaded', chartErr);
        }
        renderRecentActivities(data.recentActivities || []);
        if (releaseRecent) { releaseRecent(); releaseRecent = null; }
        setDashboardLiveStatus(true, data.generatedAt);
    } catch (error) {
        console.error('Backend connection error:', error);
        if (releaseRecent) { releaseRecent(); releaseRecent = null; }
        setDashboardLiveStatus(false);
        if (silent) return; // keep the last good numbers when a background refresh fails

        // Clean empty state if DB fails (No mock data as per user request)
        ['kpi-total', 'kpi-in-use', 'kpi-in-stock', 'kpi-desktops', 'kpi-software', 'kpi-monitors', 'kpi-printers', 'kpi-networking'].forEach((id) => {
            dashText(id, 0);
            dashText(id + '-sub', '—');
        });
        const recentActBody = document.getElementById('recent-activities-body');
        if (recentActBody) recentActBody.innerHTML = `<tr><td colspan="4" style="text-align: center; color: red;">Error: ${dashEscape(error.message)}</td></tr>`;
        renderDashboardCharts({ kpis: {}, charts: {} });
    }
}

function renderDashboardKpis(data) {
    const kpis = data.kpis || {};
    const types = (data.charts && data.charts.assetsByDeviceType) || [];
    // Device types arrive grouped case-insensitively from the server, each carrying the
    // Rental count inside it. Totalling both together keeps a card's headline and its
    // VPEL + Rental split reading from one and the same source.
    const typeTotals = (...names) => (types || []).reduce((acc, item) => {
        if (!names.includes((item._id || '').toLowerCase())) return acc;
        acc.count += Number(item.count) || 0;
        acc.rental += Number(item.rental) || 0;
        return acc;
    }, { count: 0, rental: 0 });

    const desktops = typeTotals(...DEVICE_TYPE_ALIASES['Desktop']);
    const software = typeTotals(...DEVICE_TYPE_ALIASES['Software']);
    const monitors = typeTotals(...DEVICE_TYPE_ALIASES['Monitor']);
    const printers = typeTotals(...DEVICE_TYPE_ALIASES['Printer']);
    const networking = typeTotals(...DEVICE_TYPE_ALIASES['Networking Device']);

    dashText('kpi-total', fmtCount(kpis.totalAssets));
    dashText('kpi-in-use', fmtCount(kpis.inUse));
    dashText('kpi-in-stock', fmtCount(kpis.inStock));
    dashText('kpi-desktops', fmtCount(desktops.count));
    dashText('kpi-software', fmtCount(software.count));
    dashText('kpi-monitors', fmtCount(monitors.count));
    dashText('kpi-printers', fmtCount(printers.count));
    dashText('kpi-networking', fmtCount(networking.count));
    syncVpelOnlyCards();

    renderOwnershipCounts(data.ownershipCounts);
    renderKpiBreakdown(kpis, data.ownershipCounts, types, { desktops, software, monitors, printers, networking });
}

// Software licences and networking devices are VPEL only, so the Rental tab has
// no Software card and no Networking card (6 cards left: two rows of three)
function syncVpelOnlyCards() {
    const isRental = window.currentOwnershipFilter === 'Rental';
    ['kpi-software-card', 'kpi-networking-card'].forEach((id) => {
        const card = document.getElementById(id);
        if (card) card.hidden = isRental;
    });
    const grid = document.getElementById('kpi-grid');
    if (grid) {
        grid.classList.toggle('rental-scope', isRental);
        grid.classList.remove('no-networking'); // old class name, no longer used
    }
}

// Header search: the Rental tab has no software, so it doesn't offer to search for it
function syncGlobalSearchPlaceholder() {
    const input = document.getElementById('global-search-input');
    if (!input) return;
    input.placeholder = window.currentOwnershipFilter === 'Rental'
        ? 'Search Assets, Serials...' : 'Search Assets, Software, Serials...';
}

// Spells out what each card is counting, so a number is never just a number:
// the Total card shows the VPEL + Rental split it is made of, and every other card
// shows its share of that total plus the rule it counts by.
function renderKpiBreakdown(kpis, counts, types, deviceCounts) {
    const total = Number(kpis.totalAssets) || 0;
    const scope = window.currentOwnershipFilter || 'All';
    const partOfTotal = (value) => (total > 0
        ? '<strong>' + fmtCount(value) + '</strong> of ' + fmtCount(total) + ' (' + shareText(value, total) + ')'
        : '<strong>0</strong> of 0');

    // Total card — the sum it is built from
    let totalLine;
    if (scope !== 'All') {
        const registerTotal = counts ? Number(counts.total) || 0 : total;
        totalLine = '<strong>' + scope + ' only</strong> · ' + fmtCount(total) + ' of ' + fmtCount(registerTotal) + ' in the register';
        // Rental tab: the sum of every Rental Charge typed in so far
        if (scope === 'Rental' && kpis.rentalChargesTotal != null) {
            totalLine += '<span class="kpi-rent">Rental charges <span class="rent-amount">' + fmtRupees(kpis.rentalChargesTotal) + '</span></span>';
        }
    } else if (counts) {
        const rental = Number(counts.rental) || 0;
        const vpel = counts.vpel != null ? Number(counts.vpel) : total - rental;
        totalLine = 'VPEL <strong>' + fmtCount(vpel) + '</strong> + Rental <strong>' + fmtCount(rental) + '</strong>';
    } else {
        totalLine = 'All ownership types';
    }
    dashHtml('kpi-total-sub', totalLine);

    // Every other card: who owns the assets inside that number. On the All tab that is the
    // VPEL + Rental split; on a single-ownership tab a split would be meaningless (one half
    // is always zero), so the card names the scope and its share instead.
    // VPEL is always derived as (headline - rental), so the halves can never contradict the
    // figure printed above them, whatever the register holds.
    const splitLine = (value, rental) => {
        const shown = Number(value) || 0;
        const rentalPart = Math.min(Math.max(Number(rental) || 0, 0), shown);
        if (scope !== 'All') {
            return partOfTotal(shown) + ' · ' + scope + ' only';
        }
        return 'VPEL <strong>' + fmtCount(shown - rentalPart) + '</strong> + Rental <strong>'
            + fmtCount(rentalPart) + '</strong> · ' + shareText(shown, total) + ' of total';
    };

    // Status cards
    dashHtml('kpi-in-use-sub', splitLine(kpis.inUse, kpis.inUseRental));
    dashHtml('kpi-in-stock-sub', splitLine(kpis.inStock, kpis.inStockRental));

    // Device-type cards
    // Software licences are VPEL's own (never Rental), so on the All tab the card just says
    // "VPEL N". A Rental half only appears if an old record is still marked Rental, so the
    // line can never disagree with the number printed above it.
    const softwareLine = (value, rental) => {
        const shown = Number(value) || 0;
        const rentalPart = Math.min(Math.max(Number(rental) || 0, 0), shown);
        if (scope !== 'All' || rentalPart > 0) return splitLine(shown, rentalPart);
        return 'VPEL <strong>' + fmtCount(shown) + '</strong> · ' + shareText(shown, total) + ' of total';
    };
    dashHtml('kpi-desktops-sub', splitLine(deviceCounts.desktops.count, deviceCounts.desktops.rental));
    dashHtml('kpi-software-sub', softwareLine(deviceCounts.software.count, deviceCounts.software.rental));
    dashHtml('kpi-monitors-sub', splitLine(deviceCounts.monitors.count, deviceCounts.monitors.rental));
    dashHtml('kpi-printers-sub', splitLine(deviceCounts.printers.count, deviceCounts.printers.rental));
    // Networking: VPEL only, so the line names it that way (same shape as Software)
    dashHtml('kpi-networking-sub', softwareLine(deviceCounts.networking.count, deviceCounts.networking.rental));

    // Hovering the Total card lists every device type inside that number — including
    // types with no card of their own (mouse, keyboard and anything left by old imports).
    const card = document.getElementById('kpi-total-card');
    if (card) {
        const parts = (types || []).slice().sort((a, b) => b.count - a.count)
            .map((t) => (t._id || 'Unspecified') + ' ' + fmtCount(t.count));
        card.title = parts.length
            ? 'Total is made up of: ' + parts.join('  ·  ')
            : 'No assets in this ownership scope yet';
    }
}

// The All / VPEL / Rental tabs carry their own asset counts, measured across the whole
// register (not the selected tab) and split so VPEL + Rental always equals All.
function renderOwnershipCounts(counts) {
    if (!counts) return;
    const rental = Number(counts.rental) || 0;
    const total = Number(counts.total) || 0;
    const vpel = counts.vpel != null ? Number(counts.vpel) : total - rental;
    dashText('own-count-all', fmtCount(total));
    dashText('own-count-vpel', fmtCount(vpel));
    dashText('own-count-rental', fmtCount(rental));
}

function renderDashboardCharts(data) {
    const kpis = data.kpis || {};
    const charts = data.charts || {};
    const statuses = charts.assetsByStatus || [];
    const types = charts.assetsByDeviceType || [];
    const total = kpis.totalAssets || sumValues(statuses.map((s) => s.count));

    // Top row: the VPEL / Rental tab's own charts (hidden on the All tab)
    renderDeviceTypeChart(types, total);
    renderStatusChart(statuses, total);
    renderTrendChart(charts.trendData);
    renderUtilizationChart(statuses, kpis);

    // All tab only: a separate VPEL row and a separate Rental row. Every bucket from
    // the server already carries its own vpel / rental count, so both rows are exact splits of
    // the All charts (VPEL + Rental = All for every type and every status).
    const showOwners = (window.currentOwnershipFilter || 'All') === 'All';
    // The All tab shows only the VPEL row and the Rental row (no combined row)
    const mainRow = document.getElementById('owner-charts-main');
    if (mainRow) mainRow.hidden = showOwners;
    ['vpel', 'rental'].forEach((owner) => {
        const row = document.getElementById(`owner-charts-${owner}`);
        if (row) row.hidden = !showOwners;
        if (!showOwners) return;
        const pick = (item) => {
            const count = Number(item.count) || 0;
            const rental = Math.min(Math.max(Number(item.rental) || 0, 0), count);
            return owner === 'rental' ? rental : count - rental;
        };
        const ownTypes = types.map((t) => ({ ...t, count: pick(t) })).filter((t) => t.count > 0);
        const ownStatuses = statuses.map((s) => ({ ...s, count: pick(s) }));
        const ownTotal = sumValues(ownStatuses.map((s) => s.count));
        renderDeviceTypeChart(ownTypes, ownTotal, DEVICE_TYPE_TARGETS[owner]);
        renderStatusChart(ownStatuses, ownTotal, STATUS_TARGETS[owner]);
    });
}

// Where each device-type / status chart draws: the top row, and the VPEL / Rental rows (All tab)
const DEVICE_TYPE_TARGETS = {
    main: { chart: 'deviceType', canvas: 'deviceTypeChart', legend: 'device-type-legend', total: 'device-type-total', meta: 'device-type-meta' },
    vpel: { chart: 'deviceTypeVpel', canvas: 'deviceTypeChartVpel', legend: 'device-type-legend-vpel', total: 'device-type-total-vpel', meta: 'device-type-meta-vpel' },
    rental: { chart: 'deviceTypeRental', canvas: 'deviceTypeChartRental', legend: 'device-type-legend-rental', total: 'device-type-total-rental', meta: 'device-type-meta-rental' }
};
const STATUS_TARGETS = {
    main: { chart: 'status', canvas: 'statusChart', meta: 'status-meta' },
    vpel: { chart: 'statusVpel', canvas: 'statusChartVpel', meta: 'status-meta-vpel' },
    rental: { chart: 'statusRental', canvas: 'statusChartRental', meta: 'status-meta-rental' }
};

// --- Assets by Device Type: doughnut + clickable legend with counts and shares ---
// Mouse and keyboard are left out of this chart on purpose: they are bought in bulk, so
// their counts swamp the device types the chart exists to compare. They are still counted
// in the Total KPI card and still listed in that card's hover breakdown.
const CHART_HIDDEN_TYPES = new Set([
    'mouse', 'mouses', 'mice', 'opticalmouse', 'wirelessmouse', 'usbmouse',
    'keyboard', 'keyboards', 'keybord', 'wirelesskeyboard', 'usbkeyboard',
    'keyboardmouse', 'mousekeyboard', 'keyboardandmouse', 'mouseandkeyboard'
]);
// "Wireless Mouse", "MOUSE", "mouse " and "Keyboard & Mouse" all normalise to one key
const deviceTypeKey = (label) => String(label == null ? '' : label).toLowerCase().replace(/[^a-z]/g, '');
const isHiddenDeviceType = (item) => CHART_HIDDEN_TYPES.has(deviceTypeKey(item && item._id));

function renderDeviceTypeChart(allTypes, grandTotal, target = DEVICE_TYPE_TARGETS.main) {
    const types = (allTypes || []).filter((t) => !isHiddenDeviceType(t));
    const hidden = (allTypes || []).filter(isHiddenDeviceType);
    const hiddenCount = sumValues(hidden.map((t) => t.count));
    // Counts, shares and the figure in the middle are all measured against what the chart
    // actually draws, so the slices always add up to 100% instead of to a hidden remainder.
    const total = sumValues(types.map((t) => t.count));
    const hasData = types.length > 0 && total > 0;
    const colors = types.map((_, i) => CHART_THEME.series[i % CHART_THEME.series.length]);

    const chart = upsertChart(target.chart, target.canvas, {
        type: 'doughnut',
        data: {
            labels: hasData ? types.map((t) => t._id) : ['No data'],
            datasets: [{
                data: hasData ? types.map((t) => t.count) : [1],
                backgroundColor: hasData ? colors : ['#e5e7eb'],
                borderColor: '#fff',
                borderWidth: 2,
                hoverOffset: 6
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '72%',
            plugins: {
                legend: { display: false },
                tooltip: hasData
                    ? { ...CHART_TOOLTIP, callbacks: { label: (item) => ` ${item.label}: ${fmtCount(item.raw)} (${shareText(item.raw, total)})` } }
                    : { enabled: false }
            }
        }
    });

    // A slice hidden by a legend click keeps its index inside Chart.js. When the number of
    // types changes between refreshes those indices no longer line up, so clear them.
    if (chart && chart._deviceTypeCount !== types.length) {
        if (typeof chart.getDataVisibility === 'function' && typeof chart.toggleDataVisibility === 'function') {
            types.forEach((_, i) => { if (!chart.getDataVisibility(i)) chart.toggleDataVisibility(i); });
            chart.update();
        }
        chart._deviceTypeCount = types.length;
    }

    const legend = document.getElementById(target.legend);
    if (legend) {
        let emptyNote = 'No assets yet';
        if (!hasData && hiddenCount) emptyNote = 'Only mouse / keyboard assets in this scope';
        legend.innerHTML = hasData
            ? types.map((t, i) => {
                const merged = (t.variants || []).length > 1 ? ` title="Merged spellings: ${dashEscape(t.variants.join(', '))}"` : '';
                const off = chart && typeof chart.getDataVisibility === 'function' && !chart.getDataVisibility(i) ? ' is-off' : '';
                return `<li class="legend-item${off}" data-index="${i}"${merged}>
                    <span class="dot" style="background:${colors[i]}"></span>
                    <span class="name">${dashEscape(t._id)}</span>
                    <span class="value">${fmtCount(t.count)}</span>
                    <span class="share">${shareText(t.count, total)}</span>
                </li>`;
            }).join('')
            : `<li class="empty">${dashEscape(emptyNote)}</li>`;
    }
    dashText(target.total, fmtCount(total));

    const typeLine = hasData ? `${types.length} type${types.length === 1 ? '' : 's'}` : '—';
    dashText(target.meta, hiddenCount
        ? `${typeLine} · excl. mouse & keyboard (${fmtCount(hiddenCount)})`
        : typeLine);

    // Spell the exclusion out on hover, against the register total the cards show
    const centre = document.getElementById(target.total);
    if (centre && centre.parentElement) {
        const registerTotal = Number(grandTotal) || total;
        centre.parentElement.title = hiddenCount
            ? `${fmtCount(total)} of ${fmtCount(registerTotal)} assets charted — mouse and keyboard (${fmtCount(hiddenCount)}) are left out`
            : `${fmtCount(total)} assets charted`;
    }
}

// Count + share printed at the end of each status bar
const statusBarLabels = {
    id: 'statusBarLabels',
    afterDatasetsDraw(chart) {
        const dataset = chart.data.datasets[0];
        if (!dataset) return;
        const total = sumValues(dataset.data);
        const { ctx } = chart;
        ctx.save();
        ctx.font = `600 11px ${CHART_THEME.font}`;
        ctx.fillStyle = CHART_THEME.ink;
        ctx.textBaseline = 'middle';
        chart.getDatasetMeta(0).data.forEach((bar, i) => {
            const value = Number(dataset.data[i]) || 0;
            ctx.fillText(value > 0 ? `${fmtCount(value)} · ${shareText(value, total)}` : '0', bar.x + 6, bar.y);
        });
        ctx.restore();
    }
};

// --- Assets by Status: every status in a fixed order and colour ---
function renderStatusChart(statuses, total, target = STATUS_TARGETS.main) {
    const labels = statuses.map((s) => s._id);
    const counts = statuses.map((s) => s.count);

    upsertChart(target.chart, target.canvas, {
        type: 'bar',
        data: {
            labels,
            datasets: [{
                label: 'Assets',
                data: counts,
                backgroundColor: labels.map((label) => CHART_THEME.status[label] || '#64748b'),
                borderRadius: 6,
                borderSkipped: false,
                barThickness: 14
            }]
        },
        options: {
            indexAxis: 'y',
            responsive: true,
            maintainAspectRatio: false,
            layout: { padding: { right: 78 } },
            plugins: {
                legend: { display: false },
                tooltip: { ...CHART_TOOLTIP, callbacks: { label: (item) => ` ${fmtCount(item.raw)} assets (${shareText(item.raw, total)})` } }
            },
            scales: {
                x: {
                    beginAtZero: true,
                    ticks: { precision: 0, color: CHART_THEME.text },
                    grid: { color: CHART_THEME.grid },
                    border: { display: false }
                },
                y: {
                    ticks: { color: CHART_THEME.ink, font: { weight: '600' } },
                    grid: { display: false },
                    border: { display: false }
                }
            }
        },
        plugins: [statusBarLabels]
    });

    const active = statuses.filter((s) => s.count > 0).length;
    dashText(target.meta, total > 0 ? `${active} of ${statuses.length} statuses in use` : 'No assets');
}

// --- Asset Lifecycle Trend: added / allocated / returned per month, toggle via the stat chips ---
function renderTrendChart(trend) {
    const t = trend || { labels: [], added: [] };
    const series = [
        { label: 'Assets Added', key: 'added', color: CHART_THEME.added, fill: true }
    ];

    const areaFill = (color) => (context) => {
        const { ctx, chartArea } = context.chart;
        if (!chartArea) return hexToRgba(color, 0.15);
        const gradient = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
        gradient.addColorStop(0, hexToRgba(color, 0.28));
        gradient.addColorStop(1, hexToRgba(color, 0));
        return gradient;
    };

    const chart = upsertChart('trend', 'trendChart', {
        type: 'line',
        data: {
            labels: t.labels || [],
            datasets: series.map((s) => ({
                label: s.label,
                data: t[s.key] || [],
                borderColor: s.color,
                backgroundColor: s.fill ? areaFill(s.color) : s.color,
                fill: s.fill,
                tension: 0.35,
                borderWidth: 2.5,
                pointRadius: 3,
                pointHoverRadius: 6,
                pointBackgroundColor: '#fff',
                pointBorderColor: s.color,
                pointBorderWidth: 2
            }))
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                legend: { display: false }, // the stat chips above act as the legend
                tooltip: CHART_TOOLTIP
            },
            scales: {
                x: { grid: { display: false }, border: { display: false } },
                y: {
                    beginAtZero: true,
                    ticks: { precision: 0 },
                    grid: { color: CHART_THEME.grid },
                    border: { display: false }
                }
            }
        }
    });

    const totals = t.totals || { added: sumValues(t.added) };
    const stats = document.getElementById('trend-stats');
    if (stats) {
        stats.innerHTML = series.map((s, i) => {
            const visible = !chart || chart.isDatasetVisible(i);
            return `<button type="button" class="trend-stat${visible ? '' : ' is-off'}" data-index="${i}" aria-pressed="${visible}">
                <span class="dot" style="background:${s.color}"></span>${s.label}<strong>${fmtCount(totals[s.key])}</strong>
            </button>`;
        }).join('') + '<span class="period">Last 6 months</span>';
    }
}

// --- Stock Utilization: in use vs deployable stock (lost and scrapped excluded) ---
function renderUtilizationChart(statuses, kpis) {
    const count = (name) => (statuses.find((s) => s._id === name) || {}).count || 0;
    const total = kpis.totalAssets || sumValues(statuses.map((s) => s.count));
    const inUse = kpis.inUse != null ? kpis.inUse : count('In Use');
    const inStock = kpis.inStock != null ? kpis.inStock : count('In Stock');
    const repair = kpis.underRepair != null ? kpis.underRepair : count('Under Repair');
    const deployable = Math.max(total - count('Lost') - count('Scrapped'), 0);
    const other = Math.max(deployable - inUse - inStock - repair, 0); // returned, damaged
    const percentage = sharePct(inUse, deployable);
    const hasData = deployable > 0;

    const segments = [
        { label: 'In Use', value: inUse, color: CHART_THEME.status['In Use'] },
        { label: 'In Stock', value: inStock, color: CHART_THEME.status['In Stock'] },
        { label: 'Under Repair', value: repair, color: CHART_THEME.status['Under Repair'] },
        { label: 'Other', value: other, color: '#cbd5e1' }
    ];

    upsertChart('utilization', 'utilizationChart', {
        type: 'doughnut',
        data: {
            labels: hasData ? segments.map((s) => s.label) : ['No data'],
            datasets: [{
                data: hasData ? segments.map((s) => s.value) : [1],
                backgroundColor: hasData ? segments.map((s) => s.color) : ['#e5e7eb'],
                borderWidth: 0,
                borderRadius: 4,
                spacing: 2
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            rotation: -90,
            circumference: 180,
            cutout: '78%',
            plugins: {
                legend: { display: false },
                tooltip: hasData
                    ? { ...CHART_TOOLTIP, callbacks: { label: (item) => ` ${item.label}: ${fmtCount(item.raw)} (${shareText(item.raw, deployable)})` } }
                    : { enabled: false }
            }
        }
    });

    dashText('utilization-pct', hasData ? `${percentage}%` : '--%');
    const meta = document.getElementById('utilization-meta');
    if (meta) {
        const lowStock = hasData && inStock === 0;
        meta.textContent = !hasData ? 'No assets' : lowStock ? 'No spare stock' : `${fmtCount(inStock)} spare`;
        meta.classList.toggle('is-warn', lowStock || percentage >= 90);
    }
    const legend = document.getElementById('utilization-legend');
    if (legend) {
        legend.innerHTML = hasData
            ? segments.filter((s) => s.value > 0 || s.label !== 'Other').map((s) =>
                `<li><span class="dot" style="background:${s.color}"></span>${s.label} <strong>${fmtCount(s.value)}</strong></li>`).join('')
            : '';
    }
}

function setDashboardLiveStatus(ok, generatedAt) {
    const badge = document.getElementById('dashboard-live');
    if (!badge) return;
    badge.classList.toggle('is-offline', !ok);
    if (ok) {
        const at = generatedAt ? new Date(generatedAt) : new Date();
        dashText('dashboard-updated', `Live · ${at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`);
        badge.title = 'Updates automatically every 30 seconds';
    } else {
        dashText('dashboard-updated', 'Offline · retrying');
        badge.title = 'Could not reach the server; showing the last loaded numbers';
    }
}

function dashboardOnScreen() {
    const kpi = document.getElementById('kpi-total');
    return !document.hidden && !!kpi && kpi.offsetParent !== null;
}

function startDashboardLive() {
    if (dashboardLiveStarted) return;
    dashboardLiveStarted = true;

    setInterval(() => {
        if (dashboardOnScreen()) initDashboard({ silent: true });
    }, DASHBOARD_REFRESH_MS);
    document.addEventListener('visibilitychange', () => {
        if (dashboardOnScreen()) initDashboard({ silent: true });
    });

    // Legend clicks show / hide a device type slice (top row, VPEL row and Rental row)
    Object.values(DEVICE_TYPE_TARGETS).forEach((target) => {
    const legend = document.getElementById(target.legend);
    if (legend) {
        legend.addEventListener('click', (e) => {
            const item = e.target.closest('li[data-index]');
            const chart = dashboardCharts[target.chart];
            if (!item || !chart) return;
            const index = Number(item.dataset.index);
            chart.toggleDataVisibility(index);
            chart.update();
            item.classList.toggle('is-off', !chart.getDataVisibility(index));
        });
    }
    });

    // Trend stat chips show / hide a series
    const stats = document.getElementById('trend-stats');
    if (stats) {
        stats.addEventListener('click', (e) => {
            const chip = e.target.closest('button[data-index]');
            const chart = dashboardCharts.trend;
            if (!chip || !chart) return;
            const index = Number(chip.dataset.index);
            const visible = !chart.isDatasetVisible(index);
            chart.setDatasetVisibility(index, visible);
            chart.update();
            chip.classList.toggle('is-off', !visible);
            chip.setAttribute('aria-pressed', String(visible));
        });
    }
}

function renderRecentActivities(activities) {
    const tbody = document.getElementById('recent-activities-body');
    if (!tbody) return;

    tbody.innerHTML = '';

    if (!activities || activities.length === 0) {
        tbody.innerHTML = '<tr><td colspan="4" style="text-align: center; color: #A3AED0;">No recent activities found in database.</td></tr>';
        return;
    }

    activities.forEach(act => {
        let statusClass = 'in-stock';
        if (act.status === 'In Use') statusClass = 'in-use';
        if (act.status === 'Under Repair') statusClass = 'under-repair';

        const row = `
            <tr>
                <td><strong>${escapeHtml(act.assetTagNumber || 'N/A')}</strong></td>
                <td>${escapeHtml(act.deviceType || 'N/A')}</td>
                <td><span class="status-badge ${statusClass}">${escapeHtml(act.status || 'Unknown')}</span></td>
                <td>${new Date(act.updatedAt || act.createdAt).toLocaleDateString()}</td>
            </tr>
        `;
        tbody.innerHTML += row;
    });
}

// Run on load - only when the dashboard is the page being opened. Opening Reports or
// Warranty directly used to load the full dashboard statistics too, for nothing.
document.addEventListener('DOMContentLoaded', () => {
    const hash = takeRoute();
    if (document.getElementById('kpi-total') && hash === '#index') {
        initDashboard();
    }
});


/* --- settings.js --- */

// Settings Page Tab Switching Logic
document.addEventListener('DOMContentLoaded', () => {
    const tabBtns = document.querySelectorAll('.tab-btn');
    const tabPanes = document.querySelectorAll('.tab-pane');

    tabBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            tabBtns.forEach(b => b.classList.remove('active'));
            tabPanes.forEach(p => p.classList.remove('active'));

            btn.classList.add('active');
            const targetId = btn.getAttribute('data-tab');
            const targetPane = document.getElementById(targetId);
            if (targetPane) {
                targetPane.classList.add('active');
            }
        });
    });

});



// ====== ASSETS LOGIC ====== //

// Device types = exactly the ones the Add Asset form offers. The Device Type filter in every
// dashboard card pop-up shows this same list and nothing else.
const DEVICE_TYPE_LIST = ['Laptop', 'Desktop', 'Server', 'Printer', 'Monitor', 'Software', 'Networking Device'];
// Only these get the Processor / RAM / Storage / OS section on the Add Asset form
const DEVICE_TYPES_WITH_CONFIG = ['Laptop', 'Desktop', 'Server'];
// Owned by VPEL only: never offered (or accepted) for a Rental asset. Same rule on the server
// (VPEL_ONLY_TYPES in backend/utils/assetQuery.js).
const VPEL_ONLY_DEVICE_TYPES = ['Software', 'Networking Device'];
// Other spellings that mean the same type (old imports, hand-typed Edit values) -
// the same list as DEVICE_TYPES in backend/utils/assetQuery.js
const DEVICE_TYPE_ALIASES = {
    'Desktop': ['desktop', 'desktops', 'desktop pc', 'desktop computer', 'desktop computers'],
    'Software': ['software', 'softwares'],
    'Monitor': ['monitor', 'monitors'],
    'Printer': ['printer', 'printers'],
    'Networking Device': ['networking device', 'networking devices', 'network device', 'network devices',
        'networking', 'network', 'networking equipment', 'network equipment']
};
const normDeviceTypeName = (value) => String(value == null ? '' : value).trim().replace(/\s+/g, ' ').toLowerCase();
function isVpelOnlyDeviceType(value) {
    const key = normDeviceTypeName(value);
    return VPEL_ONLY_DEVICE_TYPES.some(t => (DEVICE_TYPE_ALIASES[t] || [t.toLowerCase()]).includes(key));
}
// The VPEL-only type a value belongs to ("softwares" -> "Software"), or '' if none
function vpelOnlyTypeName(value) {
    const key = normDeviceTypeName(value);
    return VPEL_ONLY_DEVICE_TYPES.find(t => (DEVICE_TYPE_ALIASES[t] || [t.toLowerCase()]).includes(key)) || '';
}
function vpelOnlyMessage(value) {
    return (vpelOnlyTypeName(value) || 'This device type') + ' is VPEL only — it cannot be a Rental asset.';
}

// Add Asset: the Device Type list follows Ownership. Rental hides the VPEL-only types;
// if one of them was picked, the form falls back to Laptop and says why.
function fillDeviceTypeControls() {
    const select = document.getElementById('deviceType');
    if (!select) return;
    const ownership = document.getElementById('ownership');
    const isRental = !!ownership && ownership.value === 'Rental';
    const allowed = DEVICE_TYPE_LIST.filter(t => !isRental || !VPEL_ONLY_DEVICE_TYPES.includes(t));
    const signature = allowed.join('|');
    const current = select.value || 'Laptop';
    if (select.dataset.filled !== signature) {
        select.innerHTML = allowed.map(t => '<option value="' + escapeHtml(t) + '">' + escapeHtml(t) + '</option>').join('');
        select.dataset.filled = signature;
    }
    const hint = document.getElementById('deviceTypeRentalHint');
    if (hint) hint.hidden = !isRental;
    if (allowed.includes(current)) {
        select.value = current;
    } else {
        select.value = 'Laptop';
        if (isVpelOnlyDeviceType(current) && typeof showToast === 'function') {
            showToast(vpelOnlyMessage(current) + ' Device Type changed to Laptop.', 'warning');
        }
        select.dispatchEvent(new Event('change'));
    }
}
fillDeviceTypeControls();
document.addEventListener('DOMContentLoaded', fillDeviceTypeControls);

// ===== Rental Charges (typed in by hand; only Rental assets carry one) =====
// Same rule as the server (utils/assetQuery.js parseRentalCharges):
// "₹ 1,500/-" -> 1500, blank -> null, "abc" / negative -> undefined (invalid)
function parseRentalChargesInput(value) {
    if (value === undefined || value === null) return null;
    if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? Math.round(value * 100) / 100 : undefined;
    const text = String(value).trim();
    if (!text || /^(na|n\/a|nil|none|-+)$/i.test(text)) return null;
    if (/(^|[^\d])-\s*\d/.test(text)) return undefined;
    const match = text.replace(/,/g, '').match(/(\d+(?:\.\d+)?)|(?:^|\s)(\.\d+)/);
    if (!match) return undefined;
    const n = Number(match[1] || match[2]);
    return Number.isFinite(n) && n <= 1e12 ? Math.round(n * 100) / 100 : undefined;
}

const fmtRupees = (n) => {
    const v = Number(n || 0);
    return '₹ ' + v.toLocaleString('en-IN', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 });
};
// Value for a price box: 1500 -> "1,500", 2450.5 -> "2,450.50", none -> ""
const fmtRentalInput = (n) => (typeof n === 'number' && Number.isFinite(n)
    ? n.toLocaleString('en-IN', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })
    : '');

// Add Asset form: the Rental Charges box sits in Basic Information and shows only while the
// asset's Ownership is Rental. On the Rental tab the form starts as a Rental asset.
function syncAddAssetRentalField() {
    const ownership = document.getElementById('ownership');
    const group = document.getElementById('rentalChargesGroup');
    const input = document.getElementById('rentalCharges');
    if (!ownership || !group) return;
    const isRental = ownership.value === 'Rental';
    // Same date field, named for what it means: a rented asset comes IN, a VPEL asset is PURCHASED
    const dateLabel = document.getElementById('purchaseDateLabel');
    if (dateLabel) dateLabel.textContent = isRental ? 'In Date' : 'Purchase Date';
    // ...and goes OUT again on its Out Date; only VPEL assets have a warranty
    const endLabel = document.getElementById('warrantyEndDateLabel');
    if (endLabel) endLabel.textContent = isRental ? 'Out Date' : 'Warranty End Date';
    group.hidden = !isRental;
    if (!isRental && input) input.value = '';
    fillDeviceTypeControls(); // Rental: no Software / Networking Device in the list
}

function presetAddAssetOwnership() {
    const ownership = document.getElementById('ownership');
    const scope = window.currentOwnershipFilter;
    if (ownership && (scope === 'Rental' || scope === 'VPEL')) ownership.value = scope;
    syncAddAssetRentalField();
}

(function bindAddAssetRental() {
    const ownership = document.getElementById('ownership');
    const form = document.getElementById('asset-form');
    if (ownership) ownership.addEventListener('change', syncAddAssetRentalField);
    // The Reset button puts Ownership back to VPEL: re-apply the tab after the reset lands
    if (form) form.addEventListener('reset', () => setTimeout(() => {
        presetAddAssetOwnership();
        const dt = document.getElementById('deviceType');
        if (dt) dt.dispatchEvent(new Event('change'));
    }, 0));
    const input = document.getElementById('rentalCharges');
    if (input) input.addEventListener('blur', () => {
        const amount = parseRentalChargesInput(input.value);
        if (typeof amount === 'number') input.value = fmtRentalInput(amount);
    });
    presetAddAssetOwnership();
})();

// Form submission
document.getElementById('asset-form').addEventListener('submit', async (e) => {
    e.preventDefault();

    const assetData = {
        assetTagNumber: document.getElementById('assetTagNumber').value.trim(),
        serialNumber: document.getElementById('serialNumber').value.trim(),
        deviceType: document.getElementById('deviceType').value,
        softwareCategory: document.getElementById('softwareCategory').value || undefined,
        make: document.getElementById('make').value.trim(),
        model: document.getElementById('model').value.trim(),
        processor: document.getElementById('processor').value.trim(),
        generation: document.getElementById('generation').value.trim(),
        ram: document.getElementById('ram').value.trim(),
        storage: document.getElementById('storage').value.trim(),
        os: document.getElementById('os').value.trim(),
        macAddress: document.getElementById('macAddress').value.trim(),
        ownership: document.getElementById('ownership').value,
        vendorName: document.getElementById('vendorName').value.trim(),
        purchaseDate: document.getElementById('purchaseDate').value || undefined,
        warrantyEndDate: document.getElementById('warrantyEndDate').value || undefined,
        status: document.getElementById('status').value,
        assignedToName: document.getElementById('assignedToName') ? document.getElementById('assignedToName').value.trim() : '',
        employeeId: document.getElementById('employeeId') ? document.getElementById('employeeId').value.trim() : '',
        assignedBy: document.getElementById('assignedBy') ? document.getElementById('assignedBy').value.trim() : '',
        remark: document.getElementById('remark') ? document.getElementById('remark').value.trim() : ''
    };

    if (assetData.ownership === 'Rental' && isVpelOnlyDeviceType(assetData.deviceType)) {
        showToast(vpelOnlyMessage(assetData.deviceType), 'warning');
        return;
    }

    // Rental Charges: only for a Rental asset, typed by hand
    if (assetData.ownership === 'Rental') {
        const rentInput = document.getElementById('rentalCharges');
        const amount = parseRentalChargesInput(rentInput ? rentInput.value : '');
        if (amount === undefined) {
            showToast('Rental Charges must be an amount, e.g. 1500 or 2450.50.', 'warning');
            if (rentInput) rentInput.focus();
            return;
        }
        assetData.rentalCharges = amount;
    }

    try {
        const response = await fetch(API_URL + '/assets', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(assetData)
        });

        if (response.ok) {
            showToast('Asset saved successfully!', 'success');
            document.getElementById('asset-form').reset();
            const dtSelect = document.getElementById('deviceType');
            if (dtSelect) dtSelect.dispatchEvent(new Event('change'));

            // Re-fill Assigned By after reset
            const userStr = localStorage.getItem('user');
            if (userStr) {
                const user = JSON.parse(userStr);
                const assignedByInput = document.getElementById('assignedBy');
                if (assignedByInput) assignedByInput.value = user.username;
            }

            goToRoute('#index');
        } else {
            const err = await response.json();
            showToast('Error saving asset: ' + err.message, 'error');
        }
    } catch (error) {
        console.error(error);
        showToast('Could not connect to the backend. Server might be down.', 'error');
    }
});

// Toggle Software Category + Label swap
const deviceTypeSelect = document.getElementById('deviceType');
const softwareCategoryGroup = document.getElementById('softwareCategoryGroup');
const serialNumberLabel = document.getElementById('serialNumberLabel');

deviceTypeSelect.addEventListener('change', (e) => {
    const type = e.target.value;

    // Software specific logic
    if (type === 'Software') {
        softwareCategoryGroup.style.display = 'block';
        serialNumberLabel.textContent = 'Software License Key *';
        document.getElementById('serialNumber').placeholder = 'XXXX-XXXX-XXXX-XXXX';
        const makeModelLabel = document.getElementById('makeModelLabel');
        if (makeModelLabel) makeModelLabel.textContent = 'Software Name';
    } else {
        softwareCategoryGroup.style.display = 'none';
        document.getElementById('softwareCategory').value = '';
        serialNumberLabel.textContent = 'Serial Number *';
        document.getElementById('serialNumber').placeholder = '';
        const makeModelLabel = document.getElementById('makeModelLabel');
        if (makeModelLabel) makeModelLabel.textContent = 'Make & Model';
    }

    // Configuration Details (processor, RAM, storage, OS) only for computers
    const configSection = document.getElementById('config-details-section');
    if (configSection) {
        if (!DEVICE_TYPES_WITH_CONFIG.includes(type)) {
            configSection.style.display = 'none';
            // Clear the fields so they aren't accidentally saved
            document.getElementById('processor').value = '';
            document.getElementById('generation').value = '';
            document.getElementById('ram').value = '';
            document.getElementById('storage').value = '';
            document.getElementById('os').value = '';
        } else {
            configSection.style.display = 'block';
        }
    }
});

// Mobile sidebar drawer (header menu and close buttons)
function toggleMobileMenu() {
    const sidebar = document.querySelector('.sidebar');
    if (sidebar) sidebar.classList.toggle('show-menu');
}


// ====== WARRANTY LOGIC ====== //

let allAssets = [];
let currentFilter = 'all';

// "Now" is read on every call so a tab left open overnight stays correct
function getWarrantyStatus(asset) {
    if (!asset.warrantyEndDate) return 'no-date';
    const expiry = new Date(asset.warrantyEndDate);
    if (isNaN(expiry.getTime())) return 'no-date';
    const now = new Date();
    if (expiry < now) return 'expired';
    if (expiry <= new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)) return 'expiring';
    return 'valid';
}

function getDaysLeft(dateStr) {
    if (!dateStr) return '-';
    const expiry = new Date(dateStr);
    if (isNaN(expiry.getTime())) return '-';
    const diff = Math.ceil((expiry - new Date()) / (1000 * 60 * 60 * 24));
    if (diff < 0) return Math.abs(diff) + ' days ago';
    if (diff === 0) return 'Today';
    return diff + ' days left';
}

// Warranty rows arrive already filtered and paged by the server (?warranty=expired|expiring|valid)
function renderTable(assets) {
    const tbody = document.getElementById('warranty-table-body');
    if (!assets.length) {
        tbody.innerHTML = '<tr><td colspan="4" style="text-align:center;padding:40px;color:var(--text-muted);">No assets found for this filter.</td></tr>';
        return;
    }

    tbody.innerHTML = assets.map(asset => {
        try {
            const status = getWarrantyStatus(asset);
            const expiry = new Date(asset.warrantyEndDate);
            const daysLeft = getDaysLeft(asset.warrantyEndDate);

            // Rental assets: the date is their Out Date, not a warranty
            const isRentalRow = /rent/i.test(asset.ownership || '');
            let badgeClass = 'valid';
            let badgeText = isRentalRow ? 'Active Rental' : 'Active';
            if (status === 'expired') { badgeClass = 'expired'; badgeText = isRentalRow ? 'Out Date Passed' : 'Expired'; }
            if (status === 'expiring') { badgeClass = 'expiring'; badgeText = isRentalRow ? 'Out Soon' : 'Expiring Soon'; }
            if (status === 'no-date') { badgeClass = 'no-date'; badgeText = isRentalRow ? 'No Out Date' : 'No Warranty Info'; }

            return '<tr data-status="' + status + '">' +
                '<td style="padding:16px;border-bottom:1px solid var(--border-soft);"><strong>' + escapeHtml(asset.assetTagNumber || 'N/A') + '</strong><br><small style="color:var(--text-muted);">' + escapeHtml(asset.serialNumber || '') + '</small></td>' +
                '<td style="padding:16px;border-bottom:1px solid var(--border-soft);">' + escapeHtml(asset.deviceType || 'N/A') + (asset.make ? ' <span style="color:var(--text-muted);">(' + escapeHtml(asset.make) + ')</span>' : '') + '</td>' +

                '<td style="padding:16px;border-bottom:1px solid var(--border-soft);"><div style="display:flex; flex-direction:column; gap:4px;">' +
                // On the All tab every date says what it is
                (window.currentOwnershipFilter === 'All' || !window.currentOwnershipFilter
                    ? (isRentalRow ? '<span class="date-cap out">Out Date · Rental</span>' : '<span class="date-cap warranty">Warranty End Date · VPEL</span>')
                    : '') +
                '<span>' + (expiry && !isNaN(expiry.getTime()) ? expiry.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '-') + '</span><span style="font-size:0.75rem; color:var(--text-muted); font-weight:500; background:#f1f5f9; padding:2px 6px; border-radius:4px; width:fit-content;">' + daysLeft + '</span></div></td>' +
                '<td style="padding:16px;border-bottom:1px solid var(--border-soft);"><span class="warranty-badge ' + badgeClass + '">' + badgeText + '</span></td></tr>';
        } catch (err) {
            return '<tr><td colspan="4" style="color:red; padding:10px;">Error rendering asset ' + escapeHtml(asset.assetTagNumber) + ': ' + escapeHtml(err.message) + '</td></tr>';
        }
    }).join('');
}

function applyFilter(filter) {
    currentFilter = filter;
    document.querySelectorAll('#view-warranty .filter-bar .filter-btn').forEach(b => b.classList.remove('active'));
    document.getElementById('filter-' + filter)?.classList.add('active');
    warrantyState.page = 1;
    loadWarrantyPage();
}

// Warranty page: who to talk to about an asset's warranty - its Manager Name
function contactManager(data) {
    const tag = (data && data.tag) || 'this asset';
    const manager = data && data.manager;
    const user = data && data.user;
    if (!manager) {
        showToast('No manager set for ' + tag + '. Add one with Edit (Reports > pencil).', 'warning');
        return;
    }
    showToast('Contact ' + manager + (user ? ' (manager of ' + user + ')' : '') + ' regarding asset: ' + tag, 'info');
}

// =======================================================
// SERVER-SIDE PAGING — shared by Reports, Warranty and the KPI pop-up.
// The server filters, searches and counts (routes/assets.js + utils/assetQuery.js);
// the browser only ever holds the 50 rows on screen. Exports pull the full filtered
// set from /assets/export when asked.
// =======================================================
const LIST_PAGE_SIZE = 50;

function userTimeZone() {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { return ''; }
}

// "?ownership=Rental&q=dell&tz=Asia/Kolkata" — the selected ownership scope plus any non-empty params
function assetListQuery(params) {
    const sp = new URLSearchParams();
    if (window.currentOwnershipFilter && window.currentOwnershipFilter !== 'All') sp.set('ownership', window.currentOwnershipFilter);
    Object.keys(params || {}).forEach(key => {
        const value = params[key];
        if (value !== undefined && value !== null && String(value).trim() !== '') sp.set(key, String(value).trim());
    });
    const tz = userTimeZone();
    if (tz) sp.set('tz', tz);
    const text = sp.toString();
    return text ? '?' + text : '';
}

async function fetchAssetPage(params, page) {
    const query = assetListQuery(Object.assign({}, params, { page: page || 1, limit: LIST_PAGE_SIZE }));
    const response = await fetch(API_URL + '/assets' + query);
    if (!response.ok) throw new Error(await apiErrorMessage(response, 'Failed to fetch data (' + response.status + ')'));
    const data = await response.json();
    if (!data || !Array.isArray(data.items)) throw new Error('Unexpected reply from the server. Restart the backend after updating.');
    // Asked for a page past the end (rows were deleted meanwhile): show the last real page instead
    if (!data.items.length && data.total > 0 && data.page > data.pages) return fetchAssetPage(params, data.pages);
    return data;
}

async function fetchAssetFacets(params) {
    const response = await fetch(API_URL + '/assets/facets' + assetListQuery(params));
    if (!response.ok) throw new Error(await apiErrorMessage(response, 'Failed to load filter options.'));
    return response.json();
}

// Every asset matching the filters, for Excel/PDF. Never cached: a file must be current.
async function fetchAssetsForExport(params) {
    const response = await fetch(API_URL + '/assets/export' + assetListQuery(params), { cache: 'no-store' });
    if (!response.ok) throw new Error(await apiErrorMessage(response, 'Export failed. Could not read the asset list.'));
    const rows = await response.json();
    if (!Array.isArray(rows)) throw new Error('Export failed. Unexpected reply from the server.');
    return rows;
}

const fmtListCount = (n) => Number(n || 0).toLocaleString('en-IN');

// Pager under a table: « ‹ Page 3 of 2,000 › » and "Showing 101–150 of 1,00,000 assets".
// Created once, right after the table's scroll wrapper; onGo(page) loads a page.
function renderListPager(id, tbody, state, noun, onGo) {
    const table = tbody && tbody.closest('table');
    if (!table) return;
    const anchor = table.closest('.table-responsive') || table;
    let pager = document.getElementById(id);
    if (!pager) {
        pager = document.createElement('div');
        pager.id = id;
        pager.className = 'list-pager';
        pager.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:12px 16px;border-top:1px solid var(--border-soft, #e5e7eb);font-size:.85rem;color:var(--text-muted, #64748b);';
        anchor.insertAdjacentElement('afterend', pager);
    }
    const total = state.total || 0;
    const pages = Math.max(state.pages || 1, 1);
    const page = Math.min(Math.max(state.page || 1, 1), pages);
    const from = total ? (page - 1) * LIST_PAGE_SIZE + 1 : 0;
    const to = Math.min(page * LIST_PAGE_SIZE, total);
    const btn = (label, target, title, disabled) =>
        '<button type="button" class="secondary-btn btn-sm" data-page="' + target + '" title="' + title + '"' + (disabled ? ' disabled' : '') + '>' + label + '</button>';
    pager.hidden = total <= LIST_PAGE_SIZE && page === 1;
    pager.innerHTML =
        '<span>Showing <strong>' + fmtListCount(from) + '–' + fmtListCount(to) + '</strong> of <strong>' + fmtListCount(total) + '</strong> ' + noun + '</span>' +
        '<span style="display:flex;align-items:center;gap:6px;">' +
        btn('<i class="fa-solid fa-angles-left"></i>', 1, 'First page', page <= 1 || !onGo) +
        btn('<i class="fa-solid fa-angle-left"></i>', page - 1, 'Previous page', page <= 1 || !onGo) +
        '<span style="padding:0 6px;">Page <strong>' + fmtListCount(page) + '</strong> of ' + fmtListCount(pages) + '</span>' +
        btn('<i class="fa-solid fa-angle-right"></i>', page + 1, 'Next page', page >= pages || !onGo) +
        btn('<i class="fa-solid fa-angles-right"></i>', pages, 'Last page', page >= pages || !onGo) +
        '</span>';
    pager.onclick = (e) => {
        const b = e.target.closest('button[data-page]');
        if (!b || b.disabled || !onGo) return;
        onGo(parseInt(b.dataset.page, 10));
        const top = table.getBoundingClientRect().top + window.scrollY - 120;
        if (table.getBoundingClientRect().top < 0) window.scrollTo({ top, behavior: 'smooth' });
    };
}

// Warranty tracker: the KPI counts come from /assets/warranty-stats (counted by the database)
// and the table shows one page at a time, so 1 lakh assets load as fast as 100.
const warrantyState = { page: 1, total: 0, pages: 1, requestId: 0, loadedOnce: false };

// STABLE LOADING: while new rows load, the rows on screen stay (dimmed) and the table keeps
// its height, so the page never collapses to a spinner and jumps back to the top.
function holdTableWhileLoading(tbody) {
    const wrap = tbody.closest('.table-responsive') || tbody.closest('table');
    if (wrap) wrap.style.minHeight = wrap.offsetHeight + 'px';
    tbody.style.transition = 'opacity .15s ease';
    tbody.style.opacity = '0.5';
    tbody.setAttribute('aria-busy', 'true');
    return () => {
        if (wrap) wrap.style.minHeight = '';
        tbody.style.opacity = '';
        tbody.removeAttribute('aria-busy');
    };
}

// Warranty section wording: on the Rental tab every date is an Out Date (when the rented asset
// goes back); on All / VPEL it is the warranty. Same dates and filters, only the words change.
const WARRANTY_WORDS = {
    all: {
        title: 'Warranty & AMC management', tracker: 'Warranty & out date tracker · VPEL + rental', col: 'Warranty End / Out Date',
        expiring: 'Expiring / going out in 30 days', expired: 'Expired / out date passed', valid: 'Active warranty / rental',
        btnExpiring: 'Expiring / Out Soon', btnExpired: 'Expired / Out Passed', btnValid: 'Active'
    },
    warranty: {
        title: 'Warranty & AMC management', tracker: 'Asset warranty tracker · VPEL assets', col: 'Warranty End Date',
        expiring: 'Expiring in 30 days', expired: 'Warranty expired', valid: 'Under active warranty',
        btnExpiring: 'Expiring Soon', btnExpired: 'Expired', btnValid: 'Active'
    },
    rental: {
        title: 'Rental out date tracker', tracker: 'Rental out dates', col: 'Out Date',
        expiring: 'Going out in 30 days', expired: 'Out date passed', valid: 'Active rentals',
        btnExpiring: 'Out Soon', btnExpired: 'Out Date Passed', btnValid: 'Active'
    }
};
function applyWarrantyWording() {
    const scope = window.currentOwnershipFilter;
    const w = WARRANTY_WORDS[scope === 'Rental' ? 'rental' : scope === 'VPEL' ? 'warranty' : 'all'];
    const set = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
    set('warranty-page-title', w.title);
    set('warranty-tracker-title', w.tracker);
    set('warranty-date-th', w.col);
    set('kpi-expiring-label', w.expiring);
    set('kpi-expired-label', w.expired);
    set('kpi-valid-label', w.valid);
    set('filter-expiring', w.btnExpiring);
    set('filter-expired', w.btnExpired);
    set('filter-valid', w.btnValid);
}

// All tab: VPEL warranties AND Rental out dates together, each date captioned with what it is.
// VPEL tab: warranties only. Rental tab: out dates only.
function warrantyScope() {
    return {};
}

async function loadWarrantyData() {
    applyWarrantyWording();
    warrantyState.page = 1;
    const statsPromise = loadWarrantyStats();
    await Promise.all([statsPromise, loadWarrantyPage()]);
}

async function loadWarrantyStats() {
    const ids = ['kpi-expiring', 'kpi-expired', 'kpi-valid', 'kpi-total-tracked'];
    try {
        const response = await fetch(API_URL + '/assets/warranty-stats' + assetListQuery(warrantyScope()));
        if (!response.ok) throw new Error(await apiErrorMessage(response, 'Backend error'));
        const s = await response.json();
        document.getElementById('kpi-expiring').textContent = fmtListCount(s.expiring);
        document.getElementById('kpi-expired').textContent = fmtListCount(s.expired);
        document.getElementById('kpi-valid').textContent = fmtListCount(s.valid + s.expiring);
        document.getElementById('kpi-total-tracked').textContent = fmtListCount(s.total);
    } catch (err) {
        console.error(err);
        ids.forEach(id => { const el = document.getElementById(id); if (el) el.textContent = '0'; });
    }
}

async function loadWarrantyPage() {
    const tbody = document.getElementById('warranty-table-body');
    if (!tbody) return;
    const requestId = ++warrantyState.requestId;
    // Spinner only the very first time; afterwards the current rows stay put while loading
    const release = warrantyState.loadedOnce ? holdTableWhileLoading(tbody) : null;
    if (!warrantyState.loadedOnce) {
        tbody.innerHTML = '<tr><td colspan="4" style="text-align: center; padding: 40px;"><i class="fa-solid fa-spinner fa-spin" style="font-size: 2rem; color: var(--primary);"></i><br><br>Loading warranty data...</td></tr>';
    }
    try {
        const params = Object.assign({ warranty: currentFilter === 'all' ? '' : currentFilter }, warrantyScope());
        const result = await fetchAssetPage(params, warrantyState.page);
        if (requestId !== warrantyState.requestId) return;
        Object.assign(warrantyState, { page: result.page, total: result.total, pages: result.pages });
        allAssets = result.items;
        renderTable(result.items);
        warrantyState.loadedOnce = true;
        renderListPager('warranty-pager', tbody, warrantyState, 'assets', (page) => {
            warrantyState.page = page;
            loadWarrantyPage();
        });
    } catch (err) {
        if (requestId !== warrantyState.requestId) return;
        console.error(err);
        showToast(err.message || 'Database loading failed. Is the backend running?', 'error');
        tbody.innerHTML =
            '<tr><td colspan="4" style="text-align:center;padding:40px;color:#C0392B;"><i class="fa-solid fa-circle-exclamation"></i> Failed to load data. Is the backend running?</td></tr>';
        renderListPager('warranty-pager', tbody, { page: 1, pages: 1, total: 0 }, 'assets', null);
    } finally {
        if (release && requestId === warrantyState.requestId) release();
    }
}

// ====== REPORTS LOGIC ====== //

// =======================================================
// REPORTS — live inventory. Data is fetched once per visit / ownership change;
// search and every filter run client-side on that cached list, so they are instant.
// =======================================================
const REPORTS_COLS = 13;
const REPORTS_STATUS_ORDER = ['In Stock', 'In Use', 'Under Repair', 'Lost', 'Damaged', 'Returned', 'Scrapped'];
const REPORTS_FILTER_IDS = ['reports-filter-day', 'reports-filter-month', 'reports-filter-year', 'reports-filter-device', 'reports-filter-status'];
// "key:value" search prefixes -> asset fields
const REPORTS_SEARCH_KEYS = {
    tag: ['assetTagNumber'], serial: ['serialNumber'], sn: ['serialNumber'],
    type: ['deviceType'], device: ['deviceType'], make: ['make'], model: ['model'],
    status: ['status'], user: ['assignedToName'], name: ['assignedToName'],
    emp: ['employeeId'], id: ['employeeId'], remark: ['remark'], manager: ['vendorName'], vendor: ['vendorName']
};
const REPORTS_SEARCH_FIELDS = ['assetTagNumber', 'serialNumber', 'deviceType', 'make', 'model', 'softwareCategory',
    'status', 'assignedToName', 'employeeId', 'remark', 'vendorName', 'macAddress', 'processor', 'os'];

const reportsState = { items: [], loaded: false, requestId: 0, page: 1, total: 0, pages: 1, scopeTotal: null, scopeKey: null, rental: null };

// Rental tab: Reports gets the Rental Charges column, the price shortlist box and the total
const reportsIsRental = () => window.currentOwnershipFilter === 'Rental';
const reportsColCount = () => REPORTS_COLS + (reportsIsRental() ? 1 : 0);

function syncReportsRentalUi() {
    const rental = reportsIsRental();
    const wrap = document.getElementById('reports-filter-rent-wrap');
    const input = document.getElementById('reports-filter-rent');
    const th = document.getElementById('reports-rent-th');
    if (wrap) wrap.hidden = !rental;
    if (!rental && input) input.value = '';
    if (th) th.hidden = !rental;
    const validTh = document.getElementById('reports-valid-th');
    if (validTh) validTh.textContent = rental ? 'Out Date' : 'Valid Date';
}

// Price typed in the Reports box -> "1500"; blank or not a price -> no price filter
function reportsRentFilterValue() {
    const el = document.getElementById('reports-filter-rent');
    if (!el || !reportsIsRental()) return '';
    const amount = parseRentalChargesInput(el.value);
    const wrap = el.closest('.rent-input-wrap');
    if (wrap) wrap.classList.toggle('is-error', amount === undefined && el.value.trim() !== '');
    return typeof amount === 'number' ? String(amount) : '';
}

function reportsEsc(value) {
    return String(value == null ? '' : value)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Lowercase and strip spaces/dashes etc. so "latitude 5400" matches "Latitude-5400"
function reportsCompact(value) {
    return String(value == null ? '' : value).toLowerCase().replace(/[\s\-_./\\:,]+/g, '');
}

// Dates before 1990 are Excel-import junk (e.g. 1905) — treat them as missing
function reportsValidDate(raw) {
    if (!raw) return null;
    const d = new Date(raw);
    return isNaN(d.getTime()) || d.getFullYear() < 1990 ? null : d;
}

// Assign Date column; fall back to the record creation date
function reportsDate(asset) {
    return reportsValidDate(asset.purchaseDate) || reportsValidDate(asset.createdAt);
}

function parseReportsQuery(text) {
    const terms = [];
    (text || '').trim().split(/\s+/).filter(Boolean).forEach(part => {
        const m = part.match(/^([a-z]+):(.*)$/i);
        if (m && REPORTS_SEARCH_KEYS[m[1].toLowerCase()]) {
            if (m[2]) terms.push({ fields: REPORTS_SEARCH_KEYS[m[1].toLowerCase()], value: reportsCompact(m[2]), raw: m[2] });
        } else {
            terms.push({ fields: REPORTS_SEARCH_FIELDS, value: reportsCompact(part), raw: part });
        }
    });
    return terms.filter(t => t.value);
}

// Every term must match some field (AND across terms)
function reportsMatches(asset, terms) {
    return terms.every(t => t.fields.some(f => reportsCompact(asset[f]).includes(t.value)));
}

// Escape text and wrap search hits in <mark>
function reportsHighlight(value, terms) {
    const text = String(value == null ? '' : value);
    if (!text || !terms.length) return reportsEsc(text);
    const lower = text.toLowerCase();
    const ranges = [];
    terms.forEach(t => {
        const needle = t.raw.toLowerCase();
        if (!needle) return;
        let i = lower.indexOf(needle);
        while (i !== -1) {
            ranges.push([i, i + needle.length]);
            i = lower.indexOf(needle, i + needle.length);
        }
    });
    if (!ranges.length) return reportsEsc(text);
    ranges.sort((a, b) => a[0] - b[0]);
    let out = '', pos = 0;
    ranges.forEach(([s, e]) => {
        if (e <= pos) return;
        s = Math.max(s, pos);
        out += reportsEsc(text.slice(pos, s)) + '<mark>' + reportsEsc(text.slice(s, e)) + '</mark>';
        pos = e;
    });
    return out + reportsEsc(text.slice(pos));
}

function setSelectOptions(select, placeholder, options) {
    if (!select) return;
    const previous = select.value;
    select.innerHTML = '<option value="">' + reportsEsc(placeholder) + '</option>' +
        options.map(o => '<option value="' + reportsEsc(o.value) + '">' + reportsEsc(o.label) + '</option>').join('');
    // Keep the user's choice if it still exists in the new data
    select.value = options.some(o => o.value === previous) ? previous : '';
}

// Device and status dropdowns from /assets/facets: every type in the ownership scope,
// not just the ones on the current page.
function applyReportsFacets(facets) {
    const before = getReportsFilters();
    setSelectOptions(document.getElementById('reports-filter-device'), 'All device types', facets.deviceTypes || []);
    // Always offer every status, plus any unexpected ones found in the data
    const extra = (facets.statuses || []).filter(s => !REPORTS_STATUS_ORDER.includes(s)).sort();
    setSelectOptions(document.getElementById('reports-filter-status'), 'All statuses',
        REPORTS_STATUS_ORDER.concat(extra).map(s => ({ value: s, label: s })));
    // A chosen type that no longer exists was cleared: reload so the table matches the dropdown
    const after = getReportsFilters();
    if (before.device !== after.device || before.status !== after.status) renderReports();
}

function getReportsFilters() {
    const val = id => document.getElementById(id)?.value || '';
    return {
        query: document.getElementById('reports-search')?.value || '',
        day: val('reports-filter-day'),
        month: val('reports-filter-month'),
        year: val('reports-filter-year'),
        device: val('reports-filter-device'),
        status: val('reports-filter-status'),
        rent: reportsRentFilterValue()
    };
}

function reportsStatusClass(status) {
    return (status || 'unknown').toLowerCase().replace(/\s+/g, '-');
}

// The filters as query params for the server (search text included)
function reportsFilterParams() {
    const f = getReportsFilters();
    const params = { q: f.query.trim(), day: f.day, month: f.month, year: f.year, device: f.device, status: f.status, rent: f.rent };
    if (reportsIsRental()) params.rentalTotal = '1';
    return params;
}

function updateReportsControls() {
    const f = getReportsFilters();
    const resetBtn = document.getElementById('reports-reset');
    const clearBtn = document.getElementById('reports-search-clear');
    if (clearBtn) clearBtn.hidden = !f.query;
    if (resetBtn) resetBtn.disabled = !(f.query.trim() || f.day || f.month || f.year || f.device || f.status || f.rent);
}

// Any filter or search change: back to page 1 and ask the server
function renderReports() {
    reportsState.page = 1;
    loadReportsPage();
}

async function loadReportsPage() {
    const tbody = document.getElementById('reports-table-body');
    const countEl = document.getElementById('reports-count');
    if (!tbody) return;
    updateReportsControls();

    const requestId = ++reportsState.requestId;
    if (countEl) countEl.textContent = 'Loading…';
    tbody.style.opacity = '0.55';

    try {
        const result = await fetchAssetPage(reportsFilterParams(), reportsState.page);
        if (requestId !== reportsState.requestId) return; // a newer search or page superseded this one
        Object.assign(reportsState, { page: result.page, total: result.total, pages: result.pages, items: result.items, loaded: true,
            rental: result.rentalCharges || null });
        drawReportsRows(result.items);
    } catch (err) {
        if (requestId !== reportsState.requestId) return;
        console.error(err);
        showToast(err.message || 'Database loading failed. Is the backend running?', 'error');
        if (countEl) countEl.textContent = '';
        tbody.innerHTML = '<tr><td colspan="' + reportsColCount() + '" class="inventory-empty" style="color:#dc2626;">Error: ' + reportsEsc(err.message) + '</td></tr>';
        renderListPager('reports-pager', tbody, { page: 1, pages: 1, total: 0 }, 'assets', null);
    } finally {
        if (requestId === reportsState.requestId) tbody.style.opacity = '';
    }
}

// "12 of 40 assets" + on the Rental tab the Rental Charges total of everything listed (all pages)
function reportsCountHtml(hasFilters) {
    const total = reportsState.total;
    const scopeTotal = reportsState.scopeTotal;
    let html = !hasFilters || scopeTotal == null
        ? '<strong>' + fmtListCount(total) + '</strong> assets'
        : '<strong>' + fmtListCount(total) + '</strong> of ' + fmtListCount(scopeTotal) + ' assets';
    if (reportsIsRental() && reportsState.rental) {
        const missing = Math.max(total - reportsState.rental.priced, 0);
        html += ' <span class="rent-total" title="Sum of Rental Charges for every asset in this list (all pages)">' +
            'Total <strong>' + fmtRupees(reportsState.rental.sum) + '</strong>' +
            (missing ? ' · <span class="rent-missing">' + fmtListCount(missing) + ' without price</span>' : '') + '</span>';
    }
    return html;
}

function drawReportsRows(rows) {
    reportsState.items = rows || []; // the Remark cell editor reads the current page from here
    const tbody = document.getElementById('reports-table-body');
    const countEl = document.getElementById('reports-count');
    const f = getReportsFilters();
    const terms = parseReportsQuery(f.query);
    const hasFilters = !!(f.query.trim() || f.day || f.month || f.year || f.device || f.status || f.rent);

    if (countEl) countEl.innerHTML = reportsCountHtml(hasFilters);
    renderListPager('reports-pager', tbody, reportsState, 'assets', (page) => {
        reportsState.page = page;
        loadReportsPage();
    });

    if (!rows.length) {
        tbody.innerHTML = '<tr><td colspan="' + reportsColCount() + '" class="inventory-empty">' +
            (hasFilters
                ? 'No assets match your search or filters.<br><button type="button" class="secondary-btn btn-sm" onclick="clearReportsFilters()"><i class="fa-solid fa-rotate-left"></i> Clear filters</button>'
                : 'No assets found in database.') +
            '</td></tr>';
        return;
    }

    const perms = window.userPermissions || [];
    const canEdit = perms.includes('*') || perms.includes('edit_asset');
    const canDelete = perms.includes('*') || perms.includes('delete_asset');
    // "Edit Report" (or Edit Asset): the Remark cell can be changed right here
    const canRemark = perms.includes('*') || perms.includes('edit_asset') || perms.includes('edit_report');
    const hl = value => reportsHighlight(value, terms);
    const fmtDate = v => {
        const d = reportsValidDate(v);
        return d ? d.toLocaleDateString() : '-';
    };

    const rental = reportsIsRental();
    const rentCell = (a) => '<td class="rent-col">' + (typeof a.rentalCharges === 'number'
        ? '<span class="rent-amount">' + fmtRupees(a.rentalCharges) + '</span>' : '<span class="rent-empty">—</span>') + '</td>';

    tbody.innerHTML = rows.map(a => {
        const id = reportsEsc(a._id);
        return '<tr>' +
            '<td><strong>' + (a.assetTagNumber ? hl(a.assetTagNumber) : 'N/A') + '</strong></td>' +
            '<td>' + (a.serialNumber ? hl(a.serialNumber) : 'N/A') + '</td>' +
            '<td>' + (a.deviceType ? hl(a.deviceType) : 'N/A') + '</td>' +
            '<td>' + (a.make ? hl(a.make) : 'N/A') +
            (a.model && a.model !== a.make ? '<div class="cell-sub">' + hl(a.model) + '</div>' : '') + '</td>' +
            '<td style="display:none;">' + reportsEsc(a.softwareCategory || '') + '</td>' +
            '<td>' + fmtDate(a.purchaseDate) + '</td>' +
            '<td>' + fmtDate(a.warrantyEndDate) + '</td>' +
            '<td>' + (a.remark ? hl(a.remark) : '-') + '</td>' +
            '<td><span class="status-badge ' + reportsStatusClass(a.status) + '">' + hl(a.status || 'Unknown') + '</span></td>' +
            '<td class="cell-user"><i class="fa-solid fa-user-circle"></i>' + (a.assignedToName ? hl(a.assignedToName) : 'Unassigned') + '</td>' +
            '<td>' + (a.employeeId ? hl(a.employeeId) : '-') + '</td>' +
            '<td>' + (a.vendorName ? hl(a.vendorName) : '-') + '</td>' +
            (rental ? rentCell(a) : '') +
            '<td class="actions-col">' +
            (canEdit ? '<button class="icon-action" title="Edit" onclick="openEditModal(\'' + id + '\')"><i class="fa-solid fa-pen"></i></button>'
                : canRemark ? '<button class="icon-action" title="Edit remark" onclick="openRemarkEdit(\'' + id + '\')"><i class="fa-solid fa-pen"></i></button>' : '') +
            (canDelete ? '<button class="icon-action danger" title="Delete" onclick="deleteAsset(\'' + id + '\')"><i class="fa-solid fa-trash"></i></button>' : '') +
            '</td></tr>';
    }).join('');
}

// Opening Reports, switching ownership, or after an edit/delete/import: refresh the
// dropdown options and the page the user is on (it stays on that page).
async function fetchReportsData() {
    const tbody = document.getElementById('reports-table-body');
    if (!tbody) return;
    bindReportsControls();
    syncReportsRentalUi();
    if (!reportsState.loaded) {
        tbody.innerHTML = '<tr><td colspan="' + reportsColCount() + '" class="inventory-empty"><i class="fa-solid fa-spinner fa-spin"></i> Loading data…</td></tr>';
    }
    const scopeKey = window.currentOwnershipFilter || 'All';
    if (reportsState.scopeKey !== scopeKey) {
        reportsState.page = 1; // a different ownership scope starts from the top
        reportsState.scopeKey = scopeKey;
    }
    const facets = fetchAssetFacets({}).then(f => {
        reportsState.scopeTotal = f.total;
        applyReportsFacets(f);
    }).catch(err => console.error('Reports filter options:', err));
    await Promise.all([facets, loadReportsPage()]);
    // The count line needs the scope total; redraw it once both have arrived
    if (reportsState.loaded) {
        const countEl = document.getElementById('reports-count');
        const f = getReportsFilters();
        const hasFilters = !!(f.query.trim() || f.day || f.month || f.year || f.device || f.status || f.rent);
        if (countEl) countEl.innerHTML = reportsCountHtml(hasFilters);
    }
}

let reportsControlsBound = false;
function bindReportsControls() {
    if (reportsControlsBound) return;
    const search = document.getElementById('reports-search');
    if (!search) return;
    reportsControlsBound = true;

    let timer = null;
    search.addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(renderReports, 300); // server round trip: wait for a pause in typing
    });
    search.addEventListener('keydown', e => {
        if (e.key === 'Escape' && search.value) {
            e.preventDefault();
            search.value = '';
            renderReports();
        }
    });

    const clearBtn = document.getElementById('reports-search-clear');
    if (clearBtn) clearBtn.addEventListener('click', () => {
        search.value = '';
        renderReports();
        search.focus();
    });

    REPORTS_FILTER_IDS.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.addEventListener('change', renderReports);
    });

    // Rental Charges box: shortlist as you type (Enter = now, Esc = clear)
    const rent = document.getElementById('reports-filter-rent');
    if (rent) {
        let rentTimer = null;
        rent.addEventListener('input', () => {
            clearTimeout(rentTimer);
            rentTimer = setTimeout(renderReports, 400);
        });
        rent.addEventListener('keydown', e => {
            if (e.key === 'Enter') {
                e.preventDefault();
                clearTimeout(rentTimer);
                renderReports();
            } else if (e.key === 'Escape' && rent.value) {
                e.preventDefault();
                rent.value = '';
                renderReports();
            }
        });
    }

    // "/" focuses the search while the Reports view is open
    document.addEventListener('keydown', e => {
        if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
        const view = document.getElementById('view-reports');
        if (!view || view.style.display === 'none') return;
        const t = e.target;
        if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
        e.preventDefault();
        search.focus();
        search.select();
    });
}

window.applyReportsFilters = renderReports;

window.clearReportsFilters = function () {
    const search = document.getElementById('reports-search');
    if (search) search.value = '';
    const rent = document.getElementById('reports-filter-rent');
    if (rent) rent.value = '';
    REPORTS_FILTER_IDS.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = '';
    });
    renderReports();
};

// Every Year dropdown on the site (select[data-year-range]) lists 2026–2100
const YEAR_RANGE_START = 2026;
const YEAR_RANGE_END = 2100;
function fillYearSelects() {
    const options = [];
    for (let y = YEAR_RANGE_START; y <= YEAR_RANGE_END; y++) options.push('<option value="' + y + '">' + y + '</option>');
    document.querySelectorAll('select[data-year-range]').forEach(select => {
        const previous = select.value;
        select.innerHTML = '<option value="">Year</option>' + options.join('');
        select.value = previous;
    });
}

// Reports data loads via the router (#reports); only wire up the controls here
document.addEventListener('DOMContentLoaded', () => {
    fillYearSelects();
    bindReportsControls();
});

// ==========================================
// SETTINGS LOGIC
// ==========================================

var currentEditingRole = '';
var currentEditingRow = null;
var rolesCache = {};

function fetchSettingsData() {
    setupSettingsTabs();
    fetchRoles();

    // Creating logins is Super Admin only (styles.css makes [hidden] beat .primary-btn's display)
    const isSuper = currentUserRole() === 'Super Admin';
    const addLoginBtn = document.getElementById('add-login-btn');
    if (addLoginBtn) addLoginBtn.hidden = !isSuper;
    const addRoleBtn = document.getElementById('add-role-btn');
    if (addRoleBtn) addRoleBtn.hidden = !isSuper;

    fetchLoginUsers();
}

// =======================================================
// LOGIN USERS + PASSWORDS (no e-mail / OTP)
//  - Super Admin: "Set Temporary Password" for any other user. The admin hands it over;
//    at the next sign-in the user must choose a new password (auth.html), within 24 hours.
//  - The user signs in with it and a pop-up asks for the new password (auth.html / auth.js).
// Server: routes/users.js (/:id/temp-password), routes/auth.js (/set-new-password)
// =======================================================
function currentUserInfo() {
    try { return JSON.parse(localStorage.getItem('user')) || {}; } catch (e) { return {}; }
}

// Same rules as the server (utils/security.js passwordProblem)
function passwordRuleChecks(pw, confirm, username) {
    const user = String(username || '').toLowerCase();
    return {
        len: pw.length >= 8 && pw.length <= 72,
        mix: /[A-Za-z]/.test(pw) && /\d/.test(pw),
        space: pw.length > 0 && !/\s/.test(pw),
        user: pw.length > 0 && (!user || !pw.toLowerCase().includes(user)),
        match: pw.length > 0 && pw === confirm
    };
}

// Suggestion shown to the admin, e.g. VPEL-7K3Q-9XMD (no look-alike 0/O/1/I/L)
function suggestTempPassword() {
    const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    let core = '';
    while (!/\d/.test(core) || !/[A-Z]/.test(core)) {
        const bytes = new Uint32Array(8);
        crypto.getRandomValues(bytes);
        core = Array.from(bytes, b => chars[b % chars.length]).join('');
    }
    return 'VPEL-' + core.slice(0, 4) + '-' + core.slice(4);
}

function fmtWhen(d) {
    const date = d ? new Date(d) : null;
    return date && !isNaN(date) ? date.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
}

// "in 5 h 20 min" / "expired"
function timeLeft(d) {
    const ms = new Date(d).getTime() - Date.now();
    if (!(ms > 0)) return 'expired';
    const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000);
    return 'in ' + (h ? h + ' h ' : '') + m + ' min';
}

async function fetchLoginUsers() {
    const tbody = document.getElementById('login-users-body');
    if (!tbody) return;
    const me = currentUserInfo();
    // Passwords are managed by the Super Admin only: nobody else sees this card
    const card = document.getElementById('login-users-card');
    const isSuperAdmin = currentUserRole() === 'Super Admin';
    if (card) card.hidden = !isSuperAdmin;
    if (!isSuperAdmin) return;
    let users;
    try {
        const res = await fetch(API_URL + '/users', { cache: 'no-store' });
        if (!res.ok) throw new Error(await apiErrorMessage(res, 'Could not load users.'));
        users = await res.json();
    } catch (err) {
        tbody.innerHTML = '<tr><td colspan="5" class="inventory-empty" style="color:#dc2626;">' + escapeHtml(err.message) + '</td></tr>';
        return;
    }
    if (!users.length || !users[0]._id) {
        tbody.innerHTML = '<tr><td colspan="5" class="inventory-empty">No users found. Sign out and in again if your account is missing.</td></tr>';
        return;
    }
    tbody.innerHTML = users.map(u => {
        const self = String(u._id) === String(me.id);
        const status = u.isBlocked
            ? '<span class="status-badge lost">Blocked</span>'
            : '<span class="status-badge in-use">Active</span>';
        let pw = '—';
        if (u.mustChangePassword) {
            const left = timeLeft(u.tempPasswordExpiresAt);
            pw = left === 'expired'
                ? '<span class="pw-tag expired" title="Set a new temporary password">Temporary · expired</span>'
                : '<span class="pw-tag temp" title="The user must choose a new password at the next sign-in">Temporary · expires ' + escapeHtml(left) + '</span>';
        } else if (u.passwordChangedAt) {
            pw = '<span class="pw-tag ok">Changed ' + escapeHtml(fmtWhen(u.passwordChangedAt)) + '</span>';
        }
        const action = self
            ? '<button type="button" class="secondary-btn btn-sm pw-own"><i class="fa-solid fa-key"></i> Set My Password</button>'
            : '<button type="button" class="secondary-btn btn-sm pw-temp" data-id="' + escapeHtml(u._id) + '" data-name="' + escapeHtml(u.username) +
              '"><i class="fa-solid fa-user-lock"></i> Set Temporary Password</button>' +
              // Delete the login from the database (server refuses your own account and the last Super Admin)
              '<button type="button" class="danger-btn btn-sm user-del" data-id="' + escapeHtml(u._id) + '" data-name="' + escapeHtml(u.username) +
              '" data-role="' + escapeHtml(u.role || '') + '"><i class="fa-solid fa-trash-can"></i> Delete</button>';
        return '<tr>' +
            '<td><strong>' + escapeHtml(u.username) + '</strong>' + (self ? ' <span class="you-tag">You</span>' : '') + '</td>' +
            '<td>' + escapeHtml(u.role || '') + '</td>' +
            '<td>' + status + '</td>' +
            '<td>' + pw + '</td>' +
            '<td class="actions-col">' + action + '</td>' +
            '</tr>';
    }).join('');
    tbody.querySelectorAll('.pw-temp').forEach(b => b.addEventListener('click', () => openTempPassword(b.dataset.id, b.dataset.name)));
    tbody.querySelectorAll('.pw-own').forEach(b => b.addEventListener('click', openOwnPassword));
    tbody.querySelectorAll('.user-del').forEach(b => b.addEventListener('click', () => deleteLoginUser(b)));
}

// Settings -> Login users & passwords -> Delete: removes the login from the database.
// Type the username to confirm. The user is signed out at once; assets and history stay.
async function deleteLoginUser(btn) {
    const name = btn.dataset.name;
    const role = btn.dataset.role;
    let ok = false;
    if (typeof Swal === 'undefined') {
        ok = window.prompt(`Delete the user "${name}" (${role})?\nThey are signed out and can no longer sign in.\n\nType the username to confirm:`) === name;
    } else {
        const r = await Swal.fire({
            title: `Delete user "${escapeHtml(name)}"?`,
            html: 'Role: <b>' + escapeHtml(role) + '</b><br>The login is removed from the database, the user is signed out at once and can no longer sign in. ' +
                'Assets and history are kept.<br><br>Type <b>' + escapeHtml(name) + '</b> to confirm.',
            icon: 'warning',
            input: 'text',
            inputPlaceholder: name,
            inputAttributes: { autocapitalize: 'none', autocomplete: 'off', spellcheck: 'false' },
            showCancelButton: true,
            confirmButtonText: '<i class="fa-solid fa-trash-can"></i> Delete user',
            confirmButtonColor: '#b91c1c',
            cancelButtonColor: '#6b7280',
            preConfirm: (v) => {
                if (String(v || '').trim().toLowerCase() !== name.toLowerCase()) {
                    Swal.showValidationMessage('Type the username exactly to confirm');
                    return false;
                }
                return true;
            }
        });
        ok = !!r.isConfirmed;
    }
    if (!ok) return;
    btn.disabled = true;
    try {
        const res = await fetch(API_URL + '/users/' + encodeURIComponent(btn.dataset.id), { method: 'DELETE' });
        if (!res.ok) throw new Error(await apiErrorMessage(res, 'Could not delete the user.'));
        showToast(`User "${name}" deleted from the database.`, 'success');
        fetchLoginUsers();
        if (typeof fetchRoles === 'function') fetchRoles();
    } catch (err) {
        showToast(err.message || 'Could not delete the user.', 'error');
        btn.disabled = false;
    }
}

function pwEl(id) { return document.getElementById(id); }
function pwError(id, message) { const el = pwEl(id); if (el) { el.textContent = message || ''; el.hidden = !message; } }
function openPwModal(id) {
    const modal = pwEl(id);
    modal.style.display = 'flex';
    void modal.offsetWidth;
    modal.style.opacity = '1';
    modal.querySelector('.modal-content').style.transform = 'scale(1)';
}
function closePwModal(id) {
    const modal = pwEl(id);
    if (!modal) return;
    modal.style.opacity = '0';
    modal.querySelector('.modal-content').style.transform = 'scale(0.95)';
    setTimeout(() => { modal.style.display = 'none'; }, 250);
    modal.querySelectorAll('input').forEach(i => { i.value = ''; if (i.dataset.pw) i.type = 'password'; });
}

// ---------- Super Admin: temporary password ----------
const tpState = { userId: null, username: '', busy: false };

window.openTempPassword = function (userId, username) {
    Object.assign(tpState, { userId, username: username || '', busy: false });
    pwEl('tp-username').textContent = username || '';
    pwEl('tp-form').hidden = false;
    pwEl('tp-done').hidden = true;
    pwEl('tp-password').value = suggestTempPassword();
    pwError('tp-error', '');
    openPwModal('temp-password-modal');
    setTimeout(() => pwEl('tp-password').select(), 60);
};
window.closeTempPassword = () => closePwModal('temp-password-modal');

async function copyText(text, btn) {
    try {
        await navigator.clipboard.writeText(text);
    } catch (e) {
        const t = document.createElement('textarea');
        t.value = text; document.body.appendChild(t); t.select();
        try { document.execCommand('copy'); } catch (e2) { /* ignore */ }
        t.remove();
    }
    if (btn) {
        const html = btn.innerHTML;
        btn.innerHTML = '<i class="fa-solid fa-check"></i> Copied';
        setTimeout(() => { btn.innerHTML = html; }, 1400);
    }
}

async function submitTempPassword(e) {
    e.preventDefault();
    if (tpState.busy) return;
    const password = pwEl('tp-password').value.trim();
    const rules = passwordRuleChecks(password, password, tpState.username);
    if (!(rules.len && rules.mix && rules.space && rules.user)) {
        pwError('tp-error', 'Temporary password needs 8+ characters with a letter and a number, no spaces, and not the username.');
        return;
    }
    tpState.busy = true;
    const btn = pwEl('tp-submit');
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Setting…';
    pwError('tp-error', '');
    try {
        const res = await fetch(API_URL + '/users/' + encodeURIComponent(tpState.userId) + '/temp-password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ password })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) { pwError('tp-error', data.message || 'Could not set the temporary password.'); return; }
        pwEl('tp-form').hidden = true;
        pwEl('tp-done').hidden = false;
        pwEl('tp-done-user').textContent = data.username || tpState.username;
        pwEl('tp-done-password').textContent = data.tempPassword || password;
        pwEl('tp-done-expiry').textContent = fmtWhen(data.expiresAt);
        fetchLoginUsers();
    } catch (err) {
        pwError('tp-error', 'Cannot connect to the server.');
    } finally {
        tpState.busy = false;
        btn.disabled = false;
        btn.innerHTML = '<i class="fa-solid fa-user-lock"></i> Set Temporary Password';
    }
}

// ---------- Super Admin: own password (new + confirm) ----------
function opValidate() {
    const rules = passwordRuleChecks(pwEl('op-new').value, pwEl('op-confirm').value, currentUserInfo().username);
    document.querySelectorAll('#op-rules li').forEach(li => li.classList.toggle('ok', !!rules[li.dataset.rule]));
    const ok = Object.values(rules).every(Boolean);
    pwEl('op-submit').disabled = !ok;
    return ok;
}

function openOwnPassword() {
    pwEl('op-username').textContent = currentUserInfo().username || '';
    pwError('op-error', '');
    openPwModal('own-password-modal');
    opValidate();
    setTimeout(() => pwEl('op-new').focus(), 60);
}
window.openOwnPassword = openOwnPassword;
window.closeOwnPassword = () => closePwModal('own-password-modal');

async function submitOwnPassword(e) {
    e.preventDefault();
    if (!opValidate()) return;
    const btn = pwEl('op-submit');
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Saving…';
    pwError('op-error', '');
    try {
        const res = await fetch(API_URL + '/auth/set-own-password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ newPassword: pwEl('op-new').value })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) { pwError('op-error', data.message || 'Could not change the password.'); return; }
        // Fresh session for this browser (the old token stops working on the server)
        if (data.token) localStorage.setItem('token', data.token);
        closePwModal('own-password-modal');
        showToast('Your password has been changed. Use it next time you sign in.', 'success');
        fetchLoginUsers();
    } catch (err) {
        pwError('op-error', 'Cannot connect to the server.');
    } finally {
        btn.innerHTML = '<i class="fa-solid fa-floppy-disk"></i> Save Password';
        opValidate();
    }
}

document.addEventListener('DOMContentLoaded', () => {
    const tpForm = pwEl('tp-form');
    if (!tpForm) return;
    tpForm.addEventListener('submit', submitTempPassword);
    pwEl('tp-regenerate').addEventListener('click', () => { pwEl('tp-password').value = suggestTempPassword(); pwError('tp-error', ''); });
    pwEl('tp-copy').addEventListener('click', (e) => copyText(pwEl('tp-password').value, e.currentTarget));
    pwEl('tp-done-copy').addEventListener('click', (e) => copyText(
        'Username: ' + pwEl('tp-done-user').textContent + '\nTemporary password: ' + pwEl('tp-done-password').textContent +
        '\nSign in and set your new password before ' + pwEl('tp-done-expiry').textContent + '.', e.currentTarget));
    pwEl('tp-password').addEventListener('input', () => pwError('tp-error', ''));
    pwEl('op-form').addEventListener('submit', submitOwnPassword);
    ['op-new', 'op-confirm'].forEach(id => pwEl(id).addEventListener('input', () => { pwError('op-error', ''); opValidate(); }));
    document.querySelectorAll('.op-eye').forEach(btn => btn.addEventListener('click', () => {
        const input = pwEl(btn.dataset.for);
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        btn.innerHTML = show ? '<i class="fa-solid fa-eye-slash"></i>' : '<i class="fa-solid fa-eye"></i>';
        btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    }));
});

// User Management Form Submission
document.addEventListener('DOMContentLoaded', () => {
    const intRegForm = document.getElementById('internal-register-form');
    if (intRegForm) {
        intRegForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const username = document.getElementById('int-reg-username').value.trim();
            const role = document.getElementById('int-reg-role').value;
            const password = document.getElementById('int-reg-password').value;
            const btn = document.getElementById('int-reg-submit');

            // Same rules as the server, so the new user signs in with exactly these details
            if (!/^[a-zA-Z0-9._-]{3,32}$/.test(username)) {
                showToast('Username must be 3–32 characters: letters, numbers, dot, dash or underscore.', 'error');
                return;
            }
            if (!role) {
                showToast('Please select a role.', 'error');
                return;
            }
            const customAccess = role !== 'Super Admin' && !!document.querySelector('input[name="int-reg-mode"][value="custom"]:checked');
            const permissions = customAccess
                ? Array.from(document.querySelectorAll('.reg-perm')).filter(cb => cb.checked).map(cb => cb.value)
                : undefined;
            if (password.length < 6) {
                showToast('Password must be at least 6 characters.', 'error');
                return;
            }

            const btnOriginalHtml = btn.innerHTML;
            btn.disabled = true;
            btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Creating...';

            const token = localStorage.getItem('token');

            try {
                const response = await fetch(API_URL + '/auth/register', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': 'Bearer ' + token
                    },
                    body: JSON.stringify({ username, role, password, customAccess, permissions })
                });

                const data = await response.json().catch(() => ({}));

                if (response.ok) {
                    const created = (data.user && data.user.username) || username.toLowerCase();
                    showToast(`User "${created}" created. Give them this password - at the first sign-in they must set their own (within 7 days).`, 'success');
                    if (typeof fetchLoginUsers === 'function') fetchLoginUsers();
                    closeUserManagementModal();
                    if (typeof fetchRoles === 'function') fetchRoles();
                } else if (response.status === 401) {
                    showToast('Your session has expired. Please sign in again.', 'error');
                } else {
                    showToast(data.message || 'Could not create the user.', 'error');
                }
            } catch (err) {
                showToast('Cannot connect to the server.', 'error');
            } finally {
                btn.disabled = false;
                btn.innerHTML = btnOriginalHtml;
            }
        });
    }
});

function fetchRoles() {
    fetch(API_URL + '/roles')
        .then(res => res.json())
        .then(roles => {
            const tbody = document.getElementById('roles-body');
            tbody.innerHTML = '';
            rolesCache = {};
            window.roleUsersCache = {};
            window.roleNames = roles.map(r => r.name);
            fillRoleSelect();
            roles.forEach(r => {
                rolesCache[r.name] = r.permissions;
                window.roleUsersCache[r.name] = r.assignedUsers || [];
            });

            // Roles and their users are managed by a Super Admin only
            const isSuperAdmin = currentUserRole() === 'Super Admin';
            roles.forEach(role => {
                const count = role.userCount !== undefined ? role.userCount : 0;
                const permsText = role.permissions.includes('*') ? 'Full access' : permNames(role.permissions);
                const tr = document.createElement('tr');
                tr.innerHTML = `
                    <td><strong>${escapeHtml(role.name)}</strong></td>
                    <td><span style="color:var(--text-muted);">${escapeHtml(permsText)}</span></td>
                    <td><span style="background:#f1f5f9; padding:4px 10px; border-radius:12px; font-weight:600; color:#334155; font-size:0.85rem;"><i class="fa-solid fa-users" style="color:#64748b; margin-right:5px;"></i>${isSuperAdmin ? escapeHtml(count) + ' Users' : '-'}</span></td>
                    <td>
                        ${isSuperAdmin ? `<button class="icon-btn action-btn" data-role="${escapeHtml(role.name)}" onclick="editRole(this.dataset.role, this.closest('tr'))"><i class="fa-solid fa-pen-to-square"></i></button>` : ''}
                    </td>
                `;
                tbody.appendChild(tr);
            });
        })
        .catch(err => {
            console.error('Error fetching roles:', err);
            showToast('Failed to load roles from server.', 'error');
        });
}

window.editRole = function (roleName, trElement) {
    currentEditingRole = roleName;
    currentEditingRow = trElement;
    document.getElementById('editing-role-name').innerHTML = '<i class="fa-solid fa-user-shield" style="color: var(--red-primary);"></i> Edit Role: ' + escapeHtml(roleName);

    // Super Admin always has every permission; only its users can be managed here
    const fixedRole = roleName === 'Super Admin';
    const currentPerms = rolesCache[roleName] || [];
    document.querySelectorAll('.perm-checkbox').forEach(cb => {
        cb.checked = fixedRole || currentPerms.includes('*') || currentPerms.includes(cb.value);
        cb.disabled = fixedRole;
    });
    const savePermsBtn = document.getElementById('save-role-perms-btn');
    if (savePermsBtn) savePermsBtn.hidden = fixedRole;
    const nameInput = document.getElementById('role-name-input');
    if (nameInput) { nameInput.value = roleName; nameInput.disabled = fixedRole; }
    ['ra-username', 'ra-password'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
    const addBtn = document.getElementById('ra-add');
    if (addBtn) addBtn.innerHTML = '<i class="fa-solid fa-user-plus"></i> Add User to ' + escapeHtml(roleName);
    const nameGroup = document.getElementById('role-name-group');
    if (nameGroup) nameGroup.hidden = fixedRole;

    const assignedUsers = window.roleUsersCache ? (window.roleUsersCache[roleName] || []) : [];
    const deleteRoleBtn = document.getElementById('delete-role-btn');
    if (deleteRoleBtn) deleteRoleBtn.hidden = fixedRole || assignedUsers.length > 0;
    const usersContainer = document.getElementById('role-users-list');
    if (usersContainer) {
        usersContainer.innerHTML = '';
        if (assignedUsers.length === 0) {
            usersContainer.innerHTML = '<div style="color: #94a3b8; font-size: 0.9rem; font-style: italic;">No users are currently assigned to this role.</div>';
        } else {
            assignedUsers.forEach(u => {
                const isBlocked = u.isBlocked || false;
                const blockBtnHtml = isBlocked
                    ? `<button onclick="toggleUserBlock('${escapeHtml(u._id)}', false)" style="background:#10b981; color:white; border:none; padding:5px 12px; border-radius:6px; font-size:0.8rem; font-weight:600; cursor:pointer; transition:0.2s;"><i class="fa-solid fa-unlock"></i> Unblock</button>`
                    : `<button onclick="toggleUserBlock('${escapeHtml(u._id)}', true)" style="background:#ef4444; color:white; border:none; padding:5px 12px; border-radius:6px; font-size:0.8rem; font-weight:600; cursor:pointer; transition:0.2s;"><i class="fa-solid fa-ban"></i> Block</button>`;

                // Per-user access: same as the role, or this user's own list
                const accessTag = u.customAccess
                    ? `<span class="access-tag custom" title="${escapeHtml((u.permissions || []).length)} permissions of their own">Custom access</span>`
                    : '<span class="access-tag">Same as role</span>';
                const accessBtnHtml = fixedRole ? '' :
                    `<button type="button" class="access-btn" onclick="openUserAccess('${escapeHtml(u._id)}')"><i class="fa-solid fa-user-gear"></i> Access</button>`;
                // Delete this login (not your own)
                const deleteBtnHtml = String(u._id) === String(currentUserInfo().id || '') ? '' :
                    `<button type="button" class="user-del-btn" title="Delete user" data-user="${escapeHtml(u._id)}" data-name="${escapeHtml(u.username)}"
                        onclick="deleteRoleUser(this)"><i class="fa-solid fa-trash-can"></i> Delete</button>`;
                // Move this user to another role
                const roleSelectHtml = `<select class="form-control role-move" title="Change role" aria-label="Role of ${escapeHtml(u.username)}"
                    data-user="${escapeHtml(u._id)}" data-name="${escapeHtml(u.username)}" onchange="changeUserRole(this)">${
                    ['Super Admin'].concat((window.roleNames || []).filter(n => n !== 'Super Admin')).map(n =>
                        `<option value="${escapeHtml(n)}"${n === roleName ? ' selected' : ''}>${escapeHtml(n)}</option>`).join('')}</select>`;
                usersContainer.innerHTML += `
                    <div style="display: flex; align-items: center; justify-content: space-between; padding: 10px 15px; background: ${isBlocked ? '#fff1f2' : '#fff'}; border: 1px solid ${isBlocked ? '#fecdd3' : '#e2e8f0'}; border-radius: 6px; transition: 0.2s;">
                        <div style="display: flex; align-items: center; gap: 10px; opacity: ${isBlocked ? '0.6' : '1'};">
                            <i class="fa-solid fa-user-circle" style="color: #94a3b8; font-size: 1.5rem;"></i>
                            <div>
                                <div style="font-weight: 600; color: #334155; font-size: 0.95rem;">${escapeHtml(u.username || 'User')} ${isBlocked ? '<span style="color:#ef4444; font-size:0.75rem; margin-left:5px;"><i class="fa-solid fa-lock"></i> Blocked</span>' : ''} ${fixedRole ? '' : accessTag}</div>
                            </div>
                        </div>
                        <div style="display:flex; gap:8px; align-items:center;">
                            ${accessBtnHtml}
                            ${blockBtnHtml}
                        </div>
                    </div>
                `;
            });
        }
    }

    const modal = document.getElementById('role-edit-modal');
    if (modal) {
        modal.style.display = 'flex';
        // Force reflow for transition
        void modal.offsetWidth;
        modal.style.opacity = '1';
        const content = modal.querySelector('.modal-content');
        if (content) content.style.transform = 'scale(1)';
    }
}

// ===== One user's own access (Settings > Roles > Edit > Access) =====
const uaState = { user: null, roleName: '' };

function uaSetMode(custom) {
    document.getElementById('ua-mode-custom').checked = custom;
    document.getElementById('ua-mode-role').checked = !custom;
    document.querySelectorAll('.ua-perm').forEach(cb => {
        cb.disabled = !custom || cb.value === 'index.html';
    });
    document.getElementById('ua-perms').classList.toggle('is-locked', !custom);
    document.getElementById('ua-hint').textContent = custom
        ? 'Only ' + (uaState.user ? uaState.user.username : 'this user') + ' gets these permissions. Dashboard is always allowed.'
        : 'Showing the ' + uaState.roleName + ' role permissions (read-only here - edit them on the role).';
}

window.openUserAccess = function (userId) {
    const users = (window.roleUsersCache && window.roleUsersCache[currentEditingRole]) || [];
    const user = users.find(u => String(u._id) === String(userId));
    if (!user) return;
    uaState.user = user;
    uaState.roleName = currentEditingRole;
    document.getElementById('ua-username').textContent = user.username;
    document.getElementById('ua-role').textContent = currentEditingRole;
    document.getElementById('ua-role-name').textContent = currentEditingRole;
    // Ticks start from the user's own list, or from the role when they have none yet
    const rolePerms = rolesCache[currentEditingRole] || [];
    const start = user.customAccess ? (user.permissions || []) : rolePerms;
    document.querySelectorAll('.ua-perm').forEach(cb => {
        cb.checked = cb.value === 'index.html' || start.includes('*') || start.includes(cb.value);
    });
    uaSetMode(!!user.customAccess);
    const modal = document.getElementById('user-access-modal');
    modal.style.display = 'flex';
    void modal.offsetWidth;
    modal.style.opacity = '1';
    modal.querySelector('.modal-content').style.transform = 'scale(1)';
};

window.closeUserAccess = function () {
    const modal = document.getElementById('user-access-modal');
    if (!modal) return;
    modal.style.opacity = '0';
    modal.querySelector('.modal-content').style.transform = 'scale(0.95)';
    setTimeout(() => { modal.style.display = 'none'; }, 250);
};

window.saveUserAccess = async function () {
    if (!uaState.user) return;
    const custom = document.getElementById('ua-mode-custom').checked;
    const permissions = Array.from(document.querySelectorAll('.ua-perm')).filter(cb => cb.checked).map(cb => cb.value);
    const btn = document.getElementById('ua-save');
    btn.disabled = true;
    try {
        const res = await fetch(API_URL + '/users/' + encodeURIComponent(uaState.user._id) + '/access', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(custom ? { customAccess: true, permissions } : { customAccess: false })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) { showToast(data.message || 'Could not save the access.', 'error'); return; }
        // Keep the open role pop-up in step without reloading it
        uaState.user.customAccess = data.customAccess;
        uaState.user.permissions = data.permissions;
        showToast(custom
            ? `Custom access saved for "${uaState.user.username}". It applies from their next page load.`
            : `"${uaState.user.username}" now uses the ${uaState.roleName} role permissions.`, 'success');
        closeUserAccess();
        editRole(uaState.roleName, currentEditingRow);
        fetchRoles();
    } catch (err) {
        showToast('Cannot connect to the server.', 'error');
    } finally {
        btn.disabled = false;
    }
};

document.addEventListener('DOMContentLoaded', () => {
    ['ua-mode-role', 'ua-mode-custom'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.addEventListener('change', () => uaSetMode(document.getElementById('ua-mode-custom').checked));
    });
});

window.cancelRoleEdit = function () {
    const modal = document.getElementById('role-edit-modal');
    if (modal) {
        modal.style.opacity = '0';
        const content = modal.querySelector('.modal-content');
        if (content) content.style.transform = 'scale(0.95)';
        setTimeout(() => {
            modal.style.display = 'none';
        }, 300);
    }
    currentEditingRole = '';
}

window.toggleUserBlock = async function (userId, blockStatus) {
    try {
        const response = await fetch(`${API_URL}/users/${userId}/block`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ isBlocked: blockStatus })
        });
        if (response.ok) {
            showToast(blockStatus ? 'User has been blocked from accessing the system.' : 'User access has been restored.', 'success');
            cancelRoleEdit();
            fetchRoles();
        } else {
            showToast(await apiErrorMessage(response, 'Failed to update user status.'), 'error');
        }
    } catch (e) {
        showToast('Error updating user status.', 'error');
    }
}

window.saveRolePermissions = async function () {
    if (!currentEditingRole) return;

    const newPerms = Array.from(document.querySelectorAll('.perm-checkbox'))
        .filter(cb => cb.checked)
        .map(cb => cb.value);
    const nameInput = document.getElementById('role-name-input');
    const newName = nameInput ? nameInput.value.trim().replace(/\s+/g, ' ') : currentEditingRole;
    if (newName.length < 2) { showToast('Please type a role name (at least 2 characters).', 'error'); return; }

    try {
        const response = await fetch(API_URL + '/roles/' + encodeURIComponent(currentEditingRole), {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ permissions: newPerms, newName })
        });

        if (response.ok) {
            const renamed = newName !== currentEditingRole;
            showToast(renamed ? `Role renamed to "${newName}" and access saved.` : 'Role access saved.', 'success');
            cancelRoleEdit();
            fetchRoles();
            if (typeof fetchLoginUsers === 'function') fetchLoginUsers();
        } else {
            showToast(await apiErrorMessage(response, 'Failed to save permissions.'), 'error');
        }
    } catch (err) {
        console.error('Error updating role:', err);
        showToast('Server error while saving.', 'error');
    }
}

// Short list of what a role may use, e.g. "Dashboard, Reports, Clear All Data"
const PERM_LABELS = {
    'index.html': 'Dashboard', 'assets.html': 'Asset Master', edit_asset: 'Edit', delete_asset: 'Delete',
    'warranty.html': 'Warranty', 'reports.html': 'Reports', 'settings.html': 'Settings',
    clear_data: 'Clear Data (All)', clear_vpel: 'Clear Data (VPEL)', clear_rental: 'Clear Data (Rental)',
    edit_report: 'Edit Report', export_dashboard: 'Export (Dashboard)', export_reports: 'Export (Reports)'
};
function permNames(list) {
    const names = (list || []).map(p => PERM_LABELS[p]).filter(Boolean);
    return names.length ? names.join(', ') : 'Dashboard';
}

// ===== Roles: add / remove, move a user to another role =====
function fillRoleSelect() {
    const select = document.getElementById('int-reg-role');
    if (!select) return;
    const keep = select.value;
    const names = ['Super Admin'].concat((window.roleNames || []).filter(n => n !== 'Super Admin'));
    select.innerHTML = '<option value="" disabled>Select user role</option>' +
        names.map(n => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('');
    select.value = names.includes(keep) ? keep : '';
    syncRegAccess();
}

function syncRegAccess() {
    const select = document.getElementById('int-reg-role');
    const group = document.getElementById('int-reg-access-group');
    if (!select || !group) return;
    const role = select.value;
    group.hidden = !role || role === 'Super Admin';
    const custom = !!document.querySelector('input[name="int-reg-mode"][value="custom"]:checked');
    const rolePerms = rolesCache[role] || ['index.html'];
    const info = document.getElementById('int-reg-role-perms');
    if (info) info.textContent = role ? 'Uses the ' + role + ' role: ' + permNames(rolePerms) + '.' : 'Uses the role\'s permissions.';
    document.querySelectorAll('.reg-perm').forEach(cb => {
        if (!custom) cb.checked = cb.value === 'index.html' || rolePerms.includes('*') || rolePerms.includes(cb.value);
        cb.disabled = !custom || cb.value === 'index.html';
    });
    document.getElementById('int-reg-perms').classList.toggle('is-locked', !custom);
}

document.addEventListener('DOMContentLoaded', () => {
    const roleSelect = document.getElementById('int-reg-role');
    if (roleSelect) roleSelect.addEventListener('change', syncRegAccess);
    document.querySelectorAll('input[name="int-reg-mode"]').forEach(r => r.addEventListener('change', syncRegAccess));
});

function showModal(id) {
    const modal = document.getElementById(id);
    if (!modal) return;
    modal.style.display = 'flex';
    void modal.offsetWidth;
    modal.style.opacity = '1';
    const content = modal.querySelector('.modal-content');
    if (content) content.style.transform = 'scale(1)';
}

function hideModal(id) {
    const modal = document.getElementById(id);
    if (!modal) return;
    modal.style.opacity = '0';
    const content = modal.querySelector('.modal-content');
    if (content) content.style.transform = 'scale(0.95)';
    setTimeout(() => { modal.style.display = 'none'; }, 250);
}

window.openNewRole = function () {
    document.getElementById('new-role-name').value = '';
    document.querySelectorAll('.new-role-perm').forEach(cb => { cb.checked = cb.value === 'index.html'; });
    showModal('new-role-modal');
    setTimeout(() => document.getElementById('new-role-name').focus(), 120);
};
window.closeNewRole = () => hideModal('new-role-modal');

window.saveNewRole = async function () {
    const name = document.getElementById('new-role-name').value.trim().replace(/\s+/g, ' ');
    if (!/^[A-Za-z0-9][A-Za-z0-9 &._-]{1,31}$/.test(name)) {
        showToast('Role name: 2–32 characters (letters, numbers, space, & . _ -).', 'error');
        return;
    }
    const permissions = Array.from(document.querySelectorAll('.new-role-perm')).filter(cb => cb.checked).map(cb => cb.value);
    const btn = document.getElementById('new-role-save');
    btn.disabled = true;
    try {
        const res = await fetch(API_URL + '/roles', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name, permissions })
        });
        if (!res.ok) { showToast(await apiErrorMessage(res, 'Could not create the role.'), 'error'); return; }
        showToast(`Role "${name}" created. Add users to it with "Add User".`, 'success');
        closeNewRole();
        fetchRoles();
    } catch (err) {
        showToast('Cannot connect to the server.', 'error');
    } finally {
        btn.disabled = false;
    }
};

window.deleteRole = async function () {
    const name = currentEditingRole;
    if (!name || name === 'Super Admin') return;
    const ok = await Swal.fire({
        title: `Remove the "${name}" role?`,
        text: 'No user has this role any more. This cannot be undone.',
        icon: 'warning', showCancelButton: true,
        confirmButtonColor: '#b91c1c', confirmButtonText: 'Yes, remove it'
    });
    if (!ok.isConfirmed) return;
    try {
        const res = await fetch(API_URL + '/roles/' + encodeURIComponent(name), { method: 'DELETE' });
        if (!res.ok) { showToast(await apiErrorMessage(res, 'Could not remove the role.'), 'error'); return; }
        showToast(`Role "${name}" removed.`, 'success');
        cancelRoleEdit();
        fetchRoles();
    } catch (err) {
        showToast('Cannot connect to the server.', 'error');
    }
};

// Role pop-up: "Add User" creates a login with this role (same rules as Settings -> Add User)
window.addUserToRole = async function () {
    const role = currentEditingRole;
    const userInput = document.getElementById('ra-username');
    const passInput = document.getElementById('ra-password');
    const username = userInput.value.trim();
    const password = passInput.value;
    if (!role) return;
    if (!/^[a-zA-Z0-9._-]{3,32}$/.test(username)) {
        showToast('Username must be 3–32 characters: letters, numbers, dot, dash or underscore.', 'error');
        userInput.focus();
        return;
    }
    if (password.length < 6) {
        showToast('Password must be at least 6 characters.', 'error');
        passInput.focus();
        return;
    }
    const btn = document.getElementById('ra-add');
    btn.disabled = true;
    try {
        const res = await fetch(API_URL + '/auth/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password, role })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) { showToast(data.message || 'Could not create the user.', 'error'); return; }
        const created = (data.user && data.user.username) || username.toLowerCase();
        showToast(`User "${created}" added to ${role}. Give them this password - at the first sign-in they must set their own.`, 'success');
        userInput.value = '';
        passInput.value = '';
        // Re-open the pop-up with the new user in the list
        const list = await (await fetch(API_URL + '/roles?_t=' + Date.now())).json();
        list.forEach(r => { rolesCache[r.name] = r.permissions; window.roleUsersCache[r.name] = r.assignedUsers || []; });
        editRole(role, currentEditingRow);
        fetchRoles();
        if (typeof fetchLoginUsers === 'function') fetchLoginUsers();
    } catch (err) {
        showToast('Cannot connect to the server.', 'error');
    } finally {
        btn.disabled = false;
    }
};

// Role pop-up: delete a user's login (server refuses your own account and the last Super Admin)
window.deleteRoleUser = async function (btn) {
    const name = btn.dataset.name;
    const ok = typeof Swal === 'undefined'
        ? window.confirm(`Delete the user "${name}"? They are signed out and can no longer sign in.`)
        : (await Swal.fire({
            title: `Delete user "${name}"?`,
            text: 'The login is removed, they are signed out at once and can no longer sign in. Assets and history are kept.',
            icon: 'warning', showCancelButton: true,
            confirmButtonColor: '#b91c1c', cancelButtonColor: '#6b7280', confirmButtonText: 'Yes, delete user'
        })).isConfirmed;
    if (!ok) return;
    const role = currentEditingRole;
    btn.disabled = true;
    try {
        const res = await fetch(API_URL + '/users/' + encodeURIComponent(btn.dataset.user), { method: 'DELETE' });
        if (!res.ok) { showToast(await apiErrorMessage(res, 'Could not delete the user.'), 'error'); btn.disabled = false; return; }
        showToast(`User "${name}" deleted.`, 'success');
        const list = await (await fetch(API_URL + '/roles?_t=' + Date.now())).json();
        list.forEach(r => { rolesCache[r.name] = r.permissions; window.roleUsersCache[r.name] = r.assignedUsers || []; });
        editRole(role, currentEditingRow);
        fetchRoles();
        if (typeof fetchLoginUsers === 'function') fetchLoginUsers();
    } catch (err) {
        showToast('Cannot connect to the server.', 'error');
        btn.disabled = false;
    }
};

window.changeUserRole = async function (select) {
    const from = currentEditingRole;
    const role = select.value;
    const username = select.dataset.name;
    try {
        const res = await fetch(API_URL + '/users/' + encodeURIComponent(select.dataset.user) + '/role', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ role })
        });
        if (!res.ok) {
            showToast(await apiErrorMessage(res, 'Could not change the role.'), 'error');
            select.value = from;
            return;
        }
        showToast(`"${username}" is now ${role}. It applies from their next page load.`, 'success');
        cancelRoleEdit();
        fetchRoles();
        if (typeof fetchLoginUsers === 'function') fetchLoginUsers();
    } catch (err) {
        showToast('Cannot connect to the server.', 'error');
        select.value = from;
    }
};

// =======================================================
// CLEAR ALL DATA (server: routes/data.js). Every clear asks the user to type DELETE.
//  - Reports "Clear All Data": assets of the open tab (All / VPEL / Rental) - Super Admin
//    or "Clear All Data" access
//  - Settings: assets, Login History, Work History or everything - Super Admin
// Logins, roles and passwords are never deleted.
// =======================================================
async function confirmTypedDelete(title, html) {
    if (typeof Swal === 'undefined') {
        return window.prompt(title + '\n\nType DELETE to confirm:') === 'DELETE';
    }
    const r = await Swal.fire({
        title,
        html,
        icon: 'warning',
        input: 'text',
        inputPlaceholder: 'Type DELETE',
        inputAttributes: { autocapitalize: 'characters', autocomplete: 'off', spellcheck: 'false' },
        showCancelButton: true,
        confirmButtonText: '<i class="fa-solid fa-trash-can"></i> Delete permanently',
        confirmButtonColor: '#b91c1c',
        cancelButtonColor: '#6b7280',
        focusCancel: false,
        preConfirm: (v) => {
            if (String(v || '').trim() !== 'DELETE') {
                Swal.showValidationMessage('Type DELETE (capital letters) to confirm');
                return false;
            }
            return true;
        }
    });
    return !!r.isConfirmed;
}

const CLEAR_TEXT = {
    assets: ['Clear the asset register?', 'Every asset (VPEL and Rental) is deleted from the database. Export Excel first if you need a copy.'],
    logins: ['Clear Login History?', 'All sign-in records and failed attempts are deleted. People signed in right now stay signed in.'],
    work: ['Clear Work History?', 'Every record of who added, edited, deleted or exported is deleted. The clear itself stays recorded.'],
    all: ['Clear ALL data?', 'All assets, Login History and Work History are deleted. Logins, roles and passwords are kept.']
};

async function runClear(scope, ownership) {
    try {
        const res = await fetch(API_URL + '/data/clear', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ scope, confirm: 'DELETE', ownership: ownership || 'All' })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) { showToast(data.message || 'Could not clear the data.', 'error'); return false; }
        showToast(data.message + (data.backup ? ' A backup was saved on the server.' : ''), 'success');
        // Refresh whatever is on screen
        if ((scope === 'assets' || scope === 'all')) {
            if (typeof fetchReportsData === 'function' && currentRoute() === '#reports') fetchReportsData();
            if (typeof fetchDashboardStats === 'function') fetchDashboardStats();
        }
        if ((scope === 'logins' || scope === 'all') && typeof loadLoginHistory === 'function' && auditUi.tab === 'logins') { loadLoginStats(); loadLoginHistory(); }
        if ((scope === 'work' || scope === 'all') && typeof loadWorkHistory === 'function' && auditUi.tab === 'work') loadWorkHistory();
        return true;
    } catch (err) {
        showToast('Cannot connect to the server.', 'error');
        return false;
    }
}

window.clearData = async function (scope) {
    const [title, text] = CLEAR_TEXT[scope] || CLEAR_TEXT.all;
    if (!(await confirmTypedDelete(title, escapeHtml(text) + '<br><br><b>This cannot be undone.</b>'))) return;
    await runClear(scope, 'All');
};

// Export buttons follow the access: "Export Excel - Dashboard" (card pop-ups) and
// "Export Excel - Reports" (Excel + PDF in Reports). The server checks the same.
function canExport(where) {
    const perms = window.userPermissions || [];
    return perms.includes('*') || perms.includes(where === 'dashboard' ? 'export_dashboard' : 'export_reports');
}
function syncExportButtons() {
    const show = (id, ok) => { const el = document.getElementById(id); if (el) el.hidden = !ok; };
    show('reports-export-excel', canExport('reports'));
    show('reports-export-pdf', canExport('reports'));
    show('kpi-export-btn', canExport('dashboard'));
}

// Which parts of the asset register this user may clear: All, VPEL, Rental
function clearScopes() {
    const perms = window.userPermissions || [];
    if (perms.includes('*') || perms.includes('clear_data')) return ['All', 'VPEL', 'Rental'];
    return [perms.includes('clear_vpel') ? 'VPEL' : '', perms.includes('clear_rental') ? 'Rental' : ''].filter(Boolean);
}

// Reports: pick All / VPEL / Rental (starts on the open tab), then type DELETE
window.clearAssetData = async function () {
    const scopes = clearScopes();
    if (!scopes.length) { showToast("You don't have Clear Data access.", 'error'); return; }
    const open = window.currentOwnershipFilter || 'All';
    const start = scopes.includes(open) ? open : scopes[0];
    const label = { All: 'All assets (VPEL + Rental)', VPEL: 'VPEL assets only', Rental: 'Rental assets only' };
    const options = scopes.map(o => `<option value="${o}"${o === start ? ' selected' : ''}>${label[o]}</option>`).join('');
    let scope = start;
    if (typeof Swal === 'undefined') {
        if (window.prompt('Clear ' + label[scope] + '?\n\nType DELETE to confirm:') !== 'DELETE') return;
    } else {
        const r = await Swal.fire({
            title: 'Clear Data',
            html: '<label for="clear-scope" style="display:block;text-align:left;font-weight:600;margin:0 0 6px;">What to delete</label>' +
                `<select id="clear-scope" class="swal2-select" style="display:block;width:100%;margin:0 0 14px;">${options}</select>` +
                '<p style="margin:0 0 10px;">Export Excel first if you need a copy. <b>This cannot be undone.</b></p>' +
                '<input id="clear-confirm" class="swal2-input" placeholder="Type DELETE" autocomplete="off" spellcheck="false" style="width:100%;margin:0;">',
            icon: 'warning',
            showCancelButton: true,
            confirmButtonText: '<i class="fa-solid fa-trash-can"></i> Delete permanently',
            confirmButtonColor: '#b91c1c',
            cancelButtonColor: '#6b7280',
            preConfirm: () => {
                if (document.getElementById('clear-confirm').value.trim() !== 'DELETE') {
                    Swal.showValidationMessage('Type DELETE (capital letters) to confirm');
                    return false;
                }
                return document.getElementById('clear-scope').value;
            }
        });
        if (!r.isConfirmed) return;
        scope = r.value;
    }
    await runClear('assets', scope);
};

// =======================================================
// REPORTS: Edit button for users with only "Edit Report" access -> a small pop-up where
// only the Remark can be changed (Edit Asset users get the full Edit pop-up instead).
// Server: PATCH /api/assets/:id/remark; a change by a manager / user goes to the admin's Notifications.
// =======================================================
const remarkEdit = { id: null, old: '' };

function findReportRow(id) {
    return (reportsState && Array.isArray(reportsState.items) ? reportsState.items : []).find(a => String(a._id) === String(id));
}

window.openRemarkEdit = function (id) {
    const row = findReportRow(id) || {};
    remarkEdit.id = id;
    remarkEdit.old = row.remark || '';
    document.getElementById('re-tag').textContent = row.assetTagNumber || '—';
    document.getElementById('re-info').textContent = [row.deviceType, row.make, row.assignedToName].filter(Boolean).join(' · ');
    const input = document.getElementById('re-remark');
    input.value = remarkEdit.old;
    document.getElementById('re-note').hidden = currentUserRole() === 'Super Admin';
    showModal('remark-modal');
    setTimeout(() => { input.focus(); input.select(); }, 120);
};

window.closeRemarkEdit = () => hideModal('remark-modal');

window.saveRemarkEdit = async function () {
    if (!remarkEdit.id) return;
    const value = document.getElementById('re-remark').value.trim();
    if (value === remarkEdit.old.trim()) { closeRemarkEdit(); return; }
    const btn = document.getElementById('re-save');
    btn.disabled = true;
    try {
        const res = await fetch(API_URL + '/assets/' + encodeURIComponent(remarkEdit.id) + '/remark', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ remark: value })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.message || 'Could not save the remark.');
        const row = findReportRow(remarkEdit.id);
        if (row) row.remark = data.remark;
        closeRemarkEdit();
        showToast(currentUserRole() === 'Super Admin' ? 'Remark saved.' : 'Remark saved. The admin has been notified.', 'success');
        if (typeof fetchReportsData === 'function') fetchReportsData();
    } catch (err) {
        showToast(err.message || 'Could not save the remark.', 'error');
    } finally {
        btn.disabled = false;
    }
};

document.addEventListener('DOMContentLoaded', () => {
    const input = document.getElementById('re-remark');
    if (input) input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveRemarkEdit(); }
        if (e.key === 'Escape') closeRemarkEdit();
    });
});

// =======================================================
// NOTIFICATIONS (top menu, Super Admin only) - server: routes/notifications.js
// When a manager / user (not a Super Admin) changes an asset's Remark, the server writes a
// message. The menu badge shows how many this admin has not read yet; it checks every 30 s
// and a new message also pops up as a toast. Each admin has their own read / unread.
// =======================================================
const NOTIF_POLL_MS = 30 * 1000;
const notifUi = { filter: 'all', page: 1, items: [], unread: 0, wired: false, timer: null, lastSeenId: null };

function notifTime(d) {
    const t = new Date(d);
    if (isNaN(t)) return '';
    const mins = Math.round((Date.now() - t.getTime()) / 60000);
    const ago = mins < 1 ? 'just now' : mins < 60 ? mins + ' min ago' : mins < 1440 ? Math.round(mins / 60) + ' h ago' : Math.round(mins / 1440) + ' d ago';
    return t.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' · ' + ago;
}

function paintNotifBadge(n) {
    notifUi.unread = n;
    const badge = document.getElementById('notif-badge');
    if (badge) {
        badge.textContent = n > 99 ? '99+' : String(n);
        badge.hidden = !n;
    }
    const link = document.querySelector('.nav-links a[href="#notifications"]');
    if (link) link.title = n ? n + ' unread notification' + (n === 1 ? '' : 's') : 'Notifications';
}

async function refreshNotifBadge() {
    if (currentUserRole() !== 'Super Admin' || document.hidden) return;
    try {
        const res = await fetch(API_URL + '/notifications/count', { cache: 'no-store' });
        if (!res.ok) return;
        const d = await res.json();
        const latestId = d.latest ? String(d.latest._id) : null;
        // A new message since the last check -> short pop-up (not on the first check after load)
        if (notifUi.lastSeenId !== null && latestId && latestId !== notifUi.lastSeenId && d.unread > notifUi.unread) {
            const l = d.latest;
            showToast(`🔔 ${l.byUsername || 'A user'} changed the remark on ${l.assetTag || 'an asset'}`, 'info');
            if (currentRoute() === '#notifications') loadNotifications(true);
        }
        notifUi.lastSeenId = latestId || '';
        paintNotifBadge(d.unread || 0);
    } catch (e) { /* offline: keep the old badge */ }
}

function startNotifications() {
    if (notifUi.timer || currentUserRole() !== 'Super Admin') return;
    refreshNotifBadge();
    notifUi.timer = setInterval(refreshNotifBadge, NOTIF_POLL_MS);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshNotifBadge(); });
}

function notifRow(n) {
    const who = escapeHtml(n.byUsername || 'Unknown user');
    const role = n.byRole ? ' <span class="nt-role">' + escapeHtml(n.byRole) + '</span>' : '';
    const tag = escapeHtml(n.assetTag || '—');
    const val = (v) => v ? '<q>' + escapeHtml(v) + '</q>' : '<em>empty</em>';
    return '<li class="nt-item' + (n.read ? '' : ' is-unread') + '" data-id="' + escapeHtml(n._id) + '">' +
        '<span class="nt-ico"><i class="fa-solid fa-comment-dots"></i></span>' +
        '<div class="nt-body">' +
            '<div class="nt-title"><b>' + who + '</b>' + role + ' changed the remark on <b class="nt-tag">' + tag + '</b></div>' +
            (n.assetInfo ? '<div class="nt-info">' + escapeHtml(n.assetInfo) + '</div>' : '') +
            '<div class="nt-change"><span class="nt-old">' + val(n.oldValue) + '</span><i class="fa-solid fa-arrow-right"></i><span class="nt-new">' + val(n.newValue) + '</span></div>' +
            '<div class="nt-time"><i class="fa-regular fa-clock"></i> ' + escapeHtml(notifTime(n.at)) + '</div>' +
        '</div>' +
        '<div class="nt-actions">' +
            (n.read ? '' : '<button type="button" class="secondary-btn btn-sm" data-act="read" title="Mark as read"><i class="fa-solid fa-check"></i> Read</button>') +
            (n.asset ? '<button type="button" class="secondary-btn btn-sm" data-act="open" title="Open the asset"><i class="fa-solid fa-pen"></i> Open</button>' : '') +
            '<button type="button" class="icon-action danger" data-act="delete" title="Remove"><i class="fa-solid fa-xmark"></i></button>' +
        '</div></li>';
}

async function loadNotifications(reset) {
    if (currentUserRole() !== 'Super Admin') return;
    wireNotifications();
    if (reset) { notifUi.page = 1; notifUi.items = []; }
    const list = document.getElementById('nt-list');
    if (reset && list) list.innerHTML = '<li class="nt-empty"><i class="fa-solid fa-spinner fa-spin"></i> Loading…</li>';
    try {
        const res = await fetch(API_URL + '/notifications?filter=' + notifUi.filter + '&page=' + notifUi.page + '&limit=30', { cache: 'no-store' });
        if (!res.ok) throw new Error(await apiErrorMessage(res, 'Could not load notifications.'));
        const d = await res.json();
        notifUi.items = notifUi.items.concat(d.items || []);
        document.getElementById('nt-n-unread').textContent = d.unread || 0;
        if (notifUi.filter === 'all') document.getElementById('nt-n-all').textContent = d.total || 0;
        paintNotifBadge(d.unread || 0);
        list.innerHTML = notifUi.items.length ? notifUi.items.map(notifRow).join('')
            : '<li class="nt-empty"><i class="fa-regular fa-bell-slash"></i><br>' +
              (notifUi.filter === 'unread' ? 'No unread notifications.' : 'No notifications yet. When a manager changes a remark, it shows here.') + '</li>';
        document.getElementById('nt-more').hidden = d.page >= d.pages;
    } catch (err) {
        if (list) list.innerHTML = '<li class="nt-empty">' + escapeHtml(err.message || 'Could not load notifications.') + '</li>';
    }
}

async function markNotifications(body) {
    const res = await fetch(API_URL + '/notifications/read', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    if (!res.ok) throw new Error(await apiErrorMessage(res, 'Could not mark as read.'));
}

function wireNotifications() {
    if (notifUi.wired) return;
    notifUi.wired = true;
    document.querySelectorAll('.nt-chip').forEach(b => b.addEventListener('click', () => {
        notifUi.filter = b.dataset.filter;
        document.querySelectorAll('.nt-chip').forEach(x => {
            x.classList.toggle('is-active', x === b);
            x.setAttribute('aria-selected', x === b ? 'true' : 'false');
        });
        loadNotifications(true);
    }));
    document.getElementById('nt-refresh').addEventListener('click', () => loadNotifications(true));
    document.getElementById('nt-more-btn').addEventListener('click', () => { notifUi.page += 1; loadNotifications(false); });
    document.getElementById('nt-read-all').addEventListener('click', async () => {
        try { await markNotifications({ all: true }); showToast('All notifications marked as read.'); loadNotifications(true); }
        catch (err) { showToast(err.message, 'error'); }
    });
    document.getElementById('nt-clear').addEventListener('click', async () => {
        const ok = typeof Swal === 'undefined'
            ? window.confirm('Clear all notifications? This cannot be undone.')
            : (await Swal.fire({ title: 'Clear all notifications?', text: 'Every message is removed for all admins. This cannot be undone.',
                icon: 'warning', showCancelButton: true, confirmButtonColor: '#b91c1c', confirmButtonText: 'Yes, clear all' })).isConfirmed;
        if (!ok) return;
        const res = await fetch(API_URL + '/notifications', { method: 'DELETE' });
        if (!res.ok) { showToast(await apiErrorMessage(res, 'Could not clear.'), 'error'); return; }
        showToast('All notifications cleared.');
        loadNotifications(true);
    });
    document.getElementById('nt-list').addEventListener('click', async (e) => {
        const btn = e.target.closest('button[data-act]');
        const li = e.target.closest('.nt-item');
        if (!btn || !li) return;
        const id = li.dataset.id;
        const item = notifUi.items.find(n => String(n._id) === id);
        try {
            if (btn.dataset.act === 'read') {
                await markNotifications({ ids: [id] });
                if (item) item.read = true;
                li.outerHTML = notifRow(item);
                paintNotifBadge(Math.max(notifUi.unread - 1, 0));
                document.getElementById('nt-n-unread').textContent = notifUi.unread;
            } else if (btn.dataset.act === 'open' && item && item.asset) {
                if (!item.read) { markNotifications({ ids: [id] }).then(() => { item.read = true; refreshNotifBadge(); }).catch(() => {}); }
                if (typeof openEditModal === 'function') openEditModal(item.asset);
            } else if (btn.dataset.act === 'delete') {
                const res = await fetch(API_URL + '/notifications/' + encodeURIComponent(id), { method: 'DELETE' });
                if (!res.ok) throw new Error(await apiErrorMessage(res, 'Could not remove.'));
                loadNotifications(true);
            }
        } catch (err) {
            showToast(err.message || 'Something went wrong.', 'error');
        }
    });
}

document.addEventListener('DOMContentLoaded', () => {
    let token = null;
    try { token = localStorage.getItem('token'); } catch (e) { /* storage blocked */ }
    if (token && document.getElementById('notif-badge')) startNotifications();
});

// ==========================================
// KPI MODAL LOGIC
// ==========================================

// Data is fetched once when a card opens; day/month/year/device/search then
// filter that cached list instantly (and match the numbers on the cards).
const KPI_FILTER_IDS = ['kpi-filter-day', 'kpi-filter-month', 'kpi-filter-year', 'kpi-filter-device', 'kpi-filter-search', 'kpi-filter-rent'];
const KPI_ASSET_CATEGORIES = {
    'Total': () => true,
    'In Use': a => a.status === 'In Use',
    'In Stock': a => a.status === 'In Stock',
    'Desktops': a => DEVICE_TYPE_ALIASES['Desktop'].includes(kpiType(a)),
    'Software': a => DEVICE_TYPE_ALIASES['Software'].includes(kpiType(a)),
    'Monitors': a => DEVICE_TYPE_ALIASES['Monitor'].includes(kpiType(a)),
    'Printers': a => DEVICE_TYPE_ALIASES['Printer'].includes(kpiType(a)),
    'Networking': a => DEVICE_TYPE_ALIASES['Networking Device'].includes(kpiType(a))
};
// Device type filter only makes sense where a card mixes several types
const KPI_DEVICE_FILTER_CATEGORIES = ['Total', 'In Use', 'In Stock'];
const KPI_TITLES = {
    'Total': 'Total IT Assets', 'In Use': 'Assets In Use', 'In Stock': 'Assets In Stock',
    'Desktops': 'Total Desktops', 'Software': 'Software Licenses', 'Monitors': 'Total Monitors',
    'Printers': 'Total Printers', 'Networking': 'Networking Devices'
};
const KPI_SEARCH_FIELDS = { assets: REPORTS_SEARCH_FIELDS };

const kpiState = { category: null, rows: [], requestId: 0, page: 1, total: 0, pages: 1, scopeTotal: null, loadedOnce: false,
    sort: '', rental: null };

// The Rental tab's card pop-ups get the Rental Charges column (type a price, it saves itself)
const kpiIsRental = () => window.currentOwnershipFilter === 'Rental';

// Device Type filter in a card pop-up: only the Add Asset types (DEVICE_TYPE_LIST), each with
// how many of this card's assets it holds - "Laptop (24)". No other types are listed.
function kpiDeviceOptions(facetTypes) {
    const counts = new Map();
    (facetTypes || []).forEach(t => counts.set(String(t.value || '').trim().toLowerCase(), Number(t.count) || 0));
    // Rental tab: no Software / Networking Device option (VPEL only)
    return DEVICE_TYPE_LIST.filter(label => !kpiIsRental() || !VPEL_ONLY_DEVICE_TYPES.includes(label)).map(label => {
        const key = label.toLowerCase();
        return { value: key, label: label + ' (' + fmtListCount(counts.get(key) || 0) + ')' };
    });
}

function kpiType(asset) {
    return (asset.deviceType || '').trim().toLowerCase();
}

function kpiRowDate(row) {
    return reportsDate(row);
}

function kpiFmtDate(value) {
    const d = reportsValidDate(value);
    return d ? d.toLocaleDateString() : '-';
}

function kpiPermission(name) {
    const perms = window.userPermissions || [];
    return perms.includes('*') || perms.includes(name);
}

// KPI pop-up: one page at a time from the server. The card's category, day/month/year,
// device type and search all go to /assets as filters.
window.openKpiModal = async function (category) {
    if ((category === 'Networking' || category === 'Software') && window.currentOwnershipFilter === 'Rental') {
        showToast((category === 'Software' ? 'Software licenses' : 'Networking devices')
            + ' are VPEL only — switch to the All or VPEL tab to see them.', 'info');
        return;
    }
    const reopening = kpiState.category === category;
    kpiState.category = category;
    window.currentKpiCategory = category;
    bindKpiControls();

    const modal = document.getElementById('kpi-modal');
    const tbody = document.getElementById('kpi-modal-body');
    const countEl = document.getElementById('kpi-count');
    const scopeName = window.currentOwnershipFilter && window.currentOwnershipFilter !== 'All' ? ' — ' + window.currentOwnershipFilter : '';
    document.getElementById('kpi-modal-title').innerText = (KPI_TITLES[category] || (category + ' Assets')) + scopeName;
    if (!reopening) kpiState.sort = '';
    kpiState.rental = null;

    // Rental Charges box at the top: Rental tab only
    const rentWrap = document.getElementById('kpi-filter-rent-wrap');
    if (rentWrap) {
        rentWrap.hidden = !kpiIsRental();
        if (rentWrap.hidden) document.getElementById('kpi-filter-rent').value = '';
    }

    const deviceFilter = document.getElementById('kpi-filter-device');
    if (deviceFilter) {
        const showDevice = KPI_DEVICE_FILTER_CATEGORIES.includes(category);
        deviceFilter.hidden = !showDevice;
        if (!showDevice) deviceFilter.value = '';
    }

    renderKpiHead();
    if (!reopening) kpiState.page = 1; // reopening after an edit/delete keeps the page
    if (!reopening || !kpiState.rows.length) {
        kpiState.rows = [];
        tbody.innerHTML = '<tr><td colspan="14" class="inventory-empty"><i class="fa-solid fa-spinner fa-spin"></i> Loading data…</td></tr>';
    }
    if (countEl) countEl.textContent = 'Loading…';

    if (modal.style.display !== 'flex') {
        modal.style.display = 'flex';
        void modal.offsetWidth; // reflow so the open transition runs
        modal.style.opacity = '1';
        modal.querySelector('.modal-content').style.transform = 'scale(1)';
    }

    // Device options and the card's total come from the server, for the whole card - not one page
    const facets = fetchAssetFacets({ category }).then(f => {
        if (kpiState.category !== category) return;
        kpiState.scopeTotal = f.total;
        if (deviceFilter && !deviceFilter.hidden) {
            const before = deviceFilter.value;
            setSelectOptions(deviceFilter, 'All Device Types', kpiDeviceOptions(f.deviceTypes));
            if (deviceFilter.value !== before) renderKpiRows();
        }
    }).catch(err => console.error('KPI filter options:', err));
    await Promise.all([facets, loadKpiPage()]);
    if (kpiState.category === category && kpiState.loadedOnce) drawKpiCount();
};

function renderKpiHead() {
    const thead = document.getElementById('kpi-modal-thead');
    const category = kpiState.category;
    const isSoftware = category === 'Software';
    const rental = kpiIsRental();
    const cols = ['Asset Tag', isSoftware ? 'Software License Key' : 'Serial/Key']
        .concat(isSoftware ? [] : ['Device Type'])
        .concat([isSoftware ? 'Software Name' : 'Make & Model', 'Assign Date', rental ? 'Out Date' : 'Valid Date', 'Remark', 'Status', 'Employee Name', 'Emp ID', 'Manager Name'])
        .concat(rental ? ['Rental Charges'] : [])
        .concat(['Actions']);
    const sortIcon = kpiState.sort === 'rentalCharges' ? 'fa-arrow-up-short-wide'
        : kpiState.sort === '-rentalCharges' ? 'fa-arrow-down-wide-short' : 'fa-sort';
    const sortTip = kpiState.sort === 'rentalCharges' ? 'Sorted low to high — click for high to low'
        : kpiState.sort === '-rentalCharges' ? 'Sorted high to low — click to clear' : 'Click to sort by Rental Charges';
    thead.innerHTML = '<tr>' + cols.map(c => {
        if (c === 'Actions') return '<th style="text-align:center;">Actions</th>';
        if (c === 'Rental Charges') {
            return '<th class="rent-col"><button type="button" class="th-sort' + (kpiState.sort ? ' active' : '') +
                '" onclick="toggleKpiRentSort()" title="' + sortTip + '">Rental Charges (₹) <i class="fa-solid ' + sortIcon + '"></i></button></th>';
        }
        return '<th>' + c + '</th>';
    }).join('') + '</tr>';
    return cols.length;
}

function kpiFilterParams() {
    const val = id => document.getElementById(id)?.value || '';
    const deviceEl = document.getElementById('kpi-filter-device');
    return {
        category: kpiState.category,
        day: val('kpi-filter-day'),
        month: val('kpi-filter-month'),
        year: val('kpi-filter-year'),
        device: deviceEl && !deviceEl.hidden ? deviceEl.value : '',
        q: val('kpi-filter-search').trim(),
        rent: kpiRentFilterValue()
    };
}

// Price typed in the Rental Charges box at the top -> "1500" (shortlists assets at that price).
// Blank or not a price -> no price filter.
function kpiRentFilterValue() {
    const el = document.getElementById('kpi-filter-rent');
    if (!el || !kpiIsRental()) return '';
    const amount = parseRentalChargesInput(el.value);
    const wrap = el.closest('.rent-input-wrap');
    if (wrap) wrap.classList.toggle('is-error', amount === undefined && el.value.trim() !== '');
    return typeof amount === 'number' ? String(amount) : '';
}

// Paging request = the filters + Rental Charges sort and total on the Rental tab
function kpiPageParams() {
    const params = kpiFilterParams();
    if (kpiIsRental()) {
        params.rentalTotal = '1';
        if (kpiState.sort) params.sort = kpiState.sort;
    }
    return params;
}

window.toggleKpiRentSort = function () {
    kpiState.sort = kpiState.sort === '' ? 'rentalCharges' : kpiState.sort === 'rentalCharges' ? '-rentalCharges' : '';
    renderKpiHead();
    renderKpiRows();
};

function kpiHasFilters() {
    const p = kpiFilterParams();
    return !!(p.day || p.month || p.year || p.device || p.q || p.rent);
}

function drawKpiCount() {
    const countEl = document.getElementById('kpi-count');
    if (!countEl) return;
    const total = kpiState.total;
    let html = !kpiHasFilters() || kpiState.scopeTotal == null
        ? '<strong>' + fmtListCount(total) + '</strong> records'
        : '<strong>' + fmtListCount(total) + '</strong> of ' + fmtListCount(kpiState.scopeTotal) + ' records';
    // Rental tab: what these records cost, and how many still have no price typed in
    if (kpiIsRental() && kpiState.rental) {
        const missing = Math.max(total - kpiState.rental.priced, 0);
        html += ' <span class="rent-total" title="Sum of Rental Charges for every record in this list (all pages)">' +
            '<i class="fa-solid fa-indian-rupee-sign"></i> Total <strong>' + fmtRupees(kpiState.rental.sum) + '</strong>' +
            (missing ? ' · <span class="rent-missing">' + fmtListCount(missing) + ' without price</span>' : '') + '</span>';
    }
    countEl.innerHTML = html;
}

// Any filter or search change: back to page 1
function renderKpiRows() {
    if (!kpiState.category) return;
    kpiState.page = 1;
    loadKpiPage();
}

async function loadKpiPage() {
    const category = kpiState.category;
    if (!category) return;
    const tbody = document.getElementById('kpi-modal-body');
    const countEl = document.getElementById('kpi-count');
    const colCount = document.querySelectorAll('#kpi-modal-thead th').length || 14;
    const requestId = ++kpiState.requestId;
    if (countEl) countEl.textContent = 'Loading…';
    tbody.style.opacity = '0.55';

    try {
        const result = await fetchAssetPage(kpiPageParams(), kpiState.page);
        if (requestId !== kpiState.requestId) return; // a newer card/filter/page superseded this load
        Object.assign(kpiState, { page: result.page, total: result.total, pages: result.pages, rows: result.items, loadedOnce: true,
            rental: result.rentalCharges || null });
        drawKpiCount();
        renderListPager('kpi-pager', tbody, kpiState, 'records', (page) => {
            kpiState.page = page;
            loadKpiPage();
        });

        const rows = result.items;
        if (!rows.length) {
            tbody.innerHTML = '<tr><td colspan="' + colCount + '" class="inventory-empty">' +
                (kpiHasFilters()
                    ? 'No records match your filters.<br><button type="button" class="secondary-btn btn-sm" onclick="clearKpiFilters()"><i class="fa-solid fa-rotate-left"></i> Clear filters</button>'
                    : 'No records found for this category.') +
                '</td></tr>';
            return;
        }

        const terms = parseReportsQuery(kpiFilterParams().q);
        const hl = v => reportsHighlight(v, terms);
        const cell = (v, fallback) => (v || v === 0 ? hl(v) : fallback);
        const isSoftware = category === 'Software';
        const canEdit = kpiPermission('edit_asset');
        const canDelete = kpiPermission('delete_asset');
        const rental = kpiIsRental();
        // Price shown as text; it is entered on Add Asset / Edit
        const rentCell = (a) => {
            const amount = typeof a.rentalCharges === 'number' ? a.rentalCharges : null;
            return '<td class="rent-col">' + (amount === null ? '<span class="rent-empty">—</span>' : '<span class="rent-amount">' + fmtRupees(amount) + '</span>') + '</td>';
        };
        tbody.innerHTML = rows.map(a => {
            const id = reportsEsc(a._id);
            const makeModel = [a.make, a.model && a.model !== a.make ? a.model : ''].filter(Boolean).join(' ');
            return '<tr>' +
                '<td><strong>' + cell(a.assetTagNumber, '-') + '</strong></td>' +
                '<td>' + cell(a.serialNumber, '-') + '</td>' +
                (isSoftware ? '' : '<td>' + cell(a.deviceType, '-') + '</td>') +
                '<td>' + cell(makeModel, '-') + '</td>' +
                '<td>' + kpiFmtDate(a.purchaseDate) + '</td>' +
                '<td>' + kpiFmtDate(a.warrantyEndDate) + '</td>' +
                '<td>' + cell(a.remark, '-') + '</td>' +
                '<td><span class="status-badge ' + reportsStatusClass(a.status) + '">' + cell(a.status, '-') + '</span></td>' +
                '<td class="cell-user"><i class="fa-solid fa-user-circle"></i>' + cell(a.assignedToName, 'Unassigned') + '</td>' +
                '<td>' + cell(a.employeeId, '-') + '</td>' +
                '<td>' + cell(a.vendorName, '-') + '</td>' +
                (rental ? rentCell(a) : '') +
                '<td style="text-align:center; white-space:nowrap;">' +
                (canEdit ? '<button class="icon-action" title="Edit" onclick="openEditModal(\'' + id + '\')"><i class="fa-solid fa-pen"></i></button>' : '') +
                (canDelete ? '<button class="icon-action danger" title="Delete" onclick="deleteAsset(\'' + id + '\')"><i class="fa-solid fa-trash"></i></button>' : '') +
                '</td></tr>';
        }).join('');
    } catch (error) {
        if (requestId !== kpiState.requestId) return;
        console.error('Error fetching KPI data:', error);
        showToast(error.message || 'Database loading failed. Is the backend running?', 'error');
        if (countEl) countEl.textContent = '';
        tbody.innerHTML = '<tr><td colspan="' + colCount + '" class="inventory-empty" style="color:#dc2626;">Failed to load data: ' + reportsEsc(error.message) + '</td></tr>';
        renderListPager('kpi-pager', tbody, { page: 1, pages: 1, total: 0 }, 'records', null);
    } finally {
        if (requestId === kpiState.requestId) tbody.style.opacity = '';
    }
}

let kpiControlsBound = false;
function bindKpiControls() {
    if (kpiControlsBound) return;
    const search = document.getElementById('kpi-filter-search');
    if (!search) return;
    kpiControlsBound = true;

    let timer = null;
    search.addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(renderKpiRows, 300);
    });
    search.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
            e.preventDefault();
            clearTimeout(timer);
            renderKpiRows();
        } else if (e.key === 'Escape' && search.value) {
            e.preventDefault();
            e.stopPropagation();
            search.value = '';
            renderKpiRows();
        }
    });
    KPI_FILTER_IDS.filter(id => id !== 'kpi-filter-search' && id !== 'kpi-filter-rent').forEach(id => {
        const el = document.getElementById(id);
        if (el) el.addEventListener('change', renderKpiRows);
    });

    // Rental Charges box at the top: shortlist as you type (Enter = now, Esc = clear)
    const rent = document.getElementById('kpi-filter-rent');
    if (rent) {
        let rentTimer = null;
        rent.addEventListener('input', () => {
            clearTimeout(rentTimer);
            rentTimer = setTimeout(renderKpiRows, 400);
        });
        rent.addEventListener('keydown', e => {
            if (e.key === 'Enter') {
                e.preventDefault();
                clearTimeout(rentTimer);
                renderKpiRows();
            } else if (e.key === 'Escape' && rent.value) {
                e.preventDefault();
                e.stopPropagation();
                rent.value = '';
                renderKpiRows();
            }
        });
    }
}

function resetKpiFilterInputs() {
    KPI_FILTER_IDS.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = '';
    });
}

window.applyKpiFilters = renderKpiRows;

window.clearKpiFilters = function () {
    resetKpiFilterInputs();
    renderKpiRows();
};

window.closeKpiModal = function () {
    const modal = document.getElementById('kpi-modal');
    modal.style.opacity = '0';
    modal.querySelector('.modal-content').style.transform = 'scale(0.95)';
    setTimeout(() => {
        modal.style.display = 'none';
    }, 300);
    kpiState.requestId++; // ignore any load still in flight
    kpiState.category = null;
    kpiState.rows = [];
    kpiState.page = 1;
    kpiState.scopeTotal = null;
    kpiState.loadedOnce = false;
    kpiState.sort = '';
    kpiState.rental = null;
    resetKpiFilterInputs();
};

// ==========================================
// PROFILE MODAL LOGIC
// ==========================================
async function openProfileModal() {
    try {
        const token = localStorage.getItem('token');
        const response = await fetch(API_URL + '/profile', {
            headers: { 'Authorization': 'Bearer ' + token }
        });
        if (response.ok) {
            response.json().then(data => {
                document.getElementById('prof-username').value = data.username || '';
                document.getElementById('prof-phone').value = data.phone || '';
                document.getElementById('prof-empId').value = data.employeeId || '';
            });
        }
    } catch (err) {
        console.error('Error fetching profile:', err);
    }
    const modal = document.getElementById('profile-modal');
    modal.style.display = 'flex';
    void modal.offsetWidth; // Reflow
    modal.style.opacity = '1';
    modal.querySelector('.modal-content').style.transform = 'scale(1)';
}

function closeProfileModal() {
    const modal = document.getElementById('profile-modal');
    modal.style.opacity = '0';
    modal.querySelector('.modal-content').style.transform = 'scale(0.95)';
    setTimeout(() => { modal.style.display = 'none'; }, 300);
}

async function submitProfileForm(e) {
    e.preventDefault();
    const btn = e.target.querySelector('button[type="submit"]');
    const originalText = btn.innerHTML;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Saving...';
    btn.disabled = true;

    // Username is the login name and can't be changed here
    const updateData = {
        phone: document.getElementById('prof-phone').value.trim(),
        employeeId: document.getElementById('prof-empId').value.trim()
    };

    try {
        const token = localStorage.getItem('token');
        const response = await fetch(API_URL + '/profile', {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + token
            },
            body: JSON.stringify(updateData)
        });

        if (response.ok) {
            const data = await response.json();
            showToast('Profile updated successfully!', 'success');

            // Keep the saved session and the header chip in step
            const userStr = localStorage.getItem('user');
            if (userStr) {
                const lsUser = JSON.parse(userStr);
                lsUser.employeeId = data.employeeId;
                localStorage.setItem('user', JSON.stringify(lsUser));
                renderSignedInUser(lsUser);
            }

            closeProfileModal();
        } else {
            const errData = await response.json();
            showToast(errData.message || 'Failed to update profile', 'error');
        }
    } catch (err) {
        console.error('Error updating profile:', err);
        showToast('Server error while saving profile', 'error');
    } finally {
        btn.innerHTML = originalText;
        btn.disabled = false;
    }
}

// ==========================================
// ASSET CRUD LOGIC (EDIT & DELETE)
// ==========================================

window.deleteAsset = async function (id) {
    const result = await Swal.fire({
        title: 'Are you absolutely sure?',
        text: 'Are you absolutely sure you want to delete this asset from the database? This cannot be undone.',
        icon: 'warning',
        showCancelButton: true,
        confirmButtonColor: '#ef4444',
        cancelButtonColor: '#6b7280',
        confirmButtonText: 'Yes, delete it!',
        background: '#1e293b',
        color: '#f8fafc',
        backdrop: `rgba(0,0,0,0.4)`
    });
    if (!result.isConfirmed) {
        return;
    }

    try {
        const response = await fetch(API_URL + '/assets/' + id, {
            method: 'DELETE'
        });

        if (response.ok) {
            showToast('Asset successfully deleted from database.', 'success');
            fetchReportsData(); // Refresh the table
            if (typeof fetchDashboardStats === 'function') fetchDashboardStats();
            if (document.getElementById('kpi-modal') && document.getElementById('kpi-modal').style.display === 'flex') {
                openKpiModal(window.currentKpiCategory);
            }
        } else {
            showToast(await apiErrorMessage(response, 'Failed to delete asset.'), 'error');
        }
    } catch (error) {
        console.error('Delete error:', error);
        showToast('Could not connect to the server.', 'error');
    }
}

window.openEditModal = async function (id) {
    try {
        // Fetch asset data to populate form
        const response = await fetch(API_URL + '/assets/' + encodeURIComponent(id), { cache: 'no-store' });
        if (!response.ok) {
            showToast(await apiErrorMessage(response, 'Asset not found.'), 'error');
            return;
        }
        const asset = await response.json();

        // <input type="date"> wants YYYY-MM-DD in LOCAL time. toISOString() would give the UTC
        // day, which in India is the previous day for imported (local-midnight) dates.
        const toDateInput = (raw) => {
            const d = reportsValidDate(raw);
            if (!d) return '';
            return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
        };
        const setVal = (elId, value) => { const el = document.getElementById(elId); if (el) el.value = value; };

        document.getElementById('edit-asset-id').value = asset._id;
        document.getElementById('edit-assetTagNumber').value = asset.assetTagNumber || '';
        document.getElementById('edit-serialNumber').value = asset.serialNumber || '';
        // Combine Make and Model into the single edit-make field
        const combinedMakeModel = `${asset.make || ''} ${asset.model || ''}`.trim();
        document.getElementById('edit-make').value = combinedMakeModel;
        document.getElementById('edit-model').value = '';
        document.getElementById('edit-assignedToName').value = asset.assignedToName || '';
        document.getElementById('edit-employeeId').value = asset.employeeId || '';
        const editManager = document.getElementById('edit-vendorName');
        if (editManager) editManager.value = asset.vendorName || '';
        setVal('edit-deviceType', asset.deviceType || '');
        setVal('edit-purchaseDate', toDateInput(asset.purchaseDate));
        setVal('edit-remark', asset.remark || '');
        // Same rule as the dashboard: anything that isn't Rental counts as VPEL
        setVal('edit-ownership', /rent/i.test(asset.ownership || '') ? 'Rental' : 'VPEL');
        setVal('edit-rentalCharges', fmtRentalInput(asset.rentalCharges));
        syncEditRentalField();
        // A status the list doesn't know is added as an option, so Save never silently changes it
        const statusSel = document.getElementById('edit-status');
        if (statusSel && asset.status && ![...statusSel.options].some(o => o.value === asset.status)) {
            statusSel.add(new Option(asset.status, asset.status));
        }
        document.getElementById('edit-assignedBy').value = asset.assignedBy || '';
        document.getElementById('edit-status').value = asset.status || 'In Stock';

        document.getElementById('edit-warrantyEndDate').value = toDateInput(asset.warrantyEndDate);

        const modal = document.getElementById('edit-asset-modal');
        modal.style.display = 'flex';
        void modal.offsetWidth; // Reflow
        modal.style.opacity = '1';
        modal.querySelector('.modal-content').style.transform = 'scale(1)';

    } catch (error) {
        console.error('Error fetching asset:', error);
        showToast('Failed to load asset details.', 'error');
    }
}

// Edit Asset: Rental Charges box only while Ownership is Rental
function syncEditRentalField() {
    const ownership = document.getElementById('edit-ownership');
    const group = document.getElementById('edit-rentalChargesGroup');
    if (ownership && group) group.hidden = ownership.value !== 'Rental';
    // Rental assets: the end date is the Out Date (when it goes back), not a warranty
    const label = document.getElementById('edit-validDateLabel');
    if (ownership && label) label.textContent = ownership.value === 'Rental' ? 'Out Date' : 'Valid Date';
    // Suggestions follow Ownership: no Software / Networking Device for a Rental asset
    const list = document.getElementById('edit-deviceType-list');
    if (ownership && list) {
        const isRental = ownership.value === 'Rental';
        list.innerHTML = DEVICE_TYPE_LIST.filter(t => !isRental || !VPEL_ONLY_DEVICE_TYPES.includes(t))
            .map(t => '<option value="' + escapeHtml(t) + '"></option>').join('');
    }
}
document.addEventListener('DOMContentLoaded', () => {
    const ownership = document.getElementById('edit-ownership');
    if (ownership) ownership.addEventListener('change', () => {
        syncEditRentalField();
        const type = document.getElementById('edit-deviceType');
        if (ownership.value === 'Rental' && type && isVpelOnlyDeviceType(type.value)) {
            showToast(vpelOnlyMessage(type.value) + ' Keep Ownership as VPEL or change the Device Type.', 'warning');
        }
    });
    const input = document.getElementById('edit-rentalCharges');
    if (input) input.addEventListener('blur', () => {
        const amount = parseRentalChargesInput(input.value);
        if (typeof amount === 'number') input.value = fmtRentalInput(amount);
    });
});

window.submitEditForm = async function (e) {
    e.preventDefault();

    const id = document.getElementById('edit-asset-id').value;
    const updatedData = {
        assetTagNumber: document.getElementById('edit-assetTagNumber').value.trim(),
        serialNumber: document.getElementById('edit-serialNumber').value.trim(),
        make: document.getElementById('edit-make').value.trim(),
        model: document.getElementById('edit-model').value.trim(),
        status: document.getElementById('edit-status').value,
        assignedToName: document.getElementById('edit-assignedToName') ? document.getElementById('edit-assignedToName').value.trim() : '',
        employeeId: document.getElementById('edit-employeeId') ? document.getElementById('edit-employeeId').value.trim() : '',
        // Manager Name (stored in the vendorName field — see models/Asset.js)
        ...(document.getElementById('edit-vendorName') ? { vendorName: document.getElementById('edit-vendorName').value.trim() } : {}),
        assignedBy: document.getElementById('edit-assignedBy') ? document.getElementById('edit-assignedBy').value.trim() : '',
        deviceType: document.getElementById('edit-deviceType').value.trim(),
        remark: document.getElementById('edit-remark').value.trim(),
        ownership: document.getElementById('edit-ownership').value === 'Rental' ? 'Rental' : 'VPEL',
        // Clearing a date box clears the date (null), instead of silently keeping the old one
        purchaseDate: document.getElementById('edit-purchaseDate').value || null,
        warrantyEndDate: document.getElementById('edit-warrantyEndDate').value || null
    };
    if (!updatedData.deviceType) {
        showToast('Device Type is required.', 'warning');
        return;
    }
    if (updatedData.ownership === 'Rental' && isVpelOnlyDeviceType(updatedData.deviceType)) {
        showToast(vpelOnlyMessage(updatedData.deviceType) + ' Keep Ownership as VPEL or change the Device Type.', 'warning');
        return;
    }
    // Rental Charges: kept only for a Rental asset (the server clears it for VPEL)
    if (updatedData.ownership === 'Rental') {
        const rentInput = document.getElementById('edit-rentalCharges');
        const amount = parseRentalChargesInput(rentInput ? rentInput.value : '');
        if (amount === undefined) {
            showToast('Rental Charges must be an amount, e.g. 1500 or 2450.50.', 'warning');
            if (rentInput) rentInput.focus();
            return;
        }
        updatedData.rentalCharges = amount;
    }

    try {
        const response = await fetch(API_URL + '/assets/' + id, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(updatedData)
        });

        if (response.ok) {
            showToast('Asset updated successfully!', 'success');
            closeEditModal();
            fetchReportsData(); // Refresh table
            if (typeof fetchDashboardStats === 'function') fetchDashboardStats();
            if (document.getElementById('kpi-modal') && document.getElementById('kpi-modal').style.display === 'flex') {
                openKpiModal(window.currentKpiCategory);
            }
        } else {
            const err = await response.json();
            showToast('Error updating asset: ' + err.message, 'error');
        }
    } catch (error) {
        console.error('Update error:', error);
        showToast('Could not connect to the server.', 'error');
    }
};

// ==========================================
// EXPORT LOGIC
// ==========================================

// ====== IMPORT EXCEL LOGIC ====== //
window.importExcelFile = async function (input) {
    const file = input.files[0];
    if (!file) return;

    // Create loading overlay
    const overlay = document.createElement('div');
    overlay.id = 'import-overlay';
    overlay.style.cssText = 'position:fixed;top:0;left:0;width:100vw;height:100vh;background:rgba(15,23,42,0.7);backdrop-filter:blur(8px);z-index:999999;display:flex;justify-content:center;align-items:center;opacity:0;transition:opacity 0.3s;';
    overlay.innerHTML = `
        <div style="background:rgba(255,255,255,0.95);padding:40px;border-radius:20px;text-align:center;box-shadow:0 25px 50px rgba(0,0,0,0.3);max-width:400px;width:90%;">
            <div style="width:60px;height:60px;margin:0 auto 20px;border:4px solid #e2e8f0;border-top-color:#e74c3c;border-radius:50%;animation:spin 1s linear infinite;"></div>
            <h3 style="margin:0 0 8px;color:#0f172a;font-size:1.2rem;">Importing Excel File...</h3>
            <p style="margin:0;color:#64748b;font-size:0.9rem;">${escapeHtml(file.name)}</p>
            <p style="margin:8px 0 0;color:#94a3b8;font-size:0.8rem;">This may take a moment for large files</p>
        </div>
    `;
    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.style.opacity = '1');

    const formData = new FormData();
    formData.append('file', file);

    try {
        const response = await fetch(API_URL + '/assets/import', {
            method: 'POST',
            body: formData
        });

        const result = await response.json();

        // Remove loading overlay
        overlay.style.opacity = '0';
        setTimeout(() => overlay.remove(), 300);

        // Build sheet results HTML
        let sheetsHtml = '';
        if (result.sheetResults) {
            sheetsHtml = '<div class="res-scroll">';
            sheetsHtml += '<p class="res-scroll-title">Detailed Breakdown (Laptops, Desktops, Monitors, Networking, Software, etc):</p>';
            for (const [name, info] of Object.entries(result.sheetResults)) {
                const icon = info.status === 'skipped' ? '⚠️' : '✅';
                const detail = info.status === 'skipped' ? info.reason : `${info.rows} rows parsed`;
                let extra = '';
                if (info.skippedReasons && info.skippedReasons.length > 0) {
                    extra = `<div class="res-scroll-item-error">Skipped rows due to: ${escapeHtml(info.skippedReasons.join(', '))}</div>`;
                }
                sheetsHtml += `<div class="res-scroll-item">
                    <div class="res-scroll-item-header">
                        <span>${icon} ${escapeHtml(name)}</span>
                        <span class="res-scroll-item-detail">${escapeHtml(detail)}</span>
                    </div>
                    ${extra}
                </div>`;
            }
            sheetsHtml += '</div>';
        }
        // Rows the server refused (e.g. Software or a Networking Device marked Rental) - say why
        if (Array.isArray(result.errors) && result.errors.length) {
            sheetsHtml += '<div class="res-scroll"><p class="res-scroll-title">Not imported:</p>' +
                result.errors.map(msg => '<div class="res-scroll-item"><div class="res-scroll-item-error">' + escapeHtml(msg) + '</div></div>').join('') +
                '</div>';
        }

        // Show result modal
        const resultModal = document.createElement('div');
        resultModal.className = 'res-modal-backdrop';
        resultModal.innerHTML = `
            <div class="res-modal">
                <span class="res-modal-close" onclick="this.parentElement.parentElement.remove()">&times;</span>
                <div class="res-header">
                    <div class="res-icon ${response.ok ? 'success' : 'error'}">
                        <i class="fa-solid ${response.ok ? 'fa-check' : 'fa-xmark'}"></i>
                    </div>
                    <h2 class="res-title">${response.ok ? 'Import Successful!' : 'Import Failed'}</h2>
                    <p class="res-msg">${escapeHtml(result.message || '')}</p>
                </div>
                ${response.ok ? `
                <div class="res-grid">
                    <div class="res-stat imported">
                        <div class="num">${result.imported || 0}</div>
                        <div class="lbl">Imported</div>
                    </div>
                    <div class="res-stat skipped">
                        <div class="num">${result.skipped || 0}</div>
                        <div class="lbl">Skipped</div>
                    </div>
                    <div class="res-stat failed">
                        <div class="num">${result.failed || 0}</div>
                        <div class="lbl">Failed</div>
                    </div>
                </div>
                ${sheetsHtml}
                ` : ''}
                <div class="res-footer">
                    <button class="res-btn" onclick="this.parentElement.parentElement.parentElement.remove(); if(typeof fetchReportsData === 'function') fetchReportsData(); if(typeof fetchDashboardStats === 'function') fetchDashboardStats(); if(typeof loadWarrantyData === 'function') loadWarrantyData();">OK</button>
                </div>
            </div>
        `;
        document.body.appendChild(resultModal);

        // Reset file input
        input.value = '';

    } catch (err) {
        overlay.style.opacity = '0';
        setTimeout(() => overlay.remove(), 300);
        alert('Import failed: ' + err.message);
        input.value = '';
    }
};

window.openExportModal = function () {
    const modal = document.getElementById('export-modal');
    if (!modal) return window.exportReportsToExcel();
    modal.style.display = 'flex';
    void modal.offsetWidth;
    modal.style.opacity = '1';
    const content = modal.querySelector('.modal-content');
    if (content) content.style.transform = 'scale(1)';
};

window.closeExportModal = function () {
    const modal = document.getElementById('export-modal');
    if (!modal) return;
    modal.style.opacity = '0';
    const content = modal.querySelector('.modal-content');
    if (content) content.style.transform = 'scale(0.95)';
    setTimeout(() => {
        modal.style.display = 'none';
    }, 300);
};

// One CSV cell: always quoted, and a leading = + - @ is neutralised so a spreadsheet
// never runs imported text as a formula
function csvCell(value) {
    let text = value == null ? '' : (typeof value === 'object' && !(value instanceof Date) ? JSON.stringify(value) : String(value));
    if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
}

function downloadCsv(filename, headers, rows) {
    const csv = [headers, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n');
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }); // BOM so Excel reads UTF-8
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.hidden = true;
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ===================== ASSET EXPORT LAYOUT =====================
// One place that defines what an asset export looks like, so the Excel file, the
// KPI export and the PDF all carry the same columns in the same order — and that
// order is exactly the Reports table on screen, so the file always matches the view.
//   Asset Tag | Serial/Key | Device Type | Make & Model | Assign Date |
//   Valid Date | Remark | Status | Employee Name | Employee ID | Manager Name | Ownership | Rental Charges
// The header names are also the ones the Excel importer understands, so a file
// exported here can be edited and imported straight back in.
// 'Make & Model' as one cell; the model is dropped when it only repeats the make
const exportMakeModel = (a) => {
    const make = String(a.make || '').trim();
    const model = String(a.model || '').trim();
    if (make && model && model.toLowerCase() !== make.toLowerCase()) return make + ' ' + model;
    return make || model || '';
};

// Date columns return a real Date. Excel gets a true date cell (sorts and filters
// properly, no text dates); CSV and PDF get dd/mm/yyyy through exportText().
const ASSET_EXPORT_COLUMNS = [
    { header: 'Asset Tag', type: 'tag', value: a => a.assetTagNumber || '' },
    { header: 'Serial/Key', type: 'text', value: a => a.serialNumber || '' },
    { header: 'Device Type', type: 'text', value: a => a.deviceType || '' },
    { header: 'Make & Model', type: 'text', value: exportMakeModel },
    { header: 'Assign Date', type: 'date', value: a => reportsValidDate(a.purchaseDate) },
    { header: 'Valid Date', type: 'date', value: a => reportsValidDate(a.warrantyEndDate) },
    { header: 'Remark', type: 'text', value: a => a.remark || '' },
    { header: 'Status', type: 'status', value: a => a.status || '' },
    { header: 'Employee Name', type: 'text', value: a => a.assignedToName || '' },
    { header: 'Employee ID', type: 'text', value: a => a.employeeId || '' },
    { header: 'Manager Name', type: 'text', value: a => a.vendorName || '' },
    // Ownership decides VPEL vs Rental on re-import. Legacy rows ('Owned', 'VIRTUOSO',
    // blank) are VPEL everywhere in the app, so they export as VPEL too.
    { header: 'Ownership', type: 'ownership', value: a => (/rent/i.test(a.ownership || '') ? 'Rental' : 'VPEL') },
    // Rental assets only: a real number cell (Excel can sum / sort / filter it), blank otherwise.
    // Import reads the same header back, so an edited price comes straight back in.
    { header: 'Rental Charges', type: 'money', value: a => (/rent/i.test(a.ownership || '') && typeof a.rentalCharges === 'number' ? a.rentalCharges : '') }
];

const exportHeaders = () => ASSET_EXPORT_COLUMNS.map(col => col.header);
const exportRow = (asset) => ASSET_EXPORT_COLUMNS.map(col => col.value(asset));
// Anywhere a cell has to be plain text (CSV, PDF), dates print as dd/mm/yyyy
const exportText = (value) => {
    if (value instanceof Date) return value.toLocaleDateString('en-GB');
    if (typeof value === 'number') return value.toLocaleString('en-IN', { maximumFractionDigits: 2 });
    return value == null ? '' : String(value);
};

// ===================== EXCEL WRITER (STYLED) =====================
// Palette: yellow header band, as requested, with dark text so it stays readable
// when printed in black and white.
const XL_YELLOW = 'FFFFD400';      // header fill
const XL_HEADER_TEXT = 'FF1F2937'; // near-black
const XL_GRID = 'FFD1D5DB';        // cell borders
const XL_BAND = 'FFFFFBEA';        // soft cream band on every second row
const XL_TEXT = 'FF1F2937';
const XL_MONEY_FORMAT = '#,##0.00'; // Rental Charges: 1,500.00
const XL_STATUS_COLORS = {
    'in use': 'FF15803D', 'in stock': 'FF1D4ED8', 'under repair': 'FFB45309',
    'returned': 'FF4B5563', 'lost': 'FFB91C1C', 'damaged': 'FFB91C1C', 'scrapped': 'FF7E22CE'
};

// Day-only Excel serial, so a date cell can never drift across a timezone
const excelSerial = (d) =>
    Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(1899, 11, 30)) / 86400000);

const xlBorder = (color) => ({
    top: { style: 'thin', color: { rgb: color } },
    bottom: { style: 'thin', color: { rgb: color } },
    left: { style: 'thin', color: { rgb: color } },
    right: { style: 'thin', color: { rgb: color } }
});

// ===================== EXPORT LIBRARIES, LOADED ON DEMAND =====================
// SPEED: SheetJS (~1 MB each build) and jsPDF used to download with every page load even
// though only an export needs them. Now the first Export Excel / Export PDF click loads them
// once (the browser keeps them cached afterwards).
const EXPORT_LIBS = {
    // Styled fork first (keeps the yellow header / bold status); plain SheetJS if it is blocked
    excel: [
        ['https://cdn.jsdelivr.net/npm/xlsx-js-style@1.2.0/dist/xlsx.bundle.js'],
        ['https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js']
    ],
    // Branded workbook (VIRTUOSO logo, title band, maroon header) - see downloadExcelBranded()
    excelPro: [
        ['https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js'],
        ['https://cdnjs.cloudflare.com/ajax/libs/exceljs/4.4.0/exceljs.min.js']
    ],
    pdf: [[
        'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js',
        'https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.5.28/jspdf.plugin.autotable.min.js'
    ]]
};
const scriptLoads = {};
function loadScriptOnce(src) {
    if (!scriptLoads[src]) {
        scriptLoads[src] = new Promise((resolve, reject) => {
            const el = document.createElement('script');
            el.src = src;
            el.async = false; // jspdf-autotable must run after jsPDF
            el.onload = resolve;
            el.onerror = () => { delete scriptLoads[src]; el.remove(); reject(new Error('Could not load ' + src)); };
            document.head.appendChild(el);
        });
    }
    return scriptLoads[src];
}
const exportLibReady = {
    excel: () => !!(window.XLSX && window.XLSX.utils),
    excelPro: () => !!(window.ExcelJS && window.ExcelJS.Workbook),
    pdf: () => !!(window.jspdf && window.jspdf.jsPDF && window.jspdf.jsPDF.API && window.jspdf.jsPDF.API.autoTable)
};
async function loadExportLibrary(kind) {
    if (exportLibReady[kind]()) return true;
    for (const group of EXPORT_LIBS[kind]) {
        try {
            for (const src of group) await loadScriptOnce(src);
            if (exportLibReady[kind]()) return true;
        } catch (err) {
            console.warn(err.message);
        }
    }
    return exportLibReady[kind]();
}

// Writes a real .xlsx through SheetJS (xlsx-js-style carries the cell styling).
// If the library was blocked (offline, ad blocker) or the write fails for any
// reason, the same rows still go out as a CSV rather than failing silently.
// `columns` is ASSET_EXPORT_COLUMNS; `rows` holds the raw values from exportRow().
// Above this many rows the body is written without per-cell styling (header stays styled):
// a styled 1-lakh-row sheet needs ~13 lakh style objects and can run the browser out of memory.
const EXCEL_STYLED_ROW_LIMIT = 20000;

function downloadExcel(filename, sheetName, columns, rows) {
    const headers = columns.map(col => col.header);
    const csvRows = () => rows.map(r => r.map(exportText));
    if (!window.XLSX || !window.XLSX.utils) {
        downloadCsv(filename.replace(/\.xlsx$/i, '.csv'), headers, csvRows());
        showToast('Excel library unavailable — downloaded a CSV instead.', 'warning');
        return;
    }
    try {
        const XL = window.XLSX;
        const HEADER_PT = 12;
        const BODY_PT = 11;
        const sheet = XL.utils.aoa_to_sheet([headers]);
        const lastRow = rows.length; // row 0 is the header

        const headerStyle = {
            font: { name: 'Calibri', sz: HEADER_PT, bold: true, color: { rgb: XL_HEADER_TEXT } },
            fill: { patternType: 'solid', fgColor: { rgb: XL_YELLOW } },
            alignment: { vertical: 'center', horizontal: 'center', wrapText: true },
            border: xlBorder('FFB58900')
        };

        // Header row
        headers.forEach((head, c) => {
            const ref = XL.utils.encode_cell({ r: 0, c });
            sheet[ref] = { t: 's', v: String(head), s: headerStyle };
        });

        // Body
        const plainBody = rows.length > EXCEL_STYLED_ROW_LIMIT;
        rows.forEach((row, i) => {
            const r = i + 1;
            if (plainBody) {
                columns.forEach((col, c) => {
                    const raw = row[c];
                    sheet[XL.utils.encode_cell({ r, c })] = col.type === 'date' && raw instanceof Date
                        ? { t: 'n', v: excelSerial(raw), z: 'dd-mmm-yyyy' }
                        : col.type === 'money' && typeof raw === 'number'
                            ? { t: 'n', v: raw, z: XL_MONEY_FORMAT }
                            : { t: 's', v: exportText(raw) };
                });
                return;
            }
            const banded = i % 2 === 1;
            columns.forEach((col, c) => {
                const ref = XL.utils.encode_cell({ r, c });
                const raw = row[c];
                const style = {
                    font: { name: 'Calibri', sz: BODY_PT, color: { rgb: XL_TEXT } },
                    alignment: { vertical: 'center', horizontal: 'left', wrapText: false },
                    border: xlBorder(XL_GRID)
                };
                if (banded) style.fill = { patternType: 'solid', fgColor: { rgb: XL_BAND } };

                let cell;
                if (col.type === 'date' && raw instanceof Date) {
                    style.alignment.horizontal = 'center';
                    cell = { t: 'n', v: excelSerial(raw), z: 'dd-mmm-yyyy' };
                } else if (col.type === 'money') {
                    style.alignment.horizontal = 'right';
                    cell = typeof raw === 'number' ? { t: 'n', v: raw, z: XL_MONEY_FORMAT } : { t: 's', v: '' };
                } else {
                    const text = exportText(raw);
                    if (col.type === 'tag') style.font.bold = true;
                    if (col.type === 'ownership') {
                        style.alignment.horizontal = 'center';
                        style.font = Object.assign({}, style.font, { bold: true,
                            color: { rgb: text === 'Rental' ? 'FFC2410C' : 'FF1D4ED8' } });
                    }
                    if (col.type === 'status') {
                        style.alignment.horizontal = 'center';
                        const tone = XL_STATUS_COLORS[text.trim().toLowerCase()];
                        if (tone) style.font = Object.assign({}, style.font, { color: { rgb: tone }, bold: true });
                    }
                    cell = { t: 's', v: text };
                }
                cell.s = style;
                sheet[ref] = cell;
            });
        });

        sheet['!ref'] = XL.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: lastRow, c: Math.max(headers.length - 1, 0) } });

        // Column widths measured on the first 400 rows, so nothing lands clipped or as ####
        sheet['!cols'] = columns.map((col, i) => {
            let chars = col.header.length + 4; // room for the autofilter arrow
            rows.slice(0, 400).forEach(r => { chars = Math.max(chars, exportText(r[i]).length); });
            return { wch: Math.min(46, Math.max(12, chars + 2)) };
        });

        // Taller header band, comfortable body rows
        sheet['!rows'] = plainBody ? [{ hpt: 28 }] : [{ hpt: 28 }].concat(rows.map(() => ({ hpt: 19 })));

        // Filter dropdowns on every header cell
        sheet['!autofilter'] = { ref: sheet['!ref'] };

        const book = XL.utils.book_new();
        XL.utils.book_append_sheet(book, sheet, String(sheetName || 'Sheet1').slice(0, 31));
        XL.writeFile(book, filename, { compression: true }); // zipped: a 1-lakh-row file is ~10x smaller
    } catch (err) {
        console.error('Excel export failed, falling back to CSV', err);
        downloadCsv(filename.replace(/\.xlsx$/i, '.csv'), headers, csvRows());
        showToast('Excel file could not be written — downloaded a CSV instead.', 'warning');
    }
}

// ===================== BRANDED EXPORTS (Excel + PDF) =====================
// Both files open with the VIRTUOSO logo, a title, who / when / scope / total, then the
// table in the app's maroon theme. The Excel title rows hold none of the column words, so
// Import still finds the real header row (routes/assets.js skips "decorative title rows")
// and an exported file can be imported back unchanged.
const BRAND = {
    company: 'Virtuoso Projects & Engineers Pvt. Ltd.',
    maroon: [104, 5, 18], maroonHex: 'FF680512', rose: [253, 245, 246], roseHex: 'FFFDF5F6',
    line: [236, 220, 224], lineHex: 'FFE7D7DB', ink: [31, 41, 55], inkHex: 'FF1F2937', mute: [100, 116, 139]
};
let brandLogo = null; // { dataUrl, w, h } of logo-wordmark.png, read once
async function loadBrandLogo() {
    if (brandLogo) return brandLogo;
    try {
        const res = await fetch('logo-wordmark.png', { cache: 'force-cache' });
        if (!res.ok) return null;
        const blob = await res.blob();
        const dataUrl = await new Promise((resolve, reject) => {
            const fr = new FileReader();
            fr.onload = () => resolve(fr.result);
            fr.onerror = reject;
            fr.readAsDataURL(blob);
        });
        const size = await new Promise((resolve) => {
            const img = new Image();
            img.onload = () => resolve({ w: img.naturalWidth || 300, h: img.naturalHeight || 33 });
            img.onerror = () => resolve({ w: 300, h: 33 });
            img.src = dataUrl;
        });
        brandLogo = { dataUrl, w: size.w, h: size.h };
    } catch (e) { brandLogo = null; }
    return brandLogo;
}

function exportMeta(count, title) {
    const scope = window.currentOwnershipFilter && window.currentOwnershipFilter !== 'All' ? window.currentOwnershipFilter : 'All (VPEL + Rental)';
    const user = (currentUserInfo().username || '').trim();
    const when = new Date().toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    return {
        title: title || 'IT Asset Register',
        info: 'Scope: ' + scope + '   |   Generated: ' + when + (user ? '   |   By: ' + user : '') + '   |   Total: ' + fmtListCount(count) + (count === 1 ? ' record' : ' records')
    };
}

function saveBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// ExcelJS workbook: logo + title band, maroon header, banded rows, frozen header, filters,
// print set-up (landscape, fit to width, header row repeats, footer with page numbers).
async function downloadExcelBranded(filename, sheetName, columns, rows, meta) {
    const EJ = window.ExcelJS;
    const n = columns.length;
    const HEAD = 4; // rows 1-3: logo + title, company, info line; row 4: the column header
    const headers = columns.map(col => String(col.header));
    const wb = new EJ.Workbook();
    wb.creator = 'VIRTUOSO IT Asset Management';
    wb.created = new Date();
    const ws = wb.addWorksheet(String(sheetName || 'Asset Register').slice(0, 31), {
        views: [{ state: 'frozen', ySplit: HEAD, showGridLines: false }],
        pageSetup: {
            paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0,
            margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.6, header: 0.25, footer: 0.3 },
            printTitlesRow: HEAD + ':' + HEAD
        },
        headerFooter: { oddFooter: '&L&8' + BRAND.company + '&C&8' + meta.title + '&R&8Page &P of &N' }
    });

    // ---- rows 1-3: title band (added in order with addRow) ----
    const blanks = () => new Array(n).fill('');
    const r1 = ws.addRow(blanks());
    const r2 = ws.addRow(blanks());
    const r3 = ws.addRow(blanks());
    r1.height = 36; r2.height = 18; r3.height = 20;

    const titleFrom = Math.min(4, n);
    ws.mergeCells(1, titleFrom, 1, n);
    const t = ws.getCell(1, titleFrom);
    t.value = meta.title.toUpperCase();
    t.font = { name: 'Calibri', size: 18, bold: true, color: { argb: BRAND.maroonHex } };
    t.alignment = { horizontal: 'right', vertical: 'middle' };

    ws.mergeCells(2, 1, 2, n);
    const c2 = ws.getCell(2, 1);
    c2.value = BRAND.company + '  ·  IT Asset Management';
    c2.font = { name: 'Calibri', size: 11, bold: true, color: { argb: BRAND.inkHex } };
    c2.alignment = { vertical: 'middle' };

    ws.mergeCells(3, 1, 3, n);
    const c3 = ws.getCell(3, 1);
    c3.value = meta.info;
    c3.font = { name: 'Calibri', size: 10, color: { argb: 'FF64748B' } };
    c3.alignment = { vertical: 'top' };

    const logo = await loadBrandLogo();
    if (logo) {
        const id = wb.addImage({ base64: logo.dataUrl, extension: 'png' });
        const h = 30;
        ws.addImage(id, { tl: { col: 0.1, row: 0.15 }, ext: { width: Math.round(h * logo.w / logo.h), height: h }, editAs: 'oneCell' });
    } else {
        const c1 = ws.getCell(1, 1);
        c1.value = 'VIRTUOSO';
        c1.font = { name: 'Calibri', size: 22, bold: true, color: { argb: BRAND.maroonHex } };
    }

    // ---- row 4: column header (maroon, white bold names) ----
    const thin = (argb) => ({ style: 'thin', color: { argb } });
    const head = ws.addRow(headers);
    head.height = 26;
    head.eachCell({ includeEmpty: true }, (cell) => {
        cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.maroonHex }, bgColor: { argb: BRAND.maroonHex } };
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        cell.border = { top: thin(BRAND.maroonHex), bottom: thin(BRAND.maroonHex), left: thin('FF8F2A3A'), right: thin('FF8F2A3A') };
    });

    // ---- body ----
    const grid = () => ({ top: thin(BRAND.lineHex), bottom: thin(BRAND.lineHex), left: thin(BRAND.lineHex), right: thin(BRAND.lineHex) });
    rows.forEach((row, i) => {
        const values = columns.map((col, c) => {
            const raw = row[c];
            if (col.type === 'date' && raw instanceof Date) return new Date(Date.UTC(raw.getFullYear(), raw.getMonth(), raw.getDate()));
            if (col.type === 'money') return typeof raw === 'number' ? raw : null;
            return exportText(raw);
        });
        const r = ws.addRow(values);
        r.height = 19;
        const banded = i % 2 === 1;
        columns.forEach((col, c) => {
            const cell = r.getCell(c + 1);
            const font = { name: 'Calibri', size: 10.5, color: { argb: BRAND.inkHex } };
            const alignment = { vertical: 'middle', horizontal: 'left' };
            const text = typeof cell.value === 'string' ? cell.value : '';
            if (col.type === 'date') { cell.numFmt = 'dd-mmm-yyyy'; alignment.horizontal = 'center'; }
            if (col.type === 'money') { cell.numFmt = '#,##0.00'; alignment.horizontal = 'right'; }
            if (col.type === 'tag') { font.bold = true; font.color = { argb: BRAND.maroonHex }; }
            if (col.type === 'ownership') {
                alignment.horizontal = 'center';
                font.bold = true;
                font.color = { argb: text === 'Rental' ? 'FFC2410C' : 'FF1D4ED8' };
            }
            if (col.type === 'status') {
                alignment.horizontal = 'center';
                const tone = XL_STATUS_COLORS[text.trim().toLowerCase()];
                if (tone) { font.bold = true; font.color = { argb: tone }; }
            }
            cell.font = font;
            cell.alignment = alignment;
            cell.border = grid();
            if (banded) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.roseHex }, bgColor: { argb: BRAND.roseHex } };
        });
    });

    // Column widths from the data (first 400 rows), like the old export
    columns.forEach((col, i) => {
        let chars = col.header.length + 4;
        rows.slice(0, 400).forEach(r => { chars = Math.max(chars, exportText(r[i]).length); });
        ws.getColumn(i + 1).width = Math.min(46, Math.max(12, chars + 2));
    });

    ws.autoFilter = { from: { row: HEAD, column: 1 }, to: { row: HEAD + Math.max(rows.length, 0), column: n } };

    const buffer = await wb.xlsx.writeBuffer();
    saveBlob(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), filename);
}

function assetExportFilename(prefix) {
    const scope = window.currentOwnershipFilter && window.currentOwnershipFilter !== 'All'
        ? '_' + window.currentOwnershipFilter : '';
    return String(prefix).replace(/\s+/g, '_') + scope + '_' + new Date().toISOString().split('T')[0] + '.xlsx';
}

// rows are plain asset records. Up to EXCEL_STYLED_ROW_LIMIT rows: the branded workbook
// (logo + title + maroon header). Bigger files, or if that library is blocked: the plain styled sheet.
async function exportAssetsWorkbook(rows, prefix, title) {
    const body = rows.map(exportRow);
    const filename = assetExportFilename(prefix);
    let done = false;
    if (rows.length <= EXCEL_STYLED_ROW_LIMIT && await loadExportLibrary('excelPro')) {
        try {
            await downloadExcelBranded(filename, 'Asset Register', ASSET_EXPORT_COLUMNS, body, exportMeta(rows.length, title));
            done = true;
        } catch (err) {
            console.error('Branded Excel failed, using the plain sheet', err);
        }
    }
    if (!done) {
        await loadExportLibrary('excel');
        downloadExcel(filename, 'Asset Register', ASSET_EXPORT_COLUMNS, body);
    }
    showToast('Exported ' + fmtListCount(rows.length) + (rows.length === 1 ? ' asset.' : ' assets.'), 'success');
}

// Shared by every export button: pull the full filtered set from the server, then write the file
let exportInProgress = false;
async function exportFromServer(params, prefix, emptyMessage) {
    if (exportInProgress) {
        showToast('An export is already being prepared…', 'info');
        return false;
    }
    exportInProgress = true;
    try {
        showToast('Preparing Excel export…', 'info');
        // The rows and (first time only) the Excel library download at the same time
        const [rows] = await Promise.all([fetchAssetsForExport(params), loadExportLibrary('excelPro'), loadBrandLogo()]);
        if (!rows.length) {
            showToast(emptyMessage, 'warning');
            return false;
        }
        if (rows.length > EXCEL_STYLED_ROW_LIMIT) {
            showToast('Writing ' + fmtListCount(rows.length) + ' rows — this can take up to a minute…', 'info');
            await new Promise(resolve => setTimeout(resolve, 50)); // let the message paint first
        }
        await exportAssetsWorkbook(rows, prefix, prefix === 'Asset_Register' ? 'IT Asset Register' : String(prefix).replace(/_/g, ' ') + ' Report');
        return true;
    } catch (err) {
        console.error(err);
        showToast(err.message || 'Export failed. Could not read the asset list.', 'error');
        return false;
    } finally {
        exportInProgress = false;
    }
}

// Reports screen: exports every asset matching the current filters and search
// (all pages, not just the one on screen) - what you filtered is what lands in the file.
window.exportReportsToExcel = function () {
    if (!canExport('reports')) { showToast("You don't have Export access for Reports.", 'error'); return; }
    const hasFilters = Object.values(reportsFilterParams()).some(Boolean);
    return exportFromServer(Object.assign({ from: 'reports' }, reportsFilterParams()), 'Asset_Register',
        hasFilters ? 'No assets match the current filters — clear them and try again.' : 'There are no assets in the register yet.');
};

// The Export Data dialog: the whole register for the selected ownership scope
window.exportData = async function (type) {
    if (type && type !== 'assets') return;
    const ok = await exportFromServer({ from: 'reports' }, 'Asset_Register', 'There are no assets in this ownership scope to export.');
    if (ok && typeof closeExportModal === 'function') closeExportModal();
};

// KPI popup: every record behind the open card that matches its filters
window.exportKpiData = function () {
    if (!kpiState.category) return;
    if (!canExport('dashboard')) { showToast("You don't have Export access for the Dashboard.", 'error'); return; }
    return exportFromServer(Object.assign({ from: 'dashboard' }, kpiFilterParams()), (window.currentKpiCategory || 'Assets') + '_Assets',
        'Nothing to export — no records match the current filters.');
};

// A PDF of tens of thousands of rows is thousands of pages and can crash the tab:
// past this many rows the user is pointed to Excel instead.
const PDF_MAX_ROWS = 3000;

window.exportReportsToPDF = async function () {
    let data;
    try {
        if (!canExport('reports')) { showToast("You don't have Export access for Reports.", 'error'); return; }
        showToast('Preparing PDF…', 'info');
        // PDF library + the rows, fetched at the same time
        const [pdfReady, rows] = await Promise.all([loadExportLibrary('pdf'), fetchAssetsForExport(Object.assign({ from: 'reports' }, reportsFilterParams()))]);
        if (!pdfReady) {
            showToast('PDF library could not be loaded (check the internet connection). Use Export Excel instead.', 'error');
            return;
        }
        data = rows;
    } catch (err) {
        console.error(err);
        showToast(err.message || 'Export failed. Could not read the asset list.', 'error');
        return;
    }
    if (!data.length) {
        if (window.showToast) window.showToast('No data available to export.', 'warning');
        return;
    }
    if (data.length > PDF_MAX_ROWS) {
        showToast(fmtListCount(data.length) + ' rows is too many for a PDF (max ' + fmtListCount(PDF_MAX_ROWS) +
            '). Narrow the filters, or use Export Excel for the full list.', 'warning');
        return;
    }

    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const W = doc.internal.pageSize.getWidth();
    const H = doc.internal.pageSize.getHeight();
    const logo = await loadBrandLogo();
    const meta = exportMeta(data.length, 'IT Asset Inventory Report');
    const TOP = 34; // table starts under the header band on every page

    // Header band (every page): logo left, title right, maroon rule, info line
    const drawHeader = () => {
        if (logo) {
            const lw = 56;
            doc.addImage(logo.dataUrl, 'PNG', 14, 9, lw, lw * logo.h / logo.w);
        } else {
            doc.setFont('helvetica', 'bold'); doc.setFontSize(20); doc.setTextColor(...BRAND.maroon);
            doc.text('VIRTUOSO', 14, 16);
        }
        doc.setFont('helvetica', 'bold'); doc.setFontSize(15); doc.setTextColor(...BRAND.maroon);
        doc.text(meta.title.toUpperCase(), W - 14, 13, { align: 'right' });
        doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...BRAND.mute);
        doc.text(BRAND.company + '  ·  IT Asset Management', W - 14, 18.5, { align: 'right' });
        doc.setDrawColor(...BRAND.maroon); doc.setLineWidth(0.8);
        doc.line(14, 22.5, W - 14, 22.5);
        doc.setFontSize(8.5); doc.setTextColor(...BRAND.mute);
        doc.text(meta.info.replace(/ {3}\| {3}/g, '   ·   '), 14, 28.5);
    };
    // Footer (every page): company left, page x of y right, thin rule
    const drawFooter = (page) => {
        doc.setDrawColor(...BRAND.line); doc.setLineWidth(0.3);
        doc.line(14, H - 11, W - 14, H - 11);
        doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(...BRAND.mute);
        doc.text(BRAND.company + '  ·  Confidential - for internal use', 14, H - 6.5);
        doc.text('Page ' + page + ' of {total}', W - 14, H - 6.5, { align: 'right' });
    };

    // Same columns, same order as the Excel export - ASSET_EXPORT_COLUMNS is the single source
    const headers = [exportHeaders()];
    const body = data.map(item => exportRow(item).map(exportText));
    const statusCol = ASSET_EXPORT_COLUMNS.findIndex(c => c.type === 'status');
    const ownCol = ASSET_EXPORT_COLUMNS.findIndex(c => c.type === 'ownership');
    const hexRgb = (argb) => [parseInt(argb.slice(2, 4), 16), parseInt(argb.slice(4, 6), 16), parseInt(argb.slice(6, 8), 16)];

    doc.autoTable({
        head: headers,
        body: body,
        startY: TOP,
        margin: { top: TOP, left: 14, right: 14, bottom: 15 },
        theme: 'grid',
        styles: { font: 'helvetica', fontSize: 7.5, cellPadding: 2.2, textColor: BRAND.ink, valign: 'middle', lineColor: BRAND.line, lineWidth: 0.2, overflow: 'linebreak' },
        headStyles: { fillColor: BRAND.maroon, textColor: [255, 255, 255], fontStyle: 'bold', halign: 'center', lineColor: [143, 42, 58] },
        alternateRowStyles: { fillColor: BRAND.rose },
        columnStyles: { 0: { fontStyle: 'bold', textColor: BRAND.maroon }, 4: { halign: 'center' }, 5: { halign: 'center' }, 7: { halign: 'center' }, 11: { halign: 'center', fontStyle: 'bold' }, 12: { halign: 'right' } },
        didParseCell: (d) => {
            if (d.section !== 'body') return;
            if (d.column.index === statusCol) {
                const tone = XL_STATUS_COLORS[String(d.cell.raw || '').trim().toLowerCase()];
                if (tone) { d.cell.styles.textColor = hexRgb(tone); d.cell.styles.fontStyle = 'bold'; }
            }
            if (d.column.index === ownCol) d.cell.styles.textColor = d.cell.raw === 'Rental' ? [194, 65, 12] : [29, 78, 216];
        },
        didDrawPage: (d) => { drawHeader(); drawFooter(d.pageNumber); }
    });
    if (typeof doc.putTotalPages === 'function') doc.putTotalPages('{total}');

    const filename = 'Asset_Report_' + new Date().toISOString().split('T')[0] + '.pdf';
    doc.save(filename);
};


// =======================================================
// USER MANAGEMENT MODAL
// =======================================================
function openUserManagementModal() {
    const modal = document.getElementById('user-management-modal');
    fillRoleSelect();
    if (modal) {
        modal.style.display = 'flex';
        // Trigger opacity transition
        setTimeout(() => { modal.style.opacity = '1'; }, 10);
    }
}

function closeUserManagementModal() {
    const modal = document.getElementById('user-management-modal');
    if (modal) {
        modal.style.opacity = '0';
        setTimeout(() => {
            modal.style.display = 'none';
            document.getElementById('internal-register-form').reset();
            syncRegAccess();
        }, 300);
    }
}

// =======================================================
// SETTINGS TABS: Access Control | Login History (N online) | Work History
// History tabs are for the Super Admin (the server checks too: routes/audit.js).
// =======================================================
const auditUi = {
    tab: 'access', wired: false, usersLoaded: false, timer: null,
    logins: { page: 1, total: 0, pages: 1, requestId: 0, loadedOnce: false },
    work: { page: 1, total: 0, pages: 1, requestId: 0, loadedOnce: false }
};
const AUDIT_REFRESH_MS = 30 * 1000;

function setupSettingsTabs() {
    const isSuper = currentUserRole() === 'Super Admin';
    document.querySelectorAll('#settings-tabs [data-super]').forEach((b) => { b.hidden = !isSuper; });
    const tabs = document.getElementById('settings-tabs');
    if (tabs) tabs.hidden = !isSuper; // one tab alone is not worth a tab bar
    if (!isSuper) { showSettingsTab('access'); return; }
    if (!auditUi.wired) wireAuditUi();
    showSettingsTab(auditUi.tab);
    refreshOnlineBadge();
    startAuditLive();
}

function showSettingsTab(tab) {
    auditUi.tab = tab;
    document.querySelectorAll('#settings-tabs .st-tab').forEach((b) => {
        const on = b.dataset.tab === tab;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    document.querySelectorAll('#view-settings .st-pane').forEach((p) => { p.hidden = p.dataset.pane !== tab; });
    if (tab === 'logins') { loadAuditUsers(); loadLoginStats(); loadLoginHistory(); }
    if (tab === 'work') { loadAuditUsers(); loadWorkHistory(); }
}

function settingsOnScreen() {
    const view = document.getElementById('view-settings');
    return !document.hidden && !!view && view.style.display !== 'none' && currentUserRole() === 'Super Admin';
}

// Live: every 30 s while Settings is on screen (the badge on every tab, the open table too)
function startAuditLive() {
    if (auditUi.timer) return;
    const tick = () => {
        if (!settingsOnScreen()) return;
        refreshOnlineBadge();
        if (auditUi.tab === 'logins') { loadLoginStats(); loadLoginHistory({ silent: true }); }
        if (auditUi.tab === 'work') loadWorkHistory({ silent: true });
    };
    auditUi.timer = setInterval(tick, AUDIT_REFRESH_MS);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
}

// ---------- shared helpers ----------
const auditFmt = {
    time(d) {
        if (!d) return '—';
        const x = new Date(d);
        return x.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });
    },
    day(d) {
        if (!d) return '';
        const x = new Date(d), now = new Date();
        const y = new Date(now); y.setDate(now.getDate() - 1);
        if (x.toDateString() === now.toDateString()) return 'Today';
        if (x.toDateString() === y.toDateString()) return 'Yesterday';
        return x.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
    },
    full(d) {
        return d ? new Date(d).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true }) : '';
    },
    ago(d) {
        if (!d) return '';
        const s = Math.max(Math.round((Date.now() - new Date(d).getTime()) / 1000), 0);
        if (s < 45) return 'just now';
        const m = Math.round(s / 60);
        if (m < 60) return m + ' min ago';
        const h = Math.floor(m / 60);
        if (h < 24) return h + ' h ' + (m % 60) + ' min ago';
        return Math.floor(h / 24) + ' d ago';
    },
    duration(ms) {
        if (ms == null) return '—';
        const m = Math.floor(ms / 60000);
        if (m < 1) return '< 1 min';
        const h = Math.floor(m / 60), d = Math.floor(h / 24);
        if (d) return d + 'd ' + (h % 24) + 'h';
        return h ? h + 'h ' + (m % 60) + 'm' : m + ' min';
    }
};

// Local start / end of the chosen days, so "Today" means today in India, not in UTC
function auditDateParams(fromId, toId, params) {
    const from = document.getElementById(fromId).value;
    const to = document.getElementById(toId).value;
    if (from) params.set('from', new Date(from + 'T00:00:00').toISOString());
    if (to) params.set('to', new Date(to + 'T23:59:59.999').toISOString());
}

function auditAvatar(name) {
    const text = String(name || '?');
    let h = 0;
    for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
    const hues = [221, 262, 172, 330, 24, 199, 142, 291];
    const initials = text.replace(/[^A-Za-z0-9 ._-]/g, '').split(/[ ._-]+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || text[0].toUpperCase();
    return '<span class="lh-avatar" style="--h:' + hues[h % hues.length] + '">' + escapeHtml(initials.slice(0, 2)) + '</span>';
}

function auditUserCell(username, role) {
    const pretty = String(username || 'Unknown').replace(/[._-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    return '<div class="lh-user">' + auditAvatar(username) + '<div><div class="lh-name">' + escapeHtml(pretty) + '</div>' +
        '<div class="lh-handle">@' + escapeHtml(username || '?') + (role ? ' · ' + escapeHtml(role) : '') + '</div></div></div>';
}

async function loadAuditUsers() {
    if (auditUi.usersLoaded) return;
    try {
        const res = await fetch(API_URL + '/users', { cache: 'no-store' });
        if (!res.ok) return;
        const users = (await res.json()).filter((u) => u && u._id)
            .sort((a, b) => String(a.username).localeCompare(String(b.username)));
        ['lh-user', 'wh-user'].forEach((id) => {
            const sel = document.getElementById(id);
            if (!sel) return;
            const keep = sel.value;
            sel.innerHTML = '<option value="">All users</option>' + users.map((u) =>
                '<option value="' + escapeHtml(u._id) + '">' + escapeHtml(u.username) + ' (' + escapeHtml(u.role) + ')</option>').join('');
            sel.value = keep;
        });
        auditUi.usersLoaded = true;
    } catch (e) { /* the filter just keeps "All users" */ }
}

function stampUpdated(id, at) {
    const el = document.getElementById(id);
    if (el) {
        el.innerHTML = '<i class="fa-regular fa-clock"></i> Updated ' + escapeHtml(auditFmt.time(at || Date.now()));
        el.title = auditFmt.full(at || Date.now());
    }
}

function auditError(tbody, cols, err) {
    tbody.innerHTML = '<tr><td colspan="' + cols + '" class="inventory-empty" style="color:#dc2626;"><i class="fa-solid fa-circle-exclamation"></i> ' +
        escapeHtml(err.message || 'Could not load.') + '</td></tr>';
}

// ---------- Login History ----------
const LOGIN_STATUS = {
    online: { label: 'Online', cls: 'online' },
    idle: { label: 'Signed in · tab not active', cls: 'idle' },
    closed: { label: 'Closed without logout', cls: 'closed' },
    logged_out: { label: 'Logged out', cls: 'out' },
    ended: { label: 'Signed out', cls: 'ended' },
    expired: { label: 'Session expired', cls: 'expired' },
    failed: { label: 'Failed sign-in', cls: 'failed' }
};
const END_REASON = {
    password_reset: 'Signed out: admin set a temporary password',
    password_changed: 'Signed out: password changed on another sign-in',
    blocked: 'Signed out: account blocked by admin',
    deleted: 'Signed out: login removed by admin'
};
const FAIL_REASON = {
    wrong_password: 'Wrong password', unknown_user: 'No such username', blocked: 'Blocked account tried to sign in',
    temp_expired: 'Temporary password expired'
};

function loginDetails(r) {
    switch (r.status) {
        case 'online': return '<i class="fa-solid fa-laptop-code"></i> Working on <strong>' + escapeHtml(r.lastPage || 'Dashboard') + '</strong>';
        case 'idle': {
            const mins = Math.max(Math.floor((Date.now() - new Date(r.lastSeenAt).getTime()) / 60000), 3);
            return '<i class="fa-regular fa-eye-slash"></i> No open tab has checked in for ' + escapeHtml(auditFmt.duration(mins * 60000).replace('< 1 min', '3+ min')) +
                (r.lastPage ? '<div class="lh-muted">Last on ' + escapeHtml(r.lastPage) + '</div>' : '');
        }
        case 'closed': return '<i class="fa-solid fa-window-close"></i> Browser/tab closed without Logout' + (r.lastPage ? '<div class="lh-muted">Last on ' + escapeHtml(r.lastPage) + '</div>' : '');
        case 'logged_out': return '<i class="fa-solid fa-right-from-bracket"></i> Signed out with the Logout button';
        case 'ended': return '<i class="fa-solid fa-user-lock"></i> ' + escapeHtml(END_REASON[r.endReason] || 'Signed out by the system');
        case 'expired': return '<i class="fa-regular fa-hourglass"></i> 24-hour sign-in ran out without Logout';
        case 'failed': return '<i class="fa-solid fa-circle-xmark"></i> ' + escapeHtml(FAIL_REASON[r.failReason] || r.failReason || 'Sign-in refused');
        default: return '';
    }
}

function loginEndCell(r) {
    if (r.status === 'failed') return '<span class="lh-muted">—</span>';
    if (r.status === 'online' || r.status === 'idle') {
        return '<div class="lh-when">Last seen ' + escapeHtml(auditFmt.ago(r.lastSeenAt)) + '</div><div class="lh-muted">' + escapeHtml(auditFmt.time(r.lastSeenAt)) + ' · still signed in</div>';
    }
    const end = r.endAt || r.lastSeenAt;
    return '<div class="lh-when">' + escapeHtml(auditFmt.time(end)) + '</div><div class="lh-muted">' + escapeHtml(auditFmt.day(end)) + '</div>';
}

function loginRow(r) {
    const st = LOGIN_STATUS[r.status] || { label: r.status, cls: 'out' };
    const live = r.status === 'online';
    return '<tr class="lh-row is-' + st.cls + '">' +
        '<td>' + auditUserCell(r.username, r.role) + '</td>' +
        '<td><span class="lh-badge is-' + st.cls + '">' + (live ? '<span class="live-dot"></span>' : '') + escapeHtml(st.label) + '</span></td>' +
        '<td title="' + escapeHtml(auditFmt.full(r.loginAt)) + '"><div class="lh-when">' + escapeHtml(auditFmt.time(r.loginAt)) + '</div><div class="lh-muted">' + escapeHtml(auditFmt.day(r.loginAt)) + '</div></td>' +
        '<td>' + loginEndCell(r) + '</td>' +
        '<td>' + (r.durationMs == null ? '<span class="lh-muted">—</span>' : '<span class="lh-dur' + (live ? ' is-live' : '') + '">' + escapeHtml(auditFmt.duration(r.durationMs)) + (live ? ' · ongoing' : '') + '</span>') + '</td>' +
        '<td><div class="lh-device"><i class="fa-solid ' + (/Android|iPhone|iPad/i.test(r.device || '') ? 'fa-mobile-screen' : 'fa-display') + '"></i> ' + escapeHtml(r.device || 'Unknown device') + '</div>' +
        '<div class="lh-ip">' + escapeHtml(r.ip || '—') + '</div></td>' +
        '<td class="lh-details">' + loginDetails(r) + '</td>' +
        '</tr>';
}

function loginParams(page, limit) {
    const params = new URLSearchParams({ page: String(page), limit: String(limit) });
    const q = document.getElementById('lh-q').value.trim();
    const user = document.getElementById('lh-user').value;
    const status = document.getElementById('lh-status').value;
    if (q) params.set('q', q);
    if (user) params.set('user', user);
    if (status) params.set('status', status);
    auditDateParams('lh-from', 'lh-to', params);
    return params;
}

async function loadLoginStats() {
    const since = new Date(); since.setHours(0, 0, 0, 0);
    try {
        const res = await fetch(API_URL + '/audit/logins/stats?since=' + encodeURIComponent(since.toISOString()), { cache: 'no-store' });
        if (!res.ok) throw new Error(await apiErrorMessage(res, 'Could not load.'));
        const s = await res.json();
        const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = fmtListCount(v); };
        set('lh-stat-online', s.onlineUsers);
        set('lh-stat-signins', s.signInsToday);
        set('lh-stat-users', s.usersToday);
        set('lh-stat-failed', s.failedToday);
        document.querySelector('.lh-stat.is-failed').classList.toggle('has-alert', s.failedToday > 0);
        paintOnlineBadge(s.onlineUsers);
    } catch (e) { /* cards keep the last numbers */ }
}

function paintOnlineBadge(n) {
    const badge = document.getElementById('st-online-badge');
    if (!badge) return;
    badge.querySelector('b').textContent = fmtListCount(n);
    badge.classList.toggle('is-zero', !n);
}

async function refreshOnlineBadge() {
    if (auditUi.tab === 'logins') return; // loadLoginStats paints it
    const since = new Date(); since.setHours(0, 0, 0, 0);
    try {
        const res = await fetch(API_URL + '/audit/logins/stats?since=' + encodeURIComponent(since.toISOString()), { cache: 'no-store' });
        if (res.ok) paintOnlineBadge((await res.json()).onlineUsers);
    } catch (e) { /* ignore */ }
}

async function loadLoginHistory(opts = {}) {
    const tbody = document.getElementById('lh-body');
    if (!tbody) return;
    const state = auditUi.logins;
    const requestId = ++state.requestId;
    const release = state.loadedOnce ? holdTableWhileLoading(tbody) : null;
    if (opts.silent && release) { tbody.style.opacity = ''; } // live refresh: no dimming
    try {
        const res = await fetch(API_URL + '/audit/logins?' + loginParams(state.page, LIST_PAGE_SIZE), { cache: 'no-store' });
        if (!res.ok) throw new Error(await apiErrorMessage(res, 'Could not load login history.'));
        const data = await res.json();
        if (requestId !== state.requestId) return;
        Object.assign(state, { total: data.total, pages: data.pages, page: data.page, loadedOnce: true });
        tbody.innerHTML = data.items.length ? data.items.map(loginRow).join('')
            : '<tr><td colspan="7" class="inventory-empty"><i class="fa-solid fa-user-clock"></i> No sign-ins match these filters.' +
              '<div class="lh-muted" style="margin-top:6px;">Sessions are recorded from the first sign-in after this update.</div></td></tr>';
        document.getElementById('lh-count').textContent = fmtListCount(data.total) + ' record' + (data.total === 1 ? '' : 's');
        renderListPager('lh-pager', tbody, state, 'sign-ins', (p) => { state.page = p; loadLoginHistory(); });
        stampUpdated('lh-updated', data.generatedAt);
    } catch (err) {
        if (requestId === state.requestId && !opts.silent) auditError(tbody, 7, err);
    } finally {
        if (release && requestId === state.requestId) release();
    }
}

// ---------- Work History ----------
const WORK_ACTION = {
    'asset.create': { label: 'Added asset', icon: 'fa-plus', cls: 'add' },
    'asset.update': { label: 'Edited asset', icon: 'fa-pen', cls: 'edit' },
    'asset.delete': { label: 'Deleted asset', icon: 'fa-trash', cls: 'del' },
    'asset.import': { label: 'Excel import', icon: 'fa-file-import', cls: 'io' },
    'asset.export': { label: 'Export', icon: 'fa-file-export', cls: 'io' },
    'user.create': { label: 'Login created', icon: 'fa-user-plus', cls: 'add' },
    'user.temp_password': { label: 'Temp password', icon: 'fa-key', cls: 'warn' },
    'user.password_set': { label: 'Password set', icon: 'fa-lock', cls: 'edit' },
    'user.access': { label: 'Custom access', icon: 'fa-sliders', cls: 'edit' },
    'user.block': { label: 'Blocked', icon: 'fa-ban', cls: 'del' },
    'user.unblock': { label: 'Unblocked', icon: 'fa-unlock', cls: 'add' },
    'user.delete': { label: 'Login removed', icon: 'fa-user-xmark', cls: 'del' },
    'role.update': { label: 'Role permissions', icon: 'fa-user-shield', cls: 'warn' }
};

// "Status: In Stock → In Use | Rental Charges: — → 1500" becomes one line per field
function workDetails(text) {
    const parts = String(text || '').split(' | ').filter(Boolean);
    if (!parts.length) return '<span class="lh-muted">—</span>';
    return parts.map((p) => {
        const m = p.match(/^([^:]{1,40}): (.*) → (.*)$/);
        if (!m) return '<div>' + escapeHtml(p) + '</div>';
        return '<div class="wh-change"><span class="wh-field">' + escapeHtml(m[1]) + '</span> <s>' + escapeHtml(m[2]) + '</s> <i class="fa-solid fa-arrow-right-long"></i> <b>' + escapeHtml(m[3]) + '</b></div>';
    }).join('');
}

function workRow(r) {
    const a = WORK_ACTION[r.action] || { label: r.action, icon: 'fa-circle-dot', cls: 'edit' };
    return '<tr>' +
        '<td title="' + escapeHtml(auditFmt.full(r.at)) + '"><div class="lh-when">' + escapeHtml(auditFmt.time(r.at)) + '</div><div class="lh-muted">' + escapeHtml(auditFmt.day(r.at)) + '</div></td>' +
        '<td>' + auditUserCell(r.username, r.role) + '</td>' +
        '<td><span class="wh-badge is-' + a.cls + '"><i class="fa-solid ' + a.icon + '"></i> ' + escapeHtml(a.label) + '</span></td>' +
        '<td><strong>' + escapeHtml(r.target || '—') + '</strong></td>' +
        '<td class="lh-details">' + workDetails(r.details) + '</td>' +
        '<td><span class="lh-ip">' + escapeHtml(r.ip || '—') + '</span></td>' +
        '</tr>';
}

function workParams(page, limit) {
    const params = new URLSearchParams({ page: String(page), limit: String(limit) });
    const q = document.getElementById('wh-q').value.trim();
    const user = document.getElementById('wh-user').value;
    const action = document.getElementById('wh-action').value;
    if (q) params.set('q', q);
    if (user) params.set('user', user);
    if (action) params.set('action', action);
    auditDateParams('wh-from', 'wh-to', params);
    return params;
}

async function loadWorkHistory(opts = {}) {
    const tbody = document.getElementById('wh-body');
    if (!tbody) return;
    const state = auditUi.work;
    const requestId = ++state.requestId;
    const release = state.loadedOnce ? holdTableWhileLoading(tbody) : null;
    if (opts.silent && release) { tbody.style.opacity = ''; }
    try {
        const res = await fetch(API_URL + '/audit/activity?' + workParams(state.page, LIST_PAGE_SIZE), { cache: 'no-store' });
        if (!res.ok) throw new Error(await apiErrorMessage(res, 'Could not load work history.'));
        const data = await res.json();
        if (requestId !== state.requestId) return;
        Object.assign(state, { total: data.total, pages: data.pages, page: data.page, loadedOnce: true });
        tbody.innerHTML = data.items.length ? data.items.map(workRow).join('')
            : '<tr><td colspan="6" class="inventory-empty"><i class="fa-solid fa-clipboard-list"></i> No work matches these filters.' +
              '<div class="lh-muted" style="margin-top:6px;">Work is recorded from this update onwards.</div></td></tr>';
        document.getElementById('wh-count').textContent = fmtListCount(data.total) + ' entr' + (data.total === 1 ? 'y' : 'ies');
        renderListPager('wh-pager', tbody, state, 'entries', (p) => { state.page = p; loadWorkHistory(); });
        stampUpdated('wh-updated', data.generatedAt);
    } catch (err) {
        if (requestId === state.requestId && !opts.silent) auditError(tbody, 6, err);
    } finally {
        if (release && requestId === state.requestId) release();
    }
}

// ---------- CSV export (whatever the filters show, up to 20,000 rows) ----------
function csvCell(v) {
    const text = String(v == null ? '' : v);
    // A cell starting with = + - @ would run as a formula in Excel
    const safe = /^[=+\-@\t\r]/.test(text) ? "'" + text : text;
    return '"' + safe.replace(/"/g, '""') + '"';
}

async function exportAuditCsv(kind, btn) {
    const isLogin = kind === 'logins';
    const original = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Exporting…';
    try {
        const rows = [];
        for (let page = 1; page <= 40; page++) {
            const params = isLogin ? loginParams(page, 500) : workParams(page, 500);
            const res = await fetch(API_URL + (isLogin ? '/audit/logins?' : '/audit/activity?') + params, { cache: 'no-store' });
            if (!res.ok) throw new Error(await apiErrorMessage(res, 'Export failed.'));
            const data = await res.json();
            rows.push(...data.items);
            if (page >= data.pages) break;
        }
        if (!rows.length) { showToast('Nothing to export for these filters.', 'error'); return; }
        const plain = (html) => { const d = document.createElement('div'); d.innerHTML = html.replace(/<div/g, ' · <div'); return d.textContent.replace(/\s+/g, ' ').trim(); };
        const header = isLogin
            ? ['Username', 'Role', 'Status', 'Login', 'Logout / Last seen', 'Duration', 'Device', 'IP', 'Details']
            : ['Time', 'Done by', 'Role', 'Action', 'Item', 'Details', 'IP'];
        const lines = rows.map((r) => isLogin
            ? [r.username, r.role, (LOGIN_STATUS[r.status] || {}).label || r.status, auditFmt.full(r.loginAt),
                r.status === 'failed' ? '' : auditFmt.full(r.endAt || r.lastSeenAt), r.durationMs == null ? '' : auditFmt.duration(r.durationMs),
                r.device, r.ip, plain(loginDetails(r))]
            : [auditFmt.full(r.at), r.username, r.role, (WORK_ACTION[r.action] || {}).label || r.action, r.target, r.details, r.ip]);
        const csv = '﻿' + [header, ...lines].map((l) => l.map(csvCell).join(',')).join('\r\n');
        const stamp = new Date().toISOString().slice(0, 10);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
        a.download = (isLogin ? 'login-history-' : 'work-history-') + stamp + '.csv';
        document.body.appendChild(a);
        a.click();
        setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
        showToast('Exported ' + fmtListCount(rows.length) + ' rows.');
    } catch (err) {
        showToast(err.message || 'Export failed.', 'error');
    } finally {
        btn.disabled = false;
        btn.innerHTML = original;
    }
}

function wireAuditUi() {
    auditUi.wired = true;
    document.getElementById('settings-tabs').addEventListener('click', (e) => {
        const b = e.target.closest('.st-tab');
        if (b && !b.hidden && b.dataset.tab !== auditUi.tab) showSettingsTab(b.dataset.tab);
    });
    const wire = (prefix, state, load, extra) => {
        const reload = () => { state.page = 1; load(); };
        let t = null;
        document.getElementById(prefix + '-q').addEventListener('input', () => { clearTimeout(t); t = setTimeout(reload, 300); });
        document.getElementById(prefix + '-q').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.target.value = ''; reload(); } });
        [prefix + '-user', prefix + '-' + extra, prefix + '-from', prefix + '-to'].forEach((id) =>
            document.getElementById(id).addEventListener('change', reload));
        document.getElementById(prefix + '-clear').addEventListener('click', () => {
            [prefix + '-q', prefix + '-user', prefix + '-' + extra, prefix + '-from', prefix + '-to'].forEach((id) => { document.getElementById(id).value = ''; });
            reload();
        });
        document.getElementById(prefix + '-refresh').addEventListener('click', (e) => {
            const icon = e.currentTarget.querySelector('i');
            icon.classList.add('fa-spin');
            setTimeout(() => icon.classList.remove('fa-spin'), 600);
            if (prefix === 'lh') loadLoginStats();
            load();
        });
        document.getElementById(prefix + '-export').addEventListener('click', (e) => exportAuditCsv(prefix === 'lh' ? 'logins' : 'work', e.currentTarget));
    };
    wire('lh', auditUi.logins, loadLoginHistory, 'status');
    wire('wh', auditUi.work, loadWorkHistory, 'action');
}
