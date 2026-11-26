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
        
        // If it's a mutation (POST, PUT, DELETE), clear the cache
        if (options.method && ['POST', 'PUT', 'DELETE'].includes(options.method.toUpperCase())) {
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

function currentUserRole() {
    try {
        return (JSON.parse(localStorage.getItem('user')) || {}).role || '';
    } catch (e) {
        return '';
    }
}

function handleRouting() {
    let hash = window.location.hash || '#index';
    const userStr = localStorage.getItem('user');

    if (!userStr && !window.location.pathname.includes('auth.html')) {
        window.location.href = 'auth.html';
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
                const roleObj = roles.find(r => r.name === user.role);
                const allowedPages = roleObj ? roleObj.permissions : ['index.html'];

                // Map hash to html page name for permission checking
                let pageName = hash.substring(1) + '.html';
                if (hash === '#index') pageName = 'index.html';

                // Check if they are allowed to access this route
                if (!allowedPages.includes(pageName) && !allowedPages.includes('*')) {
                    showToast(`Access Denied! As a ${user.role}, you cannot view this.`, 'error');
                    window.location.hash = '#index';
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
        if (window.location.hash === '#reports') {
            if (typeof renderReports === 'function') renderReports();
        } else {
            window.location.hash = '#reports'; // router loads the data and applies the search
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
            body = '<div class="search-dropdown-empty"><i class="fa-solid fa-magnifying-glass" style="margin-right:6px;"></i>No assets or software match “' + esc(q) + '”.</div>';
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
        if (!window.location.pathname.includes('auth.html')) {
            window.location.href = 'auth.html';
        }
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
                const roleObj = roles.find(r => r.name === userRole);
                const allowedPages = roleObj ? roleObj.permissions : ['index.html'];
                window.userPermissions = allowedPages;

                // Asset Master save and Excel import both add assets
                const canAddAssets = allowedPages.includes('*') || allowedPages.includes('assets.html');
                const saveAssetBtn = document.getElementById('save-asset-btn');
                if (saveAssetBtn) saveAssetBtn.style.display = canAddAssets ? 'inline-block' : 'none';
                const importBtn = document.getElementById('import-excel-btn');
                if (importBtn) importBtn.hidden = !canAddAssets;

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

// Logout User globally
function logoutUser() {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    window.location.href = 'auth.html';
}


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

// One palette for every chart, so a status keeps its colour everywhere
const CHART_THEME = {
    text: '#5b6472',
    ink: '#0f172a',
    grid: 'rgba(15, 23, 42, 0.06)',
    font: "'Inter', system-ui, sans-serif",
    series: ['#4f46e5', '#0ea5e9', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899', '#14b8a6', '#f97316', '#64748b', '#84cc16'],
    status: {
        'In Use': '#4f46e5',
        'In Stock': '#10b981',
        'Under Repair': '#f59e0b',
        'Returned': '#0ea5e9',
        'Damaged': '#f97316',
        'Lost': '#ef4444',
        'Scrapped': '#94a3b8'
    },
    added: '#10b981',
    allocated: '#4f46e5',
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

    const promise = loadDashboard(query, silent).finally(() => {
        if (dashboardRequest && dashboardRequest.promise === promise) dashboardRequest = null;
    });
    dashboardRequest = { query, promise };
    return promise;
}

// Other screens call this after adding, allocating or returning an asset
window.fetchDashboardStats = () => initDashboard({ silent: true });

async function loadDashboard(query, silent) {
    if (!silent) {
        const loadingRow = '<tr><td colspan="6" style="text-align: center; padding: 20px;"><i class="fa-solid fa-spinner fa-spin" style="margin-right:8px; color:var(--primary);"></i>Loading...</td></tr>';
        ['recent-activities-body'].forEach((id) => {
            const body = document.getElementById(id);
            if (body) body.innerHTML = loadingRow;
        });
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
        setDashboardLiveStatus(true, data.generatedAt);
    } catch (error) {
        console.error('Backend connection error:', error);
        setDashboardLiveStatus(false);
        if (silent) return; // keep the last good numbers when a background refresh fails

        // Clean empty state if DB fails (No mock data as per user request)
        ['kpi-total', 'kpi-in-use', 'kpi-in-stock', 'kpi-software', 'kpi-monitors', 'kpi-printers'].forEach((id) => {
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

    const software = typeTotals('software');
    const monitors = typeTotals('monitor', 'monitors');
    const printers = typeTotals('printer', 'printers');

    dashText('kpi-total', fmtCount(kpis.totalAssets));
    dashText('kpi-in-use', fmtCount(kpis.inUse));
    dashText('kpi-in-stock', fmtCount(kpis.inStock));
    dashText('kpi-software', fmtCount(software.count));
    dashText('kpi-monitors', fmtCount(monitors.count));
    dashText('kpi-printers', fmtCount(printers.count));

    renderOwnershipCounts(data.ownershipCounts);
    renderKpiBreakdown(kpis, data.ownershipCounts, types, { software, monitors, printers });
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
    // Software licences are VPEL's own, so on the All tab the card just says "VPEL N".
    // The Rental half only appears if a licence really is marked Rental, so the line
    // can never disagree with the number printed above it.
    const softwareLine = (value, rental) => {
        const shown = Number(value) || 0;
        const rentalPart = Math.min(Math.max(Number(rental) || 0, 0), shown);
        if (scope !== 'All' || rentalPart > 0) return splitLine(shown, rentalPart);
        return 'VPEL <strong>' + fmtCount(shown) + '</strong> · ' + shareText(shown, total) + ' of total';
    };
    dashHtml('kpi-software-sub', softwareLine(deviceCounts.software.count, deviceCounts.software.rental));
    dashHtml('kpi-monitors-sub', splitLine(deviceCounts.monitors.count, deviceCounts.monitors.rental));
    dashHtml('kpi-printers-sub', splitLine(deviceCounts.printers.count, deviceCounts.printers.rental));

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
    const total = kpis.totalAssets || sumValues(statuses.map((s) => s.count));

    renderDeviceTypeChart(charts.assetsByDeviceType || [], total);
    renderStatusChart(statuses, total);
    renderTrendChart(charts.trendData);
    renderUtilizationChart(statuses, kpis);
}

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

function renderDeviceTypeChart(allTypes, grandTotal) {
    const types = (allTypes || []).filter((t) => !isHiddenDeviceType(t));
    const hidden = (allTypes || []).filter(isHiddenDeviceType);
    const hiddenCount = sumValues(hidden.map((t) => t.count));
    // Counts, shares and the figure in the middle are all measured against what the chart
    // actually draws, so the slices always add up to 100% instead of to a hidden remainder.
    const total = sumValues(types.map((t) => t.count));
    const hasData = types.length > 0 && total > 0;
    const colors = types.map((_, i) => CHART_THEME.series[i % CHART_THEME.series.length]);

    const chart = upsertChart('deviceType', 'deviceTypeChart', {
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

    const legend = document.getElementById('device-type-legend');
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
    dashText('device-type-total', fmtCount(total));

    const typeLine = hasData ? `${types.length} type${types.length === 1 ? '' : 's'}` : '—';
    dashText('device-type-meta', hiddenCount
        ? `${typeLine} · excl. mouse & keyboard (${fmtCount(hiddenCount)})`
        : typeLine);

    // Spell the exclusion out on hover, against the register total the cards show
    const centre = document.getElementById('device-type-total');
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
function renderStatusChart(statuses, total) {
    const labels = statuses.map((s) => s._id);
    const counts = statuses.map((s) => s.count);

    upsertChart('status', 'statusChart', {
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
    dashText('status-meta', total > 0 ? `${active} of ${statuses.length} statuses in use` : 'No assets');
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

    // Legend clicks show / hide a device type slice
    const legend = document.getElementById('device-type-legend');
    if (legend) {
        legend.addEventListener('click', (e) => {
            const item = e.target.closest('li[data-index]');
            const chart = dashboardCharts.deviceType;
            if (!item || !chart) return;
            const index = Number(item.dataset.index);
            chart.toggleDataVisibility(index);
            chart.update();
            item.classList.toggle('is-off', !chart.getDataVisibility(index));
        });
    }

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

// Run on load
document.addEventListener('DOMContentLoaded', () => {
    if (document.getElementById('kpi-total')) {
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
const DEVICE_TYPE_LIST = ['Laptop', 'Desktop', 'Server', 'Printer', 'Monitor', 'Software'];
// Only these get the Processor / RAM / Storage / OS section on the Add Asset form
const DEVICE_TYPES_WITH_CONFIG = ['Laptop', 'Desktop', 'Server'];

function fillDeviceTypeControls() {
    const select = document.getElementById('deviceType');
    if (select && select.dataset.filled !== '1') {
        const current = select.value || 'Laptop';
        select.innerHTML = DEVICE_TYPE_LIST.map(t => '<option value="' + escapeHtml(t) + '">' + escapeHtml(t) + '</option>').join('');
        select.value = DEVICE_TYPE_LIST.includes(current) ? current : 'Laptop';
        select.dataset.filled = '1';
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
    group.hidden = !isRental;
    if (!isRental && input) input.value = '';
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
        assignedBy: document.getElementById('assignedBy') ? document.getElementById('assignedBy').value.trim() : ''
    };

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

            window.location.hash = '#index';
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
        tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;padding:40px;color:var(--text-muted);">No assets found for this filter.</td></tr>';
        return;
    }

    tbody.innerHTML = assets.map(asset => {
        try {
            const status = getWarrantyStatus(asset);
            const expiry = new Date(asset.warrantyEndDate);
            const daysLeft = getDaysLeft(asset.warrantyEndDate);

            let badgeClass = 'valid';
            let badgeText = 'Active';
            if (status === 'expired') { badgeClass = 'expired'; badgeText = 'Expired'; }
            if (status === 'expiring') { badgeClass = 'expiring'; badgeText = 'Expiring Soon'; }
            if (status === 'no-date') { badgeClass = 'no-date'; badgeText = 'No Warranty Info'; }

            return '<tr data-status="' + status + '">' +
                '<td style="padding:16px;border-bottom:1px solid var(--border-soft);"><strong>' + escapeHtml(asset.assetTagNumber || 'N/A') + '</strong><br><small style="color:var(--text-muted);">' + escapeHtml(asset.serialNumber || '') + '</small></td>' +
                '<td style="padding:16px;border-bottom:1px solid var(--border-soft);">' + escapeHtml(asset.deviceType || 'N/A') + (asset.make ? ' <span style="color:var(--text-muted);">(' + escapeHtml(asset.make) + ')</span>' : '') + '</td>' +

                '<td style="padding:16px;border-bottom:1px solid var(--border-soft);"><div style="display:flex; flex-direction:column; gap:4px;"><span>' + (expiry && !isNaN(expiry.getTime()) ? expiry.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '-') + '</span><span style="font-size:0.75rem; color:var(--text-muted); font-weight:500; background:#f1f5f9; padding:2px 6px; border-radius:4px; width:fit-content;">' + daysLeft + '</span></div></td>' +
                '<td style="padding:16px;border-bottom:1px solid var(--border-soft);"><span class="warranty-badge ' + badgeClass + '">' + badgeText + '</span></td>' +
                '<td style="padding:16px;border-bottom:1px solid var(--border-soft);"><button class="vendor-btn" data-tag="' + escapeHtml(asset.assetTagNumber || '') + '" data-manager="' + escapeHtml(asset.vendorName || '') + '" data-user="' + escapeHtml(asset.assignedToName || '') + '" onclick="contactManager(this.dataset)"><i class="fa-solid fa-user-tie"></i> Contact Manager</button>' +
                '<div style="margin-top:4px;font-size:.75rem;color:var(--text-muted);">' + (asset.vendorName ? escapeHtml(asset.vendorName) : 'Manager not set') + '</div></td></tr>';
        } catch (err) {
            return '<tr><td colspan="5" style="color:red; padding:10px;">Error rendering asset ' + escapeHtml(asset.assetTagNumber) + ': ' + escapeHtml(err.message) + '</td></tr>';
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
const warrantyState = { page: 1, total: 0, pages: 1, requestId: 0 };

async function loadWarrantyData() {
    warrantyState.page = 1;
    const statsPromise = loadWarrantyStats();
    await Promise.all([statsPromise, loadWarrantyPage()]);
}

async function loadWarrantyStats() {
    const ids = ['kpi-expiring', 'kpi-expired', 'kpi-valid', 'kpi-total-tracked'];
    try {
        const response = await fetch(API_URL + '/assets/warranty-stats' + assetListQuery({}));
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
    tbody.innerHTML = '<tr><td colspan="5" style="text-align: center; padding: 40px;"><i class="fa-solid fa-spinner fa-spin" style="font-size: 2rem; color: var(--primary);"></i><br><br>Loading warranty data...</td></tr>';
    try {
        const params = { warranty: currentFilter === 'all' ? '' : currentFilter };
        const result = await fetchAssetPage(params, warrantyState.page);
        if (requestId !== warrantyState.requestId) return;
        Object.assign(warrantyState, { page: result.page, total: result.total, pages: result.pages });
        allAssets = result.items;
        renderTable(result.items);
        renderListPager('warranty-pager', tbody, warrantyState, 'assets', (page) => {
            warrantyState.page = page;
            loadWarrantyPage();
        });
    } catch (err) {
        if (requestId !== warrantyState.requestId) return;
        console.error(err);
        showToast(err.message || 'Database loading failed. Is the backend running?', 'error');
        tbody.innerHTML =
            '<tr><td colspan="5" style="text-align:center;padding:40px;color:#C0392B;"><i class="fa-solid fa-circle-exclamation"></i> Failed to load data. Is the backend running?</td></tr>';
        renderListPager('warranty-pager', tbody, { page: 1, pages: 1, total: 0 }, 'assets', null);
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
            (canEdit ? '<button class="icon-action" title="Edit" onclick="openEditModal(\'' + id + '\')"><i class="fa-solid fa-pen"></i></button>' : '') +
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
    fetchRoles();

    // Creating logins is Super Admin only
    const addLoginBtn = document.getElementById('add-login-btn');
    if (addLoginBtn) addLoginBtn.hidden = currentUserRole() !== 'Super Admin';
}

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
                    body: JSON.stringify({ username, role, password })
                });

                const data = await response.json().catch(() => ({}));

                if (response.ok) {
                    const created = (data.user && data.user.username) || username.toLowerCase();
                    showToast(`User "${created}" created. They can now sign in with this username and password.`, 'success');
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
            roles.forEach(r => {
                rolesCache[r.name] = r.permissions;
                window.roleUsersCache[r.name] = r.assignedUsers || [];
            });

            // Roles and their users are managed by a Super Admin only
            const isSuperAdmin = currentUserRole() === 'Super Admin';
            roles.forEach(role => {
                const count = role.userCount !== undefined ? role.userCount : 0;
                const permsText = role.permissions.includes('*') ? 'Full access' : `${role.permissions.length} pages allowed`;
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
    document.getElementById('editing-role-name').innerHTML = '<i class="fa-solid fa-user-shield" style="color: var(--red-primary);"></i> Editing Permissions for: ' + escapeHtml(roleName);

    // Super Admin always has every permission; only its users can be managed here
    const fixedRole = roleName === 'Super Admin';
    const currentPerms = rolesCache[roleName] || [];
    document.querySelectorAll('.perm-checkbox').forEach(cb => {
        cb.checked = fixedRole || currentPerms.includes('*') || currentPerms.includes(cb.value);
        cb.disabled = fixedRole;
    });
    const savePermsBtn = document.getElementById('save-role-perms-btn');
    if (savePermsBtn) savePermsBtn.hidden = fixedRole;

    const assignedUsers = window.roleUsersCache ? (window.roleUsersCache[roleName] || []) : [];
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

                usersContainer.innerHTML += `
                    <div style="display: flex; align-items: center; justify-content: space-between; padding: 10px 15px; background: ${isBlocked ? '#fff1f2' : '#fff'}; border: 1px solid ${isBlocked ? '#fecdd3' : '#e2e8f0'}; border-radius: 6px; transition: 0.2s;">
                        <div style="display: flex; align-items: center; gap: 10px; opacity: ${isBlocked ? '0.6' : '1'};">
                            <i class="fa-solid fa-user-circle" style="color: #94a3b8; font-size: 1.5rem;"></i>
                            <div>
                                <div style="font-weight: 600; color: #334155; font-size: 0.95rem;">${escapeHtml(u.username || 'User')} ${isBlocked ? '<span style="color:#ef4444; font-size:0.75rem; margin-left:5px;"><i class="fa-solid fa-lock"></i> Blocked</span>' : ''}</div>
                            </div>
                        </div>
                        <div>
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

    try {
        const response = await fetch(API_URL + '/roles/' + encodeURIComponent(currentEditingRole), {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ permissions: newPerms })
        });

        if (response.ok) {
            showToast('Permissions saved successfully!', 'success');
            rolesCache[currentEditingRole] = newPerms;
            cancelRoleEdit();
            if (currentEditingRow) {
                currentEditingRow.cells[1].innerHTML = `<span style="color:var(--text-muted);">${newPerms.length} pages allowed</span>`;
            }
        } else {
            showToast(await apiErrorMessage(response, 'Failed to save permissions.'), 'error');
        }
    } catch (err) {
        console.error('Error updating role:', err);
        showToast('Server error while saving.', 'error');
    }
}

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
    'Software': a => kpiType(a) === 'software',
    'Monitors': a => kpiType(a) === 'monitor' || kpiType(a) === 'monitors',
    'Printers': a => kpiType(a) === 'printer' || kpiType(a) === 'printers'
};
// Device type filter only makes sense where a card mixes several types
const KPI_DEVICE_FILTER_CATEGORIES = ['Total', 'In Use', 'In Stock'];
const KPI_TITLES = {
    'Total': 'Total IT Assets', 'In Use': 'Assets In Use', 'In Stock': 'Assets In Stock',
    'Software': 'Software Licenses', 'Monitors': 'Total Monitors', 'Printers': 'Total Printers'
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
    return DEVICE_TYPE_LIST.map(label => {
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
        .concat([isSoftware ? 'Software Name' : 'Make & Model', 'Assign Date', 'Valid Date', 'Remark', 'Status', 'Employee Name', 'Emp ID', 'Manager Name'])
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
}
document.addEventListener('DOMContentLoaded', () => {
    const ownership = document.getElementById('edit-ownership');
    if (ownership) ownership.addEventListener('change', syncEditRentalField);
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
            sheetsHtml += '<p class="res-scroll-title">Detailed Breakdown (Laptops, Monitors, Software, etc):</p>';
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

function assetExportFilename(prefix) {
    const scope = window.currentOwnershipFilter && window.currentOwnershipFilter !== 'All'
        ? '_' + window.currentOwnershipFilter : '';
    return String(prefix).replace(/\s+/g, '_') + scope + '_' + new Date().toISOString().split('T')[0] + '.xlsx';
}

// rows are plain asset records
function exportAssetsWorkbook(rows, prefix) {
    const body = rows.map(exportRow);
    downloadExcel(assetExportFilename(prefix), 'Asset Register', ASSET_EXPORT_COLUMNS, body);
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
        const rows = await fetchAssetsForExport(params);
        if (!rows.length) {
            showToast(emptyMessage, 'warning');
            return false;
        }
        if (rows.length > EXCEL_STYLED_ROW_LIMIT) {
            showToast('Writing ' + fmtListCount(rows.length) + ' rows — this can take up to a minute…', 'info');
            await new Promise(resolve => setTimeout(resolve, 50)); // let the message paint first
        }
        exportAssetsWorkbook(rows, prefix);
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
    const hasFilters = Object.values(reportsFilterParams()).some(Boolean);
    return exportFromServer(reportsFilterParams(), 'Asset_Register',
        hasFilters ? 'No assets match the current filters — clear them and try again.' : 'There are no assets in the register yet.');
};

// The Export Data dialog: the whole register for the selected ownership scope
window.exportData = async function (type) {
    if (type && type !== 'assets') return;
    const ok = await exportFromServer({}, 'Asset_Register', 'There are no assets in this ownership scope to export.');
    if (ok && typeof closeExportModal === 'function') closeExportModal();
};

// KPI popup: every record behind the open card that matches its filters
window.exportKpiData = function () {
    if (!kpiState.category) return;
    return exportFromServer(kpiFilterParams(), (window.currentKpiCategory || 'Assets') + '_Assets',
        'Nothing to export — no records match the current filters.');
};

// A PDF of tens of thousands of rows is thousands of pages and can crash the tab:
// past this many rows the user is pointed to Excel instead.
const PDF_MAX_ROWS = 3000;

window.exportReportsToPDF = async function () {
    if (!window.jspdf || !window.jspdf.jsPDF) {
        if (window.showToast) window.showToast('PDF Library not loaded yet. Please wait a moment.', 'error');
        return;
    }
    let data;
    try {
        showToast('Preparing PDF…', 'info');
        data = await fetchAssetsForExport(reportsFilterParams());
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
    const doc = new jsPDF({ orientation: 'landscape' });

    doc.setFontSize(18);
    doc.setTextColor(15, 23, 42);
    doc.text("Asset Inventory Report", 14, 22);

    doc.setFontSize(11);
    doc.setTextColor(100, 116, 139);
    doc.text("Generated on: " + new Date().toLocaleString(), 14, 30);

    // Same columns, same order as the Excel export - ASSET_EXPORT_COLUMNS is the
    // single source - and the same yellow header band. Blanks stay blank.
    const headers = [exportHeaders()];
    const body = data.map(item => exportRow(item).map(exportText));

    doc.autoTable({
        head: headers,
        body: body,
        startY: 35,
        theme: 'grid',
        styles: { fontSize: 8, cellPadding: 2.5, textColor: [31, 41, 55], valign: 'middle' },
        headStyles: { fillColor: [255, 212, 0], textColor: [31, 41, 55], fontStyle: 'bold', halign: 'center' },
        alternateRowStyles: { fillColor: [255, 251, 234] },
        columnStyles: { 0: { fontStyle: 'bold' }, 4: { halign: 'center' }, 5: { halign: 'center' }, 7: { halign: 'center' }, 11: { halign: 'center', fontStyle: 'bold' }, 12: { halign: 'right' } },
        margin: { top: 35 }
    });

    const filename = 'Asset_Report_' + new Date().toISOString().split('T')[0] + '.pdf';
    doc.save(filename);
};


// =======================================================
// USER MANAGEMENT MODAL
// =======================================================
function openUserManagementModal() {
    const modal = document.getElementById('user-management-modal');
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
        }, 300);
    }
}
