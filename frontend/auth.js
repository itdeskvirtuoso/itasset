// ==========================================
// LOGIN FLOW
// 1. Sign in  — username + password, checked by the server against MongoDB
//    (a TEMPORARY password from the admin leads to "set your new password" first)
// 2. Success  — greet the user, then open the dashboard
// A saved token is re-checked with /api/auth/me before the login is skipped.
// The address bar only ever shows "/" (no auth.html / index.html): after sign-in the
// itasset_app cookie tells the server's "/" to send the dashboard.
// ==========================================
var API_URL = (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') ? 'http://localhost:5000/api' : '/api';

// The address bar shows only the site: drop auth.html / #anything, also after in-page links
// "/" on the real server (localhost:5000, Vercel, Ubuntu). Under VS Code Live Server the
// folder is kept ("/frontend/") because that server can't answer "/" - the page name still goes.
const APP_BASE = location.pathname.replace(/[^/]*$/, '') || '/';
function cleanAddressBar() {
    if (location.pathname !== APP_BASE || location.hash || location.search) {
        try { history.replaceState(null, '', APP_BASE); } catch (e) { /* very old browser */ }
    }
}
cleanAddressBar();
window.addEventListener('hashchange', cleanAddressBar);

function setAppCookie(on) {
    const secure = location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = on
        ? 'itasset_app=1; Path=/; Max-Age=86400; SameSite=Lax' + secure
        : 'itasset_app=; Path=/; Max-Age=0; SameSite=Lax' + secure;
}

(function () {
    const STEPS = ['login', 'enter'];
    const $ = (id) => document.getElementById(id);
    let step = 'login';
    let newPass = null; // { changeToken, username } while choosing a new password

    // --- Step state: drives the guide badge (CSS) and the progress list ---
    function setStep(next) {
        step = next;
        document.body.dataset.step = next;
        const current = STEPS.indexOf(next === 'success' ? 'enter' : next);
        document.querySelectorAll('.auth-steps li').forEach((li) => {
            const i = STEPS.indexOf(li.dataset.step);
            li.classList.toggle('is-done', i < current || next === 'success');
            li.classList.toggle('is-current', i === current && next !== 'success');
            if (i === current) li.setAttribute('aria-current', 'step');
            else li.removeAttribute('aria-current');
        });
    }

    function swapPanel(from, to) {
        from.classList.add('is-leaving');
        setTimeout(() => {
            from.hidden = true;
            from.classList.remove('is-leaving');
            to.hidden = false;
            to.classList.remove('is-entering');
            void to.offsetWidth; // restart the entrance animation
            to.classList.add('is-entering');
        }, 250);
    }

    function setSubtitle(text) {
        const el = $('auth-subtitle');
        el.classList.add('is-fading');
        setTimeout(() => {
            el.textContent = text;
            el.classList.remove('is-fading');
        }, 200);
    }

    function showAlert(message, type = 'error') {
        if (type === 'error') {
            new Audio('freesound_community-beep-warning-6387.mp3').play().catch(() => { });
        }
        const box = $('alert-message');
        box.textContent = message;
        box.className = 'alert-message ' + type;
        box.hidden = false;
    }

    function clearAlert() {
        $('alert-message').hidden = true;
    }

    function shakeCard() {
        const card = $('auth-card');
        card.classList.remove('is-shaking');
        void card.offsetWidth;
        card.classList.add('is-shaking');
    }

    function typeWriterEffect(el, text) {
        el.textContent = '';
        let i = 0;
        (function type() {
            if (i >= text.length) return;
            el.textContent += text.charAt(i++);
            setTimeout(type, Math.random() * 50 + 30); // uneven speed feels typed
        })();
    }


    // --- Step 1: credentials ---
    function setBusy(busy) {
        const btn = $('login-submit');
        btn.disabled = busy;
        $('login-username').readOnly = busy;
        $('login-password').readOnly = busy;
        btn.innerHTML = busy
            ? '<span>Verifying…</span> <i class="fa-solid fa-spinner fa-spin"></i>'
            : '<span>Sign In</span> <i class="fa-solid fa-arrow-right"></i>';
    }

    async function submitLogin(e) {
        e.preventDefault();
        if (step !== 'login' || $('login-submit').disabled) return;

        const userInput = $('login-username');
        const passInput = $('login-password');
        const username = userInput.value.trim();
        const password = passInput.value;

        clearAlert();
        if (!username || !password) {
            showAlert(!username ? 'Please enter your username.' : 'Please enter your password.');
            (username ? passInput : userInput).focus();
            shakeCard();
            return;
        }

        setBusy(true);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
        try {
            const res = await fetch(API_URL + '/auth/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username, password }),
                signal: controller.signal
            });
            const data = await res.json().catch(() => ({}));

            if (res.ok && data.token && data.user) {
                localStorage.setItem('token', data.token);
                localStorage.setItem('user', JSON.stringify(data.user));
                enterDashboard(data.user);
                return;
            }

            // Temporary password accepted: choose the real password before the dashboard opens
            if (res.ok && data.mustChangePassword && data.changeToken) {
                clearTimeout(timer);
                setBusy(false);
                showNewPasswordForm(data);
                return;
            }

            showAlert(data.message || 'Login failed. Please try again.');
            passInput.value = '';
            passInput.focus();
            shakeCard();
        } catch (err) {
            showAlert(err.name === 'AbortError'
                ? 'The server is taking too long to respond. Please try again.'
                : 'Cannot connect to the server. Please check your connection.');
        } finally {
            clearTimeout(timer);
        }
        setBusy(false);
    }

    // --- Step 2b: temporary password -> new + confirm (same rules as the server) ---
    function newPassRules() {
        const pw = $('newpass-password').value;
        const user = String((newPass && newPass.username) || '').toLowerCase();
        return {
            len: pw.length >= 8 && pw.length <= 72,
            mix: /[A-Za-z]/.test(pw) && /\d/.test(pw),
            space: pw.length > 0 && !/\s/.test(pw),
            user: pw.length > 0 && (!user || !pw.toLowerCase().includes(user)),
            match: pw.length > 0 && pw === $('newpass-confirm').value
        };
    }

    function validateNewPass() {
        const rules = newPassRules();
        document.querySelectorAll('#np-rules li').forEach((li) => li.classList.toggle('ok', !!rules[li.dataset.rule]));
        const ok = Object.values(rules).every(Boolean);
        $('newpass-submit').disabled = !ok;
        return ok;
    }

    function newPassError(message) {
        const box = $('newpass-error');
        box.textContent = message || '';
        box.hidden = !message;
    }

    // Opens the pop-up over the login card
    function showNewPasswordForm(data) {
        newPass = { changeToken: data.changeToken, username: data.username || $('login-username').value.trim() };
        $('newpass-user').textContent = newPass.username;
        ['newpass-password', 'newpass-confirm'].forEach((id) => { $(id).value = ''; $(id).type = 'password'; });
        newPassError('');
        validateNewPass();
        clearAlert();
        const modal = $('newpass-modal');
        modal.hidden = false;
        void modal.offsetWidth;
        modal.classList.add('is-open');
        setTimeout(() => $('newpass-password').focus(), 120);
    }

    function closeNewPassword() {
        const modal = $('newpass-modal');
        modal.classList.remove('is-open');
        setTimeout(() => { modal.hidden = true; }, 200);
        ['newpass-password', 'newpass-confirm'].forEach((id) => { $(id).value = ''; });
        newPass = null;
    }

    // Cancel / expired: back to the sign-in form (the temporary password must be typed again)
    function backToLogin(message) {
        closeNewPassword();
        $('login-password').value = '';
        if (message) setTimeout(() => showAlert(message), 220);
        setTimeout(() => $('login-password').focus(), 240);
    }

    async function submitNewPassword(e) {
        e.preventDefault();
        if (!newPass || !validateNewPass()) return;
        const btn = $('newpass-submit');
        btn.disabled = true;
        btn.innerHTML = '<span>Saving…</span> <i class="fa-solid fa-spinner fa-spin"></i>';
        newPassError('');
        try {
            const res = await fetch(API_URL + '/auth/set-new-password', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ changeToken: newPass.changeToken, newPassword: $('newpass-password').value })
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data.token && data.user) {
                localStorage.setItem('token', data.token);
                localStorage.setItem('user', JSON.stringify(data.user));
                closeNewPassword();
                enterDashboard(data.user);
                return;
            }
            if (['CHANGE_EXPIRED', 'TEMP_PASSWORD_EXPIRED', 'ACCOUNT_BLOCKED'].includes(data.code)) {
                backToLogin(data.message);
                return;
            }
            newPassError(data.message || 'Could not save the new password.');
        } catch (err) {
            newPassError('Cannot connect to the server. Please check your connection.');
        } finally {
            btn.innerHTML = '<span>Save &amp; Continue</span> <i class="fa-solid fa-arrow-right"></i>';
            if (newPass) validateNewPass();
        }
    }

    // Opens the dashboard at "/". The page picked on the home page (home.js) is handed over in
    // sessionStorage (main.js opens it); default Dashboard. The cookie only picks the page the
    // server sends for "/" - the data still needs the sign-in token.
    function openDashboard() {
        let hash = '';
        try {
            hash = sessionStorage.getItem('vpel.afterLogin') || '';
            sessionStorage.removeItem('vpel.afterLogin');
            sessionStorage.removeItem('vpel.bounce');
            sessionStorage.setItem('vpel.route', ['#index', '#assets', '#warranty', '#reports', '#settings'].includes(hash) ? hash : '#index');
        } catch (e) { /* storage blocked */ }
        setAppCookie(true);
        window.location.replace(APP_BASE);
    }

    // --- Step 3: success, then the dashboard ---
    function enterDashboard(user, fromPanel) {
        setStep('success');
        $('success-name').textContent = user.username;
        setSubtitle('Signed in successfully');
        const heading = document.querySelector('.vl-heading');
        if (heading) heading.textContent = 'Signed in';
        swapPanel(fromPanel || $('login-form'), $('step-success'));
        setTimeout(openDashboard, 1600);
    }

    // A saved token only skips the login if the server still accepts it
    async function resumeSession() {
        const token = localStorage.getItem('token');
        if (!token) return;
        try {
            const res = await fetch(API_URL + '/auth/me', { headers: { Authorization: 'Bearer ' + token } });
            if (res.ok) {
                const data = await res.json();
                localStorage.setItem('user', JSON.stringify(data.user));
                openDashboard();
            } else if (res.status === 401 || res.status === 403) {
                localStorage.removeItem('token');
                localStorage.removeItem('user');
                setAppCookie(false);
            }
        } catch (err) {
            // server unreachable: stay on the login screen so the user can retry
        }
    }

    // PC / laptop: the sign-in card always fits the screen height - shrink it a little when the
    // window is short (zoomed browser, small laptop) instead of cutting off the Sign In button
    function fitLoginCard() {
        const panel = document.querySelector('.vl-panel');
        const wrap = document.querySelector('.vl-form-wrap');
        if (!panel || !wrap) return;
        wrap.style.zoom = '';
        if (window.innerWidth < 861) return; // phone: the page scrolls normally
        const styles = getComputedStyle(panel);
        const room = panel.clientHeight - parseFloat(styles.paddingTop) - parseFloat(styles.paddingBottom);
        const need = wrap.offsetHeight;
        if (need > room && need > 0) wrap.style.zoom = String(Math.max(0.6, room / need).toFixed(3));
    }

    document.addEventListener('DOMContentLoaded', () => {
        setStep('login');
        resumeSession();

        $('login-form').addEventListener('submit', submitLogin);
        $('newpass-form').addEventListener('submit', submitNewPassword);
        $('newpass-cancel').addEventListener('click', () => backToLogin());
        ['newpass-password', 'newpass-confirm'].forEach((id) => $(id).addEventListener('input', () => { newPassError(''); validateNewPass(); }));
        document.querySelectorAll('.np-eye').forEach((btn) => btn.addEventListener('click', () => {
            const input = $(btn.dataset.for);
            const show = input.type === 'password';
            input.type = show ? 'text' : 'password';
            btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
            btn.firstElementChild.className = show ? 'fa-regular fa-eye' : 'fa-regular fa-eye-slash';
            input.focus();
        }));
        $('auth-card').addEventListener('animationend', (e) => {
            if (e.animationName === 'cardShake') e.currentTarget.classList.remove('is-shaking');
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && newPass) backToLogin();
        });

        const toggle = $('toggle-password');
        const password = $('login-password');
        toggle.addEventListener('click', () => {
            const show = password.type === 'password';
            password.type = show ? 'text' : 'password';
            toggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
            toggle.firstElementChild.className = show ? 'fa-regular fa-eye' : 'fa-regular fa-eye-slash';
            password.focus();
        });

        const year = $('vl-year');
        if (year) year.textContent = new Date().getFullYear();
        fitLoginCard();
        window.addEventListener('resize', fitLoginCard);
    });
})();
