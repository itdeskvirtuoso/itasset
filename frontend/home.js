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
        const v = document.getElementById('hsVideo');
        if (v) v.pause();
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
        // resume the hero video unless the visitor paused it
        const v = document.getElementById('hsVideo');
        if (v && v.dataset.userPaused !== '1') { const p = v.play(); if (p && p.catch) p.catch(() => {}); }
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
            const ol = document.getElementById('hsSteps');
            if (ol && steps.length > 1) ol.style.setProperty('--p', String(+key / (steps.length - 1)));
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

        /* ---- first screen: background video with pause / play ----
           Not played with reduced motion or Data Saver; paused when scrolled
           away or when the sign-in screen is shown. */
        const video = document.getElementById('hsVideo');
        const vbtn = document.getElementById('hsVideoToggle');
        if (video) {
            const saveData = !!(navigator.connection && navigator.connection.saveData);
            const setBtn = (playing) => {
                if (!vbtn) return;
                vbtn.setAttribute('aria-pressed', playing ? 'false' : 'true');
                vbtn.setAttribute('aria-label', playing ? 'Pause background video' : 'Play background video');
                vbtn.innerHTML = playing ? '<i class="fa-solid fa-pause"></i>' : '<i class="fa-solid fa-play"></i>';
            };
            const tryPlay = () => {
                if (video.dataset.userPaused === '1' || !visible()) return;
                const p = video.play();
                if (p && p.catch) p.catch(() => setBtn(false));
            };
            if (reduce || saveData) { video.removeAttribute('autoplay'); video.pause(); video.dataset.userPaused = '1'; }
            setBtn(!video.paused);
            video.addEventListener('play', () => setBtn(true));
            video.addEventListener('pause', () => setBtn(false));
            if (vbtn) vbtn.addEventListener('click', () => {
                if (video.paused) { video.dataset.userPaused = ''; tryPlay(); } else { video.dataset.userPaused = '1'; video.pause(); }
            });
            if ('IntersectionObserver' in window) {
                new IntersectionObserver((es) => es.forEach((en) => {
                    if (en.isIntersecting) tryPlay(); else video.pause();
                }), { root, threshold: 0.15 }).observe(video);
            }
        }

        /* ---- centre product screen tilts with the pointer ---- */
        if (flow && !reduce && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
            flow.addEventListener('mousemove', (e) => {
                const b = flow.querySelector('.hs-slide[data-pos="0"] .hs-browser');
                if (!b) return;
                const r = b.getBoundingClientRect();
                const x = (e.clientX - r.left) / r.width - 0.5;
                const y = (e.clientY - r.top) / r.height - 0.5;
                b.style.setProperty('--ry', (x * 8).toFixed(2) + 'deg');
                b.style.setProperty('--rx', (-y * 6).toFixed(2) + 'deg');
            });
            flow.addEventListener('mouseleave', () => flow.querySelectorAll('.hs-browser').forEach((b) => {
                b.style.removeProperty('--rx'); b.style.removeProperty('--ry');
            }));
        }

        /* ---- sections fade up as they scroll into view ---- */
        const revealSel = '.hs-sec-head, .hs-b, .hs-band-txt, .hs-steps-l, .hs-step-card, .hs-tc, .hs-dc, .hs-faq-wrap details, .hs-cta > *';
        if (!reduce && 'IntersectionObserver' in window) {
            const io = new IntersectionObserver((es) => es.forEach((en) => {
                if (!en.isIntersecting) return;
                const el = en.target;
                el.classList.add('is-in');
                io.unobserve(el);
                // hand the element back to its own hover effects once it has arrived
                setTimeout(() => { el.classList.remove('hs-reveal', 'is-in'); el.style.removeProperty('--d'); }, 1000);
            }), { root, threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
            root.querySelectorAll(revealSel).forEach((el) => {
                const sibs = [...el.parentElement.children].filter((c) => c.matches(revealSel));
                el.style.setProperty('--d', (Math.min(sibs.indexOf(el), 5) * 0.07) + 's');
                el.classList.add('hs-reveal');
                io.observe(el);
            });
        }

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
