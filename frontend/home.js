// ==========================================
// HOME (start screen) - the page before sign-in, IO COUNT layout.
// Dropdown header, 3D screen carousel, steps, team tabs, FAQ.
// "Sign In" or any action (data-hs-enter) hides the home page and shows the
// sign-in screen under it. An action's page (#assets, #reports ...) is kept in
// sessionStorage and auth.js opens it right after sign-in.
// Markup: auth.html · Styles: home.css
// ==========================================
(function () {
    const AFTER_LOGIN_KEY = 'vpel.afterLogin';
    const PAGES = ['#index', '#assets', '#warranty', '#reports', '#settings'];

    function safeSet(key, value) {
        try {
            if (value) sessionStorage.setItem(key, value);
            else sessionStorage.removeItem(key);
        } catch (e) { /* storage blocked */ }
    }

    // Home -> sign-in. hash: the page to open after sign-in (optional)
    function vhEnter(hash) {
        const st = document.getElementById('startScreen');
        if (st) st.hidden = true;
        safeSet(AFTER_LOGIN_KEY, PAGES.includes(hash) ? hash : '');
        const thumb = document.getElementById('slide-thumb');
        const user = document.getElementById('login-username');
        setTimeout(() => {
            if (user && !user.closest('[hidden]')) user.focus();
            else if (thumb) thumb.focus();
        }, 60);
    }

    // Sign-in -> back to the home page
    function vhShowStart() {
        const st = document.getElementById('startScreen');
        if (!st) return;
        st.hidden = false;
        st.scrollTop = 0;
    }

    window.vhEnter = vhEnter;
    window.vhShowStart = vhShowStart;

    document.addEventListener('DOMContentLoaded', () => {
        const root = document.getElementById('startScreen');
        if (!root) return;
        const head = document.getElementById('hsHead');
        const reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
        const visible = () => !root.hidden;

        // Back to home from the sign-in screen
        document.querySelectorAll('[data-hs-home]').forEach((a) => a.addEventListener('click', (e) => {
            e.preventDefault();
            vhShowStart();
        }));

        /* ---- header: shadow on scroll, dropdowns, mobile menu ---- */
        root.addEventListener('scroll', () => { if (head) head.classList.toggle('is-scrolled', root.scrollTop > 10); }, { passive: true });
        const dds = [...root.querySelectorAll('.hs-dd')];
        const closeAll = (except) => dds.forEach((d) => {
            if (d !== except) {
                d.classList.remove('open');
                d.querySelector('.hs-dd-btn').setAttribute('aria-expanded', 'false');
            }
        });
        const hoverable = () => window.matchMedia('(hover: hover) and (min-width: 981px)').matches;
        dds.forEach((dd) => {
            const btn = dd.querySelector('.hs-dd-btn');
            let t = 0;
            const open = () => { clearTimeout(t); closeAll(dd); dd.classList.add('open'); btn.setAttribute('aria-expanded', 'true'); };
            dd.addEventListener('mouseenter', () => { if (hoverable()) open(); });
            dd.addEventListener('mouseleave', () => { if (hoverable()) t = setTimeout(() => closeAll(), 60); });
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (dd.classList.contains('open')) closeAll(); else open();
            });
        });

        root.addEventListener('click', (e) => {
            if (!e.target.closest('.hs-dd')) closeAll();

            // any action button / link: go to sign-in, remember the page
            const enter = e.target.closest('[data-hs-enter]');
            if (enter) {
                e.preventDefault();
                closeAll();
                if (head) head.classList.remove('menu-open');
                vhEnter(enter.getAttribute('data-hs-enter'));
                return;
            }

            const go = e.target.closest('[data-hs-go]');
            const top = e.target.closest('[data-hs-top]');
            if (go || top) {
                e.preventDefault();
                closeAll();
                if (head) head.classList.remove('menu-open');
                if (top) root.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
                else {
                    const s = document.getElementById(go.dataset.hsGo);
                    if (s) s.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth' });
                }
            }
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && visible()) { closeAll(); if (head) head.classList.remove('menu-open'); }
        });

        const burger = document.getElementById('hsBurger');
        if (burger && head) burger.addEventListener('click', () => {
            const on = head.classList.toggle('menu-open');
            burger.setAttribute('aria-expanded', on ? 'true' : 'false');
        });

        /* ---- hero: 3D carousel of screens ----
           Every screen sits in a fixed slot (data-pos -2..2, home.css); moving the
           centre re-numbers the slots and CSS glides each card to its new one.
           Steps every 1 s while the home page is open (paused under the pointer),
           or straight to a tab / side card when clicked. */
        const flow = document.getElementById('hsFlow');
        const pills = document.getElementById('hsPills');
        if (flow && pills) {
            const slides = [...flow.querySelectorAll('.hs-slide')];
            const tabsBtn = [...pills.querySelectorAll('button[data-i]')];
            const n = slides.length;
            let cur = 0;
            let timer = 0;
            const show = (i) => {
                cur = ((i % n) + n) % n;
                slides.forEach((s, k) => {
                    let d = k - cur;
                    if (d > n / 2) d -= n;
                    if (d < -n / 2) d += n;
                    s.dataset.pos = Math.max(-2, Math.min(2, d));
                });
                tabsBtn.forEach((b, k) => {
                    b.classList.toggle('active', k === cur);
                    b.setAttribute('aria-selected', k === cur ? 'true' : 'false');
                });
            };
            const play = () => {
                clearInterval(timer);
                if (!reduce) timer = setInterval(() => { if (visible() && !flow.matches(':hover')) show(cur + 1); }, 1000);
            };
            pills.addEventListener('click', (e) => {
                const b = e.target.closest('button[data-i]');
                if (b) { show(+b.dataset.i); play(); }
            });
            flow.addEventListener('click', (e) => {
                const s = e.target.closest('.hs-slide');
                if (s && s.dataset.pos !== '0') { show(+s.dataset.i); play(); }
            });
            show(0);
            play();
        }

        /* ---- 3 steps: click, tap, Enter/Space or arrow keys to switch ---- */
        const steps = [...root.querySelectorAll('#hsSteps > li')];
        const setStep = (k, focus) => {
            const key = String(k);
            steps.forEach((li) => {
                const on = li.dataset.step === key;
                li.classList.toggle('active', on);
                li.setAttribute('aria-selected', on ? 'true' : 'false');
                li.tabIndex = on ? 0 : -1;
                if (on && focus) li.focus();
            });
            root.querySelectorAll('.hs-sv').forEach((v) => {
                const on = v.dataset.sv === key;
                v.classList.toggle('active', on);
                v.setAttribute('aria-hidden', on ? 'false' : 'true');
            });
        };
        steps.forEach((li, i) => {
            li.addEventListener('click', () => setStep(li.dataset.step));
            li.addEventListener('keydown', (e) => {
                let n = null;
                if (e.key === 'ArrowDown' || e.key === 'ArrowRight') n = (i + 1) % steps.length;
                else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') n = (i - 1 + steps.length) % steps.length;
                else if (e.key === 'Home') n = 0;
                else if (e.key === 'End') n = steps.length - 1;
                else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setStep(li.dataset.step); return; }
                if (n !== null) { e.preventDefault(); setStep(steps[n].dataset.step, true); }
            });
        });
        if (steps.length) setStep(0);

        /* ---- team tabs ---- */
        const tabs = document.getElementById('hsTeamTabs');
        if (tabs) tabs.addEventListener('click', (e) => {
            const b = e.target.closest('button[data-team]');
            if (!b) return;
            tabs.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
            root.querySelectorAll('.hs-team').forEach((p) => p.classList.toggle('active', p.dataset.team === b.dataset.team));
        });
    });
})();
