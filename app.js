/* ==========================================================================
   app.js — 화면 동작 (채팅 · 편지 · 설정 · 설치 마법사)
   데이터 읽기·쓰기는 전부 Core.readJSON / Core.modifyJSON 으로만 한다.
   콘솔에 대화 내용·토큰·열쇠를 찍지 않는다.
   ========================================================================== */
(function () {
    'use strict';

    // ------------------------------------------------------------------ 기본값
    var CHAT = 'data/chat.json', CONFIG = 'data/config.json';
    var FIRST_AI = '이현우', FIRST_ME = '지우';             // 처음 설치할 때 이름 (설정에서 바꿀 수 있음)
    var EMPTY = function () { return { chat: [], letters: {}, memory: { summary: '', upto: '' } }; };
    var OOC_RE = /\*\s*OOC\s*[:：][\s\S]*?\*/gi;
    var PHOTO_RE = /^\(\s*사진\s*[:：]\s*([^()]+?)\s*\)$/;
    var WEEK = '일월화수목금토';
    var AI_DEFAULTS = {
        temperature: 0.95, max_bubbles: 4, one_sentence: false, max_chat_replies_per_day: 60, max_letter_replies: 5,
        memory_every: 40, memory_chars: 600, history: 30, history_days: 3
    };
    var IS_TOUCH = matchMedia('(pointer: coarse)').matches;

    // ------------------------------------------------------------------ 작은 도구
    function $(s, r) { return (r || document).querySelector(s); }
    function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
    function stamp(d) {   // 2026-11-28T20:00:05+09:00  (ai.py 와 같은 모양)
        d = d || new Date();
        var p = function (n) { return String(Math.abs(n)).padStart(2, '0'); }, o = -d.getTimezoneOffset();
        return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
            + (o >= 0 ? '+' : '-') + p(Math.trunc(o / 60)) + ':' + p(o % 60);
    }
    var uid = function (pre) { return pre + Date.now().toString(16) + Math.random().toString(16).slice(2, 6); };
    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }
    function linkify(s) {
        return esc(s).replace(/https?:\/\/[^\s<>"']+[^\s<>"'.,!?)\]]/g, function (u) {
            return '<a href="' + u + '" target="_blank" rel="noopener noreferrer">' + u + '</a>';
        });
    }
    function dayLabel(day) {          // 2026-11-28 → 2026년 11월 28일 토요일
        var a = day.split('-').map(Number), d = new Date(a[0], a[1] - 1, a[2]);
        return a[0] + '년 ' + a[1] + '월 ' + a[2] + '일 ' + WEEK[d.getDay()] + '요일';
    }
    function shortDay(day) {
        var a = day.split('-').map(Number), d = new Date(a[0], a[1] - 1, a[2]);
        return a[1] + '월 ' + a[2] + '일 (' + WEEK[d.getDay()] + ')';
    }
    function timeLabel(at) {          // 오후 8:01
        var h = +at.slice(11, 13), m = at.slice(14, 16);
        return (h < 12 ? '오전 ' : '오후 ') + ((h % 12) || 12) + ':' + m;
    }
    function letterDay() {            // 새벽 5시 전은 아직 '어제' (ai.py letter_day 와 같은 규칙)
        return stamp(new Date(Date.now() - 5 * 3600 * 1000)).slice(0, 10);
    }
    function visibleText(t) { return String(t || '').replace(OOC_RE, ' ').replace(/[ \t]{2,}/g, ' ').trim(); }
    function oocOnly(m) { return m.from === 'me' && !m.img && !visibleText(m.text) && /\S/.test(m.text || ''); }
    function clean(m) {               // 저장할 때 화면용(_로 시작) 값은 뺀다
        var o = {};
        Object.keys(m).forEach(function (k) { if (k[0] !== '_') o[k] = m[k]; });
        return o;
    }
    function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
    function aiName() { return state.cfg.ai_name || FIRST_AI; }
    function meName() { return state.cfg.user_name || FIRST_ME; }
    function opt(k) { var v = state.cfg[k]; return v === undefined || v === null || v === '' ? AI_DEFAULTS[k] : v; }

    function errText(e) {
        if (!e) return '문제가 생겼어요.';
        if (e.code === 'notoken') return 'GitHub 토큰을 먼저 넣어 주세요. (설정 → 이 기기)';
        if (e.code === 'nokey') return '이 기기에 열쇠가 없어요. 설정 → 이 기기에서 열쇠를 넣어 주세요.';
        if (e.code === 'badkey') return '열쇠가 맞지 않아요. 설정 → 이 기기에서 열쇠를 확인해 주세요.';
        if (e.status === 401 || e.status === 403 || e.status === 404) return '토큰 권한(Contents·Actions 읽기/쓰기)을 확인해 주세요.\n(토큰이 만료됐으면 새로 만들어 넣어 주세요)';
        if (e instanceof TypeError) return '인터넷 연결을 확인해 주세요.';
        return e.message || '문제가 생겼어요.';
    }

    // ------------------------------------------------------------------ 토스트 · 모달
    var toastTimer;
    function toast(msg, ms) {
        var t = $('#toast');
        t.textContent = msg;
        t.hidden = false;
        clearTimeout(toastTimer);
        toastTimer = setTimeout(function () { t.hidden = true; }, ms || 2000);
    }
    function openModal(html, center) {
        var m = $('#modal');
        m.className = 'modal' + (center ? ' center' : '');
        m.innerHTML = html;
        m.hidden = false;
        return m;
    }
    function closeModal() { var m = $('#modal'); m.hidden = true; m.innerHTML = ''; m.onclick = null; }
    // 아래에서 올라오는 메뉴: items = [{ icon, label, danger, run }]
    function sheet(items, preview) {
        var m = openModal('<div class="sheet">' + (preview ? '<div class="preview">' + esc(preview) + '</div>' : '') +
            items.map(function (it, i) {
                return '<button type="button" data-i="' + i + '" class="' + (it.danger ? 'danger' : '') + '"><span class="i">' + (it.icon || '') + '</span>' + esc(it.label) + '</button>';
            }).join('') + '</div>');
        m.onclick = function (e) {
            var b = e.target.closest('button[data-i]');
            if (b) { closeModal(); items[+b.dataset.i].run(); }
            else if (e.target === m) closeModal();
        };
    }
    function confirmBox(msg, okLabel, danger) {
        return new Promise(function (resolve) {
            var m = openModal('<div class="dialog"><div class="msg">' + esc(msg) + '</div><div class="acts">' +
                '<button type="button" class="btn ghost" data-a="0">취소</button>' +
                '<button type="button" class="btn ' + (danger ? 'danger' : 'primary') + '" data-a="1">' + esc(okLabel || '확인') + '</button></div></div>', true);
            m.onclick = function (e) {
                var b = e.target.closest('[data-a]');
                if (b || e.target === m) { closeModal(); resolve(!!(b && b.dataset.a === '1')); }
            };
        });
    }
    function editBox(title, value) {
        return new Promise(function (resolve) {
            var m = openModal('<div class="dialog"><div class="msg">' + esc(title) + '</div><textarea></textarea><div class="acts">' +
                '<button type="button" class="btn ghost" data-a="0">취소</button><button type="button" class="btn primary" data-a="1">저장</button></div></div>', true);
            var ta = $('textarea', m);
            ta.value = value || '';
            autosize(ta, 0.5);
            ta.addEventListener('input', function () { autosize(ta, 0.5); });
            setTimeout(function () { ta.focus(); }, 50);
            m.onclick = function (e) {
                var b = e.target.closest('[data-a]');
                if (!b) return;
                var v = ta.value;
                closeModal();
                resolve(b.dataset.a === '1' ? v : null);
            };
        });
    }
    function autosize(ta, maxRatio) {
        ta.style.height = 'auto';
        var max = maxRatio ? innerHeight * maxRatio : Infinity;
        ta.style.height = Math.min(ta.scrollHeight + 2, max) + 'px';
    }
    function copy(text) {
        var done = function () { toast('복사했어요'); };
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text); done(); });
        } else { fallbackCopy(text); done(); }
    }
    function fallbackCopy(text) {
        var ta = document.createElement('textarea');
        ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        try { document.execCommand('copy'); } catch (e) {}
        ta.remove();
    }

    // 꾹 누르기 (500ms) · PC 는 오른쪽 클릭
    function longPress(root, selector, handler) {
        var timer = null, sx = 0, sy = 0, fired = false;
        root.addEventListener('pointerdown', function (e) {
            var el = e.target.closest(selector);
            if (!el || e.button > 0) return;
            fired = false; sx = e.clientX; sy = e.clientY;
            clearTimeout(timer);
            timer = setTimeout(function () {
                fired = true;
                if (navigator.vibrate) navigator.vibrate(10);
                handler(el);
            }, 500);
        });
        var cancel = function () { clearTimeout(timer); };
        root.addEventListener('pointermove', function (e) { if (Math.abs(e.clientX - sx) > 10 || Math.abs(e.clientY - sy) > 10) cancel(); });
        root.addEventListener('pointerup', cancel);
        root.addEventListener('pointercancel', cancel);
        root.addEventListener('scroll', cancel, true);
        root.addEventListener('contextmenu', function (e) {
            var el = e.target.closest(selector);
            if (!el) return;
            e.preventDefault();
            if (!fired && !IS_TOUCH) handler(el);
        });
        // 꾹 누른 뒤 손을 뗄 때 생기는 click 은 무시
        root.addEventListener('click', function (e) { if (fired) { e.stopPropagation(); e.preventDefault(); fired = false; } }, true);
    }

    // ------------------------------------------------------------------ 상태
    var state = {
        cfg: {}, store: EMPTY(),
        tab: 'chat',
        local: new Map(),          // 아직 저장 안 된 내 메시지 (id → 메시지)
        saves: new Set(),          // 진행 중인 저장
        timer: null,               // 4초 기다리는 타이머
        running: false, again: false, retry: false,
        shown: 200,
        letterBusy: false, replyBusy: {}, memoryBusy: false,
        panel: null
    };
    var imgURL = {};                // 사진 경로 → 화면 주소

    function setStore(data) {
        var s = data || EMPTY();
        s.chat = (s.chat || []).slice();
        s.letters = s.letters || {};
        s.memory = s.memory || { summary: '', upto: '' };
        s.memory_log = s.memory_log || [];
        var ids = new Set(s.chat.map(function (m) { return m.id; }));
        state.local.forEach(function (m) { if (!ids.has(m.id)) s.chat.push(m); });
        s.chat.sort(function (a, b) { return a.at < b.at ? -1 : a.at > b.at ? 1 : 0; });
        state.store = s;
        renderHeader();
        renderChat();
        renderLetters();
        renderQuestions();
        renderMemory();
        if (state.panel && state.panel.refresh) state.panel.refresh();
    }
    function setConfig(cfg) {
        state.cfg = cfg || {};
        renderHeader();
        renderLetters();
        renderQuestions();
    }

    // AI 실행은 한 번에 하나씩 (채팅·편지·기억이 겹치지 않게)
    var aiChain = Promise.resolve();
    function runAI(mode, inputs) {
        var job = aiChain.then(async function () {
            var old = state.store.updated_at;
            var r = await Core.runAI(mode, inputs);
            var data = null;
            if (r === 'success') data = await Core.reloadUntilChanged(CHAT, EMPTY(), old);
            return { result: r, data: data };
        });
        aiChain = job.catch(function () {});
        return job;
    }
    function saveChat(mutate, message) {
        return Core.modifyJSON(CHAT, EMPTY(), function (d) {
            d.chat = d.chat || []; d.letters = d.letters || {}; d.memory = d.memory || { summary: '', upto: '' };
            return mutate(d);
        }, message).then(function (d) { setStore(d); return d; });
    }

    // ------------------------------------------------------------------ 탭
    function showTab(name) {
        state.tab = name;
        ['chat', 'letter', 'question', 'settings'].forEach(function (t) { $('#tab-' + t).hidden = t !== name; });
        $$('#tabbar button').forEach(function (b) { b.classList.toggle('on', b.dataset.tab === name); });
        if (name === 'chat') scrollBottom();
        if (name === 'settings') renderSettings();
    }

    // ================================================================== 채팅
    var list = $('#chat-list');

    function aiStatus() { return ((state.store.status || {}).text || '').trim(); }
    function renderHeader() {
        $('#chat-name').textContent = aiName();
        var st = $('#chat-status'), t = aiStatus();
        st.textContent = t; st.hidden = !t;
        paintAvatar($('#chat-avatar'));
        document.title = aiName();
    }
    function paintAvatar(el) {
        var p = state.cfg.ai_photo;
        el.textContent = '';
        el.style.backgroundImage = '';
        if (!p) return;
        if (imgURL[p]) { el.textContent = ''; el.style.backgroundImage = 'url("' + imgURL[p] + '")'; return; }
        Core.imageURL(p).then(function (u) {
            if (!u) return;
            imgURL[p] = u;
            $$('.avatar[data-ai]').concat([el]).forEach(function (a) { a.textContent = ''; a.style.backgroundImage = 'url("' + u + '")'; });
        }).catch(function () {});
    }

    function nearBottom() { return list.scrollHeight - list.scrollTop - list.clientHeight < 120; }
    function scrollBottom() { requestAnimationFrame(function () { list.scrollTop = list.scrollHeight; }); }

    function bubbleHTML(m) {
        var vt = visibleText(m.text), out = '';
        var sk = m.sticker ? findSticker(m.sticker) : (m.from === 'ai' && STICKER_RE.exec(vt) ? findSticker(STICKER_RE.exec(vt)[1].trim()) : null);
        if (m.sticker || (m.from === 'ai' && STICKER_RE.test(vt))) {
            if (sk) return '<span class="sticker" data-stk="' + esc(sk.id) + '">' + (stkURL[sk.path] ? '<img src="' + esc(stkURL[sk.path]) + '" alt="">' : '') + '</span>';
            return '<span class="sticker missing"><span class="ooc">이모티콘 · ' + esc((STICKER_RE.exec(vt) || [0, ''])[1]) + '</span></span>';
        }
        if (m.from === 'me' && m.img) {
            var src = m._preview || imgURL[m.img] || '';
            out += '<button type="button" class="photo' + (m.land ? ' land' : '') + '" data-img="' + esc(m.img || '') + '">' +
                (src ? '<img src="' + esc(src) + '" alt="보낸 사진">' : '') + '</button>';
            if (vt) out += '<div class="bubble">' + linkify(vt) + '</div>';
            return out;
        }
        if (oocOnly(m)) return '<span class="ooc" title="두 번 눌러 원문 보기">OOC</span>';
        var ph = m.from === 'ai' && PHOTO_RE.exec(vt);
        if (ph) return '<div class="photo-card"><b>📷</b><span>' + esc(ph[1]) + '</span></div>';
        return '<div class="bubble">' + linkify(vt || m.text) + '</div>';
    }

    // 아이메시지처럼: 한 시간 넘게 쉬었거나 날이 바뀌면 가운데에 시각, 묶음의 마지막 말풍선에만 꼬리
    function gapStamp(prev, m) {
        if (!prev) return true;
        if (prev.at.slice(0, 10) !== m.at.slice(0, 10)) return true;
        return (Date.parse(m.at) - Date.parse(prev.at)) >= 60 * 60 * 1000;
    }
    function stampLabel(at) {
        var day = at.slice(0, 10), today = stamp().slice(0, 10), y = stamp(new Date(Date.now() - 864e5)).slice(0, 10);
        return (day === today ? '오늘' : day === y ? '어제' : shortDay(day)) + ' ' + timeLabel(at);
    }
    function rowsHTML(rows, before, live) {
        var html = '', lastMe = null, readAt = '';
        if (live) {
            for (var i = rows.length - 1; i >= 0; i--) { if (rows[i].from === 'me') { lastMe = rows[i]; break; } }
            if (lastMe) { var r = rows.find(function (x) { return x.from === 'ai' && x.at >= lastMe.at; }); readAt = r ? r.at : ''; }
        }
        rows.forEach(function (m, i) {
            var prev = rows[i - 1] || before, next = rows[i + 1];
            var st = gapStamp(prev, m);
            if (st) html += '<div class="day"><span>' + stampLabel(m.at) + '</span></div>';
            var first = st || prev.from !== m.from;
            var last = !next || next.from !== m.from || gapStamp(m, next);
            var cls = 'row ' + m.from + (first ? ' first' : '') + (last ? ' last' : '') + (live && state.local.has(m.id) ? ' pending' : '');
            var retry = live && state.retry && lastMe && m.id === lastMe.id && !state.running ? '<button type="button" class="retry" title="답장 다시 요청">!</button>' : '';
            html += '<div class="' + cls + '" data-id="' + esc(m.id) + '">' + retry + '<div class="stack">' +
                (m.fav ? '<span class="tap" aria-label="하트">♥</span>' : '') + bubbleHTML(m) + '</div></div>';
            if (live && lastMe && m.id === lastMe.id && !state.local.has(m.id)) {
                html += '<div class="receipt">' + (readAt ? '읽음 ' + timeLabel(readAt) : '전송됨') + '</div>';
            }
        });
        return html;
    }
    function renderChat() {
        if (!state.cfgLoaded) return;
        var keep = nearBottom(), fromBottom = list.scrollHeight - list.scrollTop;
        var all = state.store.chat, start = Math.max(0, all.length - state.shown), rows = all.slice(start);
        var html = '';
        if (start > 0) html += '<div class="more-hint">위로 올리면 예전 대화를 더 볼 수 있어요</div>';
        if (!all.length) html += '<div class="empty">' + esc(aiName()) + '에게 첫 메시지를 보내 보세요.\n답장은 보통 20초~1분 걸려요.</div>';
        html += rowsHTML(rows, start > 0 ? all[start - 1] : null, true);
        if (state.running) {
            html += '<div class="row ai first last"><div class="stack"><div class="bubble typing" aria-label="입력 중"><i></i><i></i><i></i></div></div></div>';
        }
        list.innerHTML = html;
        loadPhotos(list);
        loadStickers(list);
        if (keep) list.scrollTop = list.scrollHeight;
        else list.scrollTop = list.scrollHeight - fromBottom;
    }
    function paintAvatarSmall(el) {
        var p = state.cfg.ai_photo;
        if (p && imgURL[p]) { el.style.backgroundImage = 'url("' + imgURL[p] + '")'; return; }
        el.textContent = aiName().slice(0, 1);
    }
    function loadPhotos(root) {
        $$('.photo[data-img]', root).forEach(function (b) {
            var p = b.dataset.img;
            if (!p || b.querySelector('img')) return;
            Core.imageURL(p).then(function (u) {
                if (!u) return;
                imgURL[p] = u;
                var keep = nearBottom();
                var img = new Image(); img.alt = '보낸 사진'; img.src = u;
                b.appendChild(img);
                if (keep) scrollBottom();
            }).catch(function () {});
        });
    }

    // 위로 올리면 더 그리기
    list.addEventListener('scroll', function () {
        if (list.scrollTop < 80 && state.shown < state.store.chat.length) {
            state.shown += 200;
            renderChat();
        }
    });

    // 사진 누르면 크게, 다시 요청, OOC 칩 두 번 누르기
    var lastChipTap = { id: '', t: 0 };
    list.addEventListener('click', function (e) {
        var ph = e.target.closest('.photo');
        if (ph) { var img = ph.querySelector('img'); if (img) openViewer(img.src); return; }
        if (e.target.closest('.retry')) { state.retry = false; requestAI(); return; }
        var chip = e.target.closest('.ooc');
        if (chip) {
            var id = chip.closest('.row').dataset.id, now = Date.now();
            if (lastChipTap.id === id && now - lastChipTap.t < 400) { lastChipTap.id = ''; editMessage(id); }
            else lastChipTap = { id: id, t: now };
        }
    });
    function openViewer(src) {
        var v = $('#viewer');
        $('img', v).src = src;
        v.hidden = false;
    }
    $('#viewer').addEventListener('click', function () { $('#viewer').hidden = true; });

    // 꾹 누르기 메뉴
    longPress(list, '.bubble:not(.typing), .photo, .photo-card, .ooc, .sticker', function (el) {
        var row = el.closest('.row');
        if (!row || !row.dataset.id) return;
        var m = findMsg(row.dataset.id);
        if (!m || state.local.has(m.id)) return;
        var text = visibleText(m.text) || m.text || (m.img ? '(사진)' : '');
        sheet([
            { icon: m.fav ? '♥' : '♡', label: m.fav ? '하트 빼기' : '하트', run: function () { toggleFav(m.id); } },
            { icon: '✎', label: '수정', run: function () { editMessage(m.id); } },
            { icon: '⧉', label: '복사', run: function () { copy(text); } },
            { icon: '🗑', label: '삭제', danger: true, run: function () { deleteMessage(m.id); } }
        ], text);
    });
    function findMsg(id) { return state.store.chat.find(function (x) { return x.id === id; }); }

    function patchMsg(id, fn, message) {
        var m = findMsg(id);
        if (m) { fn(m); renderChat(); }
        return saveChat(function (d) {
            var r = d.chat.find(function (x) { return x.id === id; });
            if (r) fn(r);
        }, message).catch(function (e) { toast(errText(e)); refresh(); });
    }
    function toggleFav(id) {
        var m = findMsg(id), on = !(m && m.fav);
        patchMsg(id, function (r) { if (on) r.fav = true; else delete r.fav; }, on ? '하트' : '하트 빼기');
    }
    async function editMessage(id) {
        var m = findMsg(id);
        if (!m) return;
        var v = await editBox(m.from === 'me' ? '내 메시지 수정' : aiName() + '의 메시지 수정', m.text || '');
        if (v === null || v === m.text) return;
        if (!v.trim() && !m.img) { toast('비워 둘 수는 없어요. 지우려면 삭제를 눌러 주세요.'); return; }
        patchMsg(id, function (r) { r.text = v; }, '수정');
    }
    async function deleteMessage(id) {
        if (!(await confirmBox('이 메시지를 지울까요?', '삭제', true))) return;
        state.store.chat = state.store.chat.filter(function (x) { return x.id !== id; });
        renderChat();
        saveChat(function (d) { d.chat = d.chat.filter(function (x) { return x.id !== id; }); }, '삭제')
            .catch(function (e) { toast(errText(e)); refresh(); });
    }

    // ---------------------------------------------------------------- 보내기
    var input = $('#msg-input'), sendBtn = $('#btn-send');
    input.addEventListener('input', function () { autosize(input); sendBtn.disabled = !input.value.trim(); });
    input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !IS_TOUCH) { e.preventDefault(); send(); }
    });
    input.addEventListener('focus', function () { closeEmo(); if (IS_TOUCH) document.body.classList.add('typing'); setTimeout(scrollBottom, 250); });
    input.addEventListener('blur', function () { document.body.classList.remove('typing'); });
    $('#composer').addEventListener('submit', function (e) { e.preventDefault(); send(); });
    // 보내기 버튼을 눌러도 키보드가 내려가지 않게
    sendBtn.addEventListener('pointerdown', function (e) { if (document.activeElement === input) e.preventDefault(); });

    function track(p) {
        state.saves.add(p);
        p.then(function () { state.saves.delete(p); }, function () { state.saves.delete(p); });
        return p;
    }
    function pushLocal(m) {
        state.local.set(m.id, m);
        state.store.chat.push(m);
        state.retry = false;
        renderChat();
        scrollBottom();
    }
    function saveMessage(m) {
        return track(saveChat(function (d) {
            if (!d.chat.some(function (x) { return x.id === m.id; })) d.chat.push(clean(m));
        }, '메시지').then(function () {
            state.local.delete(m.id);
            var s = findMsg(m.id);
            if (s && s._preview) delete s._preview;
            renderChat();
        }));
    }

    function send() {
        var text = input.value;
        if (!text.trim()) return;
        var m = { id: uid('m'), from: 'me', text: text.replace(/\s+$/, ''), at: stamp() };
        input.value = ''; autosize(input); sendBtn.disabled = true;
        pushLocal(m);
        var onlyOOC = oocOnly(m);
        saveMessage(m).then(function () {
            if (onlyOOC) toast('다음 답부터 반영돼요');
        }, function (e) {
            dropLocal(m.id);
            input.value = text + (input.value ? '\n' + input.value : '');
            autosize(input); sendBtn.disabled = false;
            toast('보내지 못했어요. ' + errText(e), 3000);
        });
        if (!onlyOOC) scheduleAI();
    }
    function dropLocal(id) {
        state.local.delete(id);
        state.store.chat = state.store.chat.filter(function (x) { return x.id !== id; });
        renderChat();
    }

    // ---------------------------------------------------------------- 내 이모티콘 (직접 올린 이미지 · 암호화)
    var STICKER_RE = /^\(\s*이모티콘\s*[:：]\s*([^()]+?)\s*\)$/;
    var stkURL = {}, stkLoading = {};
    function stickers() { return state.cfg.stickers || []; }
    function findSticker(key) {
        var all = stickers();
        return all.find(function (s) { return s.id === key; }) || all.find(function (s) { return s.name === key; }) || null;
    }
    function stickerURL(s) {
        if (stkURL[s.path]) return Promise.resolve(stkURL[s.path]);
        if (!stkLoading[s.path]) {
            stkLoading[s.path] = (async function () {
                var j = await Core.api('/contents/' + s.path.split('/').map(encodeURIComponent).join('/') + '?ref=main');
                var bytes = await Core.unseal(new TextDecoder().decode(Core.unb64(j.content)));
                stkURL[s.path] = URL.createObjectURL(new Blob([bytes], { type: s.type || 'image/png' }));
                return stkURL[s.path];
            })();
            stkLoading[s.path].catch(function () { delete stkLoading[s.path]; });
        }
        return stkLoading[s.path];
    }
    function loadStickers(root) {
        $$('[data-stk]', root).forEach(function (el) {
            if (el.querySelector('img')) return;
            var s = findSticker(el.dataset.stk);
            if (!s) return;
            stickerURL(s).then(function (u) {
                if (el.querySelector('img')) return;
                var keep = root === list && nearBottom();
                var img = new Image(); img.alt = ''; img.src = u; el.appendChild(img);
                if (keep) scrollBottom();
            }).catch(function () {});
        });
    }
    var drawer = $('#emo-drawer');
    function renderEmo() {
        var all = stickers();
        drawer.innerHTML = all.map(function (s) {
            return '<button type="button" class="stk" data-sid="' + esc(s.id) + '" title="' + esc(s.name) + '"><span data-stk="' + esc(s.id) + '" style="display:contents"></span></button>';
        }).join('') + '<button type="button" class="stk add" id="stk-add"><b>+</b>추가</button>' +
            '<div class="hint">' + (all.length ? '누르면 보내요 · 꾹 누르면 이름 바꾸기·삭제' : '갖고 있는 이모티콘 이미지(PNG·GIF)를 추가해 보세요') + '</div>';
        $$('.stk[data-sid]', drawer).forEach(function (b) {
            var s = findSticker(b.dataset.sid);
            if (!s) return;
            stickerURL(s).then(function (u) { if (!b.querySelector('img')) { var img = new Image(); img.alt = s.name; img.src = u; b.appendChild(img); } }).catch(function () {});
        });
    }
    function closeEmo() { drawer.hidden = true; $('#btn-emo').classList.remove('on'); }
    $('#btn-emo').addEventListener('click', function () {
        if (!drawer.hidden) { closeEmo(); return; }
        input.blur();
        renderEmo();
        drawer.hidden = false; this.classList.add('on');
        scrollBottom();
    });
    $('#btn-emo').addEventListener('pointerdown', function (e) { e.preventDefault(); });
    drawer.addEventListener('click', function (e) {
        if (e.target.closest('#stk-add')) { $('#stk-input').click(); return; }
        var b = e.target.closest('.stk[data-sid]');
        if (b) sendSticker(findSticker(b.dataset.sid));
    });
    longPress(drawer, '.stk[data-sid]', function (el) {
        var s = findSticker(el.dataset.sid);
        if (!s) return;
        sheet([
            { icon: '✎', label: '이름 바꾸기', run: async function () {
                var v = await editBox('이모티콘 이름 (' + aiName() + josa(aiName(), '이', '가') + ' 이 이름을 보고 골라요)', s.name);
                if (v === null || !v.trim() || v.trim() === s.name) return;
                saveStickers(function (list) { list.forEach(function (x) { if (x.id === s.id) x.name = uniqueName(v.trim(), list, s.id); }); }, '이모티콘 이름');
            } },
            { icon: '🗑', label: '삭제', danger: true, run: async function () {
                if (!(await confirmBox('이 이모티콘을 서랍에서 뺄까요?', '삭제', true))) return;
                saveStickers(function (list) { return list.filter(function (x) { return x.id !== s.id; }); }, '이모티콘 삭제');
            } }
        ], s.name);
    });
    function uniqueName(name, list, selfId) {
        var n = name, i = 2;
        while (list.some(function (x) { return x.name === n && x.id !== selfId; })) n = name + ' ' + (i++);
        return n;
    }
    async function saveStickers(fn, message) {
        try {
            var cfg = await Core.modifyJSON(CONFIG, {}, function (d) {
                var list = (d.stickers || []).slice();
                var out = fn(list);
                d.stickers = out || list;
                return d;
            }, message);
            setConfig(cfg);
            if (!drawer.hidden) renderEmo();
            renderChat();
        } catch (e) { toast(errText(e), 3000); }
    }
    function sendSticker(s) {
        if (!s) return;
        var m = { id: uid('m'), from: 'me', text: '(이모티콘: ' + s.name + ')', sticker: s.id, at: stamp() };
        pushLocal(m);
        saveMessage(m).catch(function (e) { dropLocal(m.id); toast('보내지 못했어요. ' + errText(e), 3000); });
        scheduleAI();
    }
    // 이미지 준비: 작고(500KB 이하) PNG·GIF·WebP 면 그대로(움직임·투명 유지), 아니면 360px PNG 로 줄임
    async function stickerBytes(file) {
        var ok = /^image\/(png|gif|webp)$/.test(file.type);
        if (ok && file.size <= 500 * 1024) return { bytes: new Uint8Array(await file.arrayBuffer()), type: file.type, blob: file };
        var bmp = await createImageBitmap(file);
        var sc = Math.min(1, 360 / Math.max(bmp.width, bmp.height));
        var c = document.createElement('canvas');
        c.width = Math.round(bmp.width * sc); c.height = Math.round(bmp.height * sc);
        c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
        var blob = await new Promise(function (r) { c.toBlob(r, 'image/png'); });
        if (blob.size > 500 * 1024) blob = await new Promise(function (r) { c.toBlob(r, 'image/webp', 0.9); });
        return { bytes: new Uint8Array(await blob.arrayBuffer()), type: blob.type || 'image/png', blob: blob };
    }
    $('#stk-input').addEventListener('change', async function (e) {
        var files = Array.prototype.slice.call(e.target.files || []);
        e.target.value = '';
        for (var i = 0; i < files.length; i++) {
            var f = files[i];
            var name = await editBox('이모티콘 이름 (예: 하트 고양이, 잘자 곰)\n' + aiName() + josa(aiName(), '이', '가') + ' 이 이름을 보고 골라서 보내요', f.name.replace(/\.[^.]+$/, '').slice(0, 20));
            if (name === null) continue;
            name = name.trim() || '이모티콘';
            toast('이모티콘 올리는 중…');
            try {
                var p = await stickerBytes(f);
                var path = 'data/images/sticker/' + Date.now() + '_' + Math.random().toString(36).slice(2, 7) + '.enc';
                var sealed = await Core.seal(p.bytes);
                await Core.api('/contents/' + path, { method: 'PUT', body: { message: '이모티콘', content: btoa(sealed), branch: 'main' } });
                stkURL[path] = URL.createObjectURL(p.blob);
                await saveStickers(function (list) { list.push({ id: uid('s'), name: uniqueName(name, list), path: path, type: p.type }); }, '이모티콘 추가');
                toast('추가했어요');
            } catch (err) { toast('올리지 못했어요. ' + errText(err), 3000); }
        }
    });

    // 사진 보내기
    $('#btn-photo').addEventListener('click', function () { $('#photo-input').click(); });
    $('#photo-input').addEventListener('change', async function (e) {
        var files = Array.prototype.slice.call(e.target.files || []);
        e.target.value = '';
        for (var i = 0; i < files.length; i++) await sendPhoto(files[i]);
    });
    async function sendPhoto(file) {
        var m = { id: uid('m'), from: 'me', text: '', img: '', at: stamp(), _preview: URL.createObjectURL(file) };
        pushLocal(m);
        clearTimeout(state.timer);
        var job = (async function () {
            var up = await Core.uploadImage(file, 'chat');
            m.img = up.path; m.land = up.land; imgURL[up.path] = up.url;
            renderChat();
            await saveMessage(m);
        })();
        track(job);
        try { await job; scheduleAI(); }
        catch (e) { dropLocal(m.id); toast('사진을 보내지 못했어요. ' + errText(e), 3000); }
    }

    // 마지막으로 보낸 뒤 4초 동안 더 안 보내면 한 번 실행
    function scheduleAI() {
        clearTimeout(state.timer);
        state.timer = setTimeout(async function () {
            while (state.saves.size) await Promise.allSettled(Array.from(state.saves));
            if (!hasUnanswered()) return;
            requestAI();
        }, 4000);
    }
    function hasUnanswered() {
        var upto = state.store.answered_upto || '';
        return state.store.chat.some(function (m) { return m.from === 'me' && m.at > upto && !oocOnly(m) && !state.local.has(m.id); });
    }
    async function requestAI() {
        if (state.running) { state.again = true; return; }
        state.running = true; state.retry = false;
        renderChat(); scrollBottom();
        var ok = true;
        try {
            do {
                state.again = false;
                var r = await runAI('chat');
                if (r.result !== 'success') { ok = false; break; }
                setStore(r.data);
                if (state.again) { state.running = true; renderChat(); }
            } while (state.again);
        } catch (e) {
            ok = false;
            toast(errText(e), 3000);
        }
        state.running = false;
        if (!ok) {
            state.retry = true;
            toast('답장을 못 받았어요.\nGitHub → Actions → ai 기록을 확인해 주세요', 3500);
        }
        renderChat(); scrollBottom();
    }

    // ---------------------------------------------------------------- 위 막대 버튼
    $('#btn-reload').addEventListener('click', function () { refresh(true); });
    $('#chat-who').addEventListener('click', openProfile);

    // 카톡 프로필 같은 화면: 프사 · 이름 · 상태메시지 · 지난 상태메시지
    function whenLabel(at) { return at ? shortDay(at.slice(0, 10)) + ' ' + timeLabel(at) : ''; }
    function openProfile() {
        openPanel(aiName(), function (b) {
            var s = state.store.status || {}, logs = (state.store.status_log || []).slice().reverse();
            b.innerHTML = '<div class="profile"><span class="avatar lg" id="prof-avatar"></span>' +
                '<div class="pname">' + esc(aiName()) + '</div>' +
                '<div class="pstatus">' + esc(aiStatus()) + '</div>' +
                (s.at ? '<div class="pwhen">' + whenLabel(s.at) + (s.by === 'ai' ? ' · ' + esc(aiName()) + josa(aiName(), '이', '가') + ' 바꿈' : '') + '</div>' : '') +
                '<div class="btn-row"><button type="button" class="btn small ghost" data-act="status">상태메시지 바꾸기</button>' +
                '<button type="button" class="btn small ghost" data-act="settings">설정</button></div>' +
                (logs.length ? '<div class="past"><h3>지난 상태메시지</h3>' + logs.map(function (x) {
                    return '<div class="it">' + (esc(x.text) || '(비어 있음)') + '<small>' + whenLabel(x.at) + '</small></div>';
                }).join('') + '</div>' : '') + '</div>';
            var a = $('#prof-avatar', b);
            paintAvatar(a);
        }, async function (e) {
            var btn = e.target.closest('[data-act]');
            if (!btn) return;
            if (btn.dataset.act === 'settings') { closePanel(); showTab('settings'); return; }
            var v = await editBox(aiName() + '의 상태메시지', aiStatus());
            if (v === null || v.trim() === aiStatus()) return;
            saveChat(function (d) {
                var old = d.status || {};
                if (old.text) d.status_log = (d.status_log || []).slice(-29).concat([old]);
                d.status = { text: v.trim(), at: stamp(), by: 'me' };
            }, '상태메시지').then(function () { toast('바꿨어요'); }, function (err) { toast(errText(err)); });
        });
    }
    $('#btn-favs').addEventListener('click', openFavs);
    $('#btn-search').addEventListener('click', openSearch);

    function jumpTo(id) {
        closePanel();
        showTab('chat');
        var idx = state.store.chat.findIndex(function (x) { return x.id === id; });
        if (idx < 0) return;
        var need = state.store.chat.length - idx;
        if (need > state.shown) { state.shown = need + 20; renderChat(); }
        requestAnimationFrame(function () {
            var row = list.querySelector('.row[data-id="' + CSS.escape(id) + '"]');
            if (!row) return;
            row.scrollIntoView({ block: 'center' });
            var b = row.querySelector('.bubble, .photo, .photo-card, .ooc');
            if (b) { b.classList.remove('flash'); void b.offsetWidth; b.classList.add('flash'); }
        });
    }
    function resultHTML(m, q) {
        var t = visibleText(m.text) || (m.img ? '(사진)' : m.text);
        var x = esc(t);
        if (q) {
            var re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'), 'gi');
            x = x.replace(re, function (s) { return '<mark>' + s + '</mark>'; });
        }
        return '<button type="button" class="result" data-id="' + esc(m.id) + '"><div class="t">' +
            (m.from === 'ai' ? esc(aiName()) : '나') + ' · ' + shortDay(m.at.slice(0, 10)) + ' ' + timeLabel(m.at) + (m.fav ? ' · ♥' : '') +
            '</div><div class="x">' + x + '</div></button>';
    }
    function openFavs() {
        openPanel('하트 모아 보기', function (body) {
            var favs = state.store.chat.filter(function (m) { return m.fav; }).reverse();
            body.innerHTML = '<div class="scroll">' + (favs.length ? favs.map(function (m) { return resultHTML(m); }).join('')
                : '<div class="empty">아직 하트한 말이 없어요.\n말풍선을 꾹 눌러 ♡를 눌러 보세요.</div>') + '</div>';
        }, function (e) { var b = e.target.closest('.result'); if (b) jumpTo(b.dataset.id); });
    }
    function openSearch() {
        openPanel('검색', function (body) {
            if (body.querySelector('.searchbox')) { body._run(); return; }
            body.innerHTML = '<div class="searchbox"><input type="search" placeholder="찾을 말" enterkeyhint="search"></div><div class="scroll" id="search-results"></div>';
            var q = $('input', body), out = $('#search-results', body);
            body._run = function () {
                var s = q.value.trim().toLowerCase();
                if (!s) { out.innerHTML = ''; return; }
                var hits = state.store.chat.filter(function (m) { return (visibleText(m.text) || '').toLowerCase().indexOf(s) >= 0; }).reverse();
                out.innerHTML = hits.length ? hits.slice(0, 300).map(function (m) { return resultHTML(m, q.value.trim()); }).join('')
                    : '<div class="empty">찾는 말이 없어요.</div>';
            };
            q.addEventListener('input', body._run);
            setTimeout(function () { q.focus(); }, 80);
        }, function (e) { var b = e.target.closest('.result'); if (b) jumpTo(b.dataset.id); });
    }

    // ---------------------------------------------------------------- 덮개 화면
    function openPanel(title, draw, onClick) {
        var p = $('#panel'), body = $('#panel-body');
        $('#panel-title').textContent = title;
        body.innerHTML = ''; body._run = null; body._view = null;
        body.onclick = onClick || null;
        state.panel = { refresh: function () { draw(body); } };
        draw(body);
        p.hidden = false;
        return body;
    }
    function closePanel() {
        $('#panel').hidden = true;
        $('#panel-body').innerHTML = '';
        state.panel = null;
    }
    $('#panel-back').addEventListener('click', closePanel);
    longPress($('#panel-body'), '.paper', function () { if (state.panel && state.panel.day) letterMenu(state.panel.day); });

    // ================================================================== 편지
    var letterBox = $('#letter-list');

    function renderLetters() {
        if (!state.cfgLoaded) return;
        var L = state.store.letters, days = Object.keys(L).sort().reverse(), today = letterDay();
        var html = '';
        if (!L[today]) {
            html += '<button type="button" class="btn primary block get-letter" id="btn-letter"' + (state.letterBusy ? ' disabled' : '') + '>' +
                (state.letterBusy ? '편지 쓰는 중… (1~2분)' : '✉️ 오늘 편지 받기') + '</button>';
        }
        if (!days.length) html += '<div class="empty">아직 편지가 없어요.\n하루에 한 통, 그날 나눈 이야기로 ' + esc(aiName()) + josa(aiName(), '이', '가') + ' 편지를 써요.</div>';
        days.forEach(function (d) {
            var lt = L[d], n = (lt.replies || []).length;
            html += '<button type="button" class="letter-card" data-day="' + esc(d) + '"><div class="d"><span>' + dayLabel(d) + '</span><span>' +
                (n ? '답장 ' + n : '') + '</span></div><div class="p">' + esc((lt.body || '').slice(0, 140)) + '</div></button>';
        });
        letterBox.innerHTML = html;
    }
    function josa(word, yes, no) {
        var c = word.charCodeAt(word.length - 1);
        if (c < 0xAC00 || c > 0xD7A3) return no;
        return (c - 0xAC00) % 28 ? yes : no;
    }
    letterBox.addEventListener('click', function (e) {
        if (e.target.closest('#btn-letter')) { getLetter(letterDay(), false); return; }
        var c = e.target.closest('.letter-card');
        if (c) openLetter(c.dataset.day);
    });
    longPress(letterBox, '.letter-card', function (el) { letterMenu(el.dataset.day); });

    async function getLetter(day, force) {
        if (state.letterBusy) return;
        state.letterBusy = true; renderLetters();
        if (state.panel && state.panel.refresh) state.panel.refresh();
        try {
            var inputs = { date: day };
            if (force) inputs.force = 'true';
            var r = await runAI('letter', inputs);
            if (r.result === 'success') { setStore(r.data); if (!state.store.letters[day]) toast('편지가 아직 안 보여요. 잠시 뒤 ↻ 해 주세요'); }
            else toast('편지를 못 받았어요.\nGitHub → Actions → ai 기록을 확인해 주세요', 3500);
        } catch (e) { toast(errText(e), 3000); }
        state.letterBusy = false; renderLetters();
        if (state.panel && state.panel.refresh) state.panel.refresh();
    }
    function letterMenu(day) {
        var lt = state.store.letters[day];
        if (!lt) return;
        sheet([
            { icon: '↻', label: '다시 쓰기', run: async function () {
                if (await confirmBox('이 날 편지를 새로 쓸까요?\n지금 편지와 답장은 사라져요.', '다시 쓰기')) getLetter(day, true);
            } },
            { icon: '⧉', label: '복사', run: function () { copy(lt.body || ''); } },
            { icon: '🗑', label: '삭제', danger: true, run: async function () {
                if (!(await confirmBox('이 편지를 지울까요?', '삭제', true))) return;
                if (state.panel && state.panel.day === day) closePanel();
                saveChat(function (d) { delete d.letters[day]; }, '편지 삭제').catch(function (e) { toast(errText(e)); });
            } }
        ], dayLabel(day));
    }

    function openLetter(day) {
        openPanel(shortDay(day) + ' 편지', function (b) { drawLetter(b, day); }, null);
        state.panel.day = day;
    }
    function drawLetter(b, day) {
        var lt = state.store.letters[day];
        if (!lt) { b.innerHTML = '<div class="empty">' + (state.letterBusy ? '편지 쓰는 중…' : '편지가 없어요.') + '</div>'; return; }
        var reps = lt.replies || [], aiCount = reps.filter(function (r) { return r.from === 'ai'; }).length;
        var limit = +opt('max_letter_replies'), busy = !!state.replyBusy[day];
        var draft = b.querySelector('textarea') ? b.querySelector('textarea').value : '';
        var scroller = b.querySelector('.scroll'), top = scroller ? scroller.scrollTop : 0;
        var html = '<div class="scroll"><div class="paper"><span class="date">' + dayLabel(day) + '</span>' + esc(lt.body) + '</div><div class="thread">';
        reps.forEach(function (r) {
            html += '<div class="r ' + r.from + '">' + esc(r.text) + '<small>' + (r.from === 'ai' ? esc(aiName()) : '나') + ' · ' + shortDay(r.at.slice(0, 10)) + ' ' + timeLabel(r.at) + '</small></div>';
        });
        if (busy) html += '<div class="r ai typing" aria-label="답글 쓰는 중"><i></i><i></i><i></i></div>';
        if (aiCount >= limit) html += '<div class="note">이 편지에는 답글을 더 받을 수 없어요.</div>';
        html += '</div></div>';
        if (aiCount < limit) {
            html += '<form class="composer letter-reply"><textarea rows="1" placeholder="답장 쓰기"></textarea>' +
                '<button type="submit" class="send" aria-label="보내기"' + (busy ? ' disabled' : '') + '>➤</button></form>';
        }
        b.innerHTML = html;
        var sc = b.querySelector('.scroll');
        sc.scrollTop = top;
        var f = b.querySelector('form');
        if (!f) return;
        var ta = $('textarea', f);
        ta.value = draft; autosize(ta);
        ta.addEventListener('input', function () { autosize(ta); });
        f.addEventListener('submit', function (e) {
            e.preventDefault();
            var v = ta.value.trim();
            if (!v || state.replyBusy[day]) return;
            ta.value = '';
            sendLetterReply(day, v);
        });
    }
    async function sendLetterReply(day, text) {
        var item = { id: uid('r'), from: 'me', text: text, at: stamp() };
        state.replyBusy[day] = true;
        var lt = state.store.letters[day];
        if (lt) { lt.replies = (lt.replies || []).concat([item]); }
        if (state.panel && state.panel.refresh) state.panel.refresh();
        try {
            await saveChat(function (d) {
                var L = d.letters[day];
                if (!L) throw new Error('그 날 편지가 없어요.');
                L.replies = L.replies || [];
                if (!L.replies.some(function (x) { return x.id === item.id; })) L.replies.push(item);
            }, '편지 답장');
            var r = await runAI('reply', { date: day });
            if (r.result === 'success') setStore(r.data);
            else toast('답글을 못 받았어요.\nGitHub → Actions → ai 기록을 확인해 주세요', 3500);
        } catch (e) {
            toast(errText(e), 3000);
            refresh();
        }
        state.replyBusy[day] = false;
        if (state.panel && state.panel.refresh) state.panel.refresh();
        var sc = $('#panel-body .scroll');
        if (sc) sc.scrollTop = sc.scrollHeight;
    }

    // ================================================================== 오늘의 질문
    var qBox = $('#question-list');
    state.qBusy = {};
    function qHour() { var h = state.cfg.question_hour; h = (h === undefined || h === '' ? 21 : +h) % 24; return (h < 12 ? '오전 ' : '오후 ') + ((h % 12) || 12) + '시'; }
    function qCard(q, isToday) {
        var H = '<div class="q-card"><div class="q-date">' + shortDay(q.date) + (isToday ? ' · 오늘' : '') + '</div><div class="q-text">Q. ' + esc(q.q) + '</div>';
        if (q.me && q.me.text) H += '<div class="q-ans me"><b>나</b>' + esc(q.me.text) + '</div>';
        else if (isToday) H += '<form class="q-form" data-day="' + esc(q.date) + '"><textarea id="q-input" placeholder="내 답 쓰기"></textarea>' +
            '<div class="btn-row"><button type="submit" class="btn small primary">답하기</button></div></form>';
        else H += '<div class="q-ans locked">답하지 않았어요</div>';
        if (q.ai && q.ai.text) {
            H += '<div class="q-ans ai"><b>' + esc(aiName()) + '</b>' + esc(q.ai.text) +
                (q.ai.react ? '<div class="q-react">💬 ' + esc(q.ai.react) + '</div>' : '') + '</div>';
        } else if (q.me && q.me.text) {
            H += state.qBusy[q.date] ? '<div class="q-ans wait">' + esc(aiName()) + josa(aiName(), '이', '가') + ' 답하는 중…</div>'
                : '<div class="btn-row"><button type="button" class="btn small ghost" data-qretry="' + esc(q.date) + '">' + esc(aiName()) + '의 답 받기</button></div>';
        } else {
            H += '<div class="q-ans locked">🔒 내가 답하면 ' + esc(aiName()) + '의 답이 열려요</div>';
        }
        return H + '</div>';
    }
    function renderQuestions() {
        if (!state.cfgLoaded || !qBox) return;
        var Q = state.store.questions || {}, today = letterDay();
        var days = Object.keys(Q).sort().reverse().filter(function (d) { return d !== today; });
        var draft = $('#q-input') ? $('#q-input').value : '';
        var H = '';
        if (Q[today]) H += qCard(Q[today], true);
        else {
            var off = state.cfg.question === false;
            H += '<div class="q-card"><div class="q-date">' + shortDay(today) + ' · 오늘</div>' +
                '<div class="q-text" style="font-weight:600;color:var(--sub)">' + (off ? '매일 질문이 꺼져 있어요 (설정 → 오늘의 질문)' : '오늘의 질문은 ' + qHour() + '쯤 와요') + '</div>' +
                '<div class="btn-row"><button type="button" class="btn small primary" id="q-get"' + (state.qGetting ? ' disabled' : '') + '>' +
                (state.qGetting ? '질문 가져오는 중…' : '지금 받기') + '</button></div></div>';
        }
        if (days.length) H += '<div class="q-sec">지난 질문</div>' + days.map(function (d) { return qCard(Q[d], false); }).join('');
        qBox.innerHTML = H;
        var ta = $('#q-input');
        if (ta) { ta.value = draft; autosize(ta); ta.addEventListener('input', function () { autosize(ta); }); }
    }
    qBox.addEventListener('click', function (e) {
        if (e.target.closest('#q-get')) { getQuestion(); return; }
        var r = e.target.closest('[data-qretry]');
        if (r) requestAnswer(r.dataset.qretry);
    });
    qBox.addEventListener('submit', function (e) {
        e.preventDefault();
        var f = e.target.closest('.q-form'), ta = $('#q-input');
        if (!f || !ta || !ta.value.trim()) return;
        sendAnswer(f.dataset.day, ta.value.trim());
    });
    async function getQuestion() {
        if (state.qGetting) return;
        state.qGetting = true; renderQuestions();
        try {
            var r = await runAI('question', { date: letterDay() });
            if (r.result === 'success') setStore(r.data);
            else toast('질문을 못 받았어요. GitHub → Actions → ai 기록을 확인해 주세요', 3500);
        } catch (e) { toast(errText(e), 3000); }
        state.qGetting = false; renderQuestions();
    }
    async function sendAnswer(day, text) {
        var item = { text: text, at: stamp() };
        var q = (state.store.questions || {})[day];
        if (q) q.me = item;
        state.qBusy[day] = true; renderQuestions();
        try {
            await saveChat(function (d) {
                d.questions = d.questions || {};
                if (!d.questions[day]) throw new Error('그 날 질문이 없어요.');
                d.questions[day].me = item;
            }, '질문 답');
        } catch (e) {
            state.qBusy[day] = false; toast('저장하지 못했어요. ' + errText(e), 3000); refresh(); return;
        }
        state.qBusy[day] = false;
        requestAnswer(day);
    }
    async function requestAnswer(day) {
        if (state.qBusy[day]) return;
        state.qBusy[day] = true; renderQuestions();
        try {
            var r = await runAI('answer', { date: day });
            if (r.result === 'success') setStore(r.data);
            else toast('답을 못 받았어요. GitHub → Actions → ai 기록을 확인해 주세요', 3500);
        } catch (e) { toast(errText(e), 3000); }
        state.qBusy[day] = false; renderQuestions();
    }

    // ================================================================== 설정
    var setBox = $('#settings');
    var PROMPTS = [
        ['character', '캐릭터 프롬프트', '성격·관계·말투·배경 등 캐릭터 설명을 통째로 붙여 넣으세요.', '', true],
        ['user', '{user}에 대해', '캐릭터가 알아야 할 나에 대한 정보 (선택)', ''],
        ['examples', '말투 예시', '이런 식으로 말했으면 하는 예시 (선택)', ''],
        ['rules', '절대 규칙', '절대 하면 안 되는 것 · 꼭 지킬 것 (선택)', ''],
        ['chat', '메시지 쓰는 법', '메시지 답장을 어떻게 쓸지', '짧은 말풍선 1~3개. 메신저처럼 자연스럽게.'],
        ['letter', '편지 쓰는 법', '하루 한 통 편지를 어떻게 쓸지', '손편지. 500~900자. 오늘 나눈 이야기를 떠올리며.'],
        ['reply', '답글 쓰는 법', '편지에 단 내 답장에 다는 답글', '짧은 추신. 2~5문장.'],
        ['photo', '사진 규칙', "AI가 (사진: 설명) 카드를 보내는 규칙. 안 보내게 하려면 '사진은 보내지 마.'",
            '- 아주 가끔(대화 여러 번에 한 번 정도), 상황에 어울릴 때만 사진을 보낼 수 있어. 그때는 말풍선 하나를 통째로 (사진: 무엇을 찍은 사진인지 짧은 설명) 형식으로 써. 괄호는 사진에만 써.']
    ];
    var THINK = [['off', '끄기'], ['low', '낮음'], ['medium', '보통'], ['high', '높음']];
    // 칸 정의: k = config 경로, type = text | area | list | num | bool | think
    var FIELDS = [
        { k: 'ai_name', type: 'text' }, { k: 'user_name', type: 'text' }, { k: 'timezone', type: 'text' }, { k: 'ai_photo', type: 'hidden' }
    ].concat(PROMPTS.map(function (p) { return { k: 'prompt.' + p[0], type: 'area' }; })).concat([
        { k: 'models.main', type: 'list' }, { k: 'models.light', type: 'list' },
        { k: 'think.chat', type: 'think' }, { k: 'think.letter', type: 'think' },
        { k: 'temperature', type: 'num' }, { k: 'max_bubbles', type: 'num' }, { k: 'one_sentence', type: 'bool' },
        { k: 'no_period', type: 'bool', def: true }, { k: 'auto_status', type: 'bool', def: true },
        { k: 'push_preview', type: 'bool', def: true },
        { k: 'proactive', type: 'bool', def: false }, { k: 'proactive_per_day', type: 'num' }, { k: 'proactive_gap', type: 'num' },
        { k: 'quiet_start', type: 'num' }, { k: 'quiet_end', type: 'num' },
        { k: 'question', type: 'bool', def: true }, { k: 'question_hour', type: 'num' },
        { k: 'max_chat_replies_per_day', type: 'num' }, { k: 'max_letter_replies', type: 'num' },
        { k: 'memory_every', type: 'num' }, { k: 'memory_chars', type: 'num' },
        { k: 'history', type: 'num' }, { k: 'history_days', type: 'num' }
    ]);
    function getPath(o, k) { return k.split('.').reduce(function (a, p) { return a == null ? undefined : a[p]; }, o); }
    function setPath(o, k, v) {
        var ps = k.split('.'), last = ps.pop();
        ps.forEach(function (p) { if (!o[p] || typeof o[p] !== 'object' || Array.isArray(o[p])) o[p] = {}; o = o[p]; });
        if (v === undefined) delete o[last]; else o[last] = v;
    }
    function toForm(f, v) {      // config 값 → 칸에 넣을 글자
        if (f.type === 'list') return (v || []).join('\n');
        if (f.type === 'bool') return (v === undefined || v === null ? !!f.def : v) ? 'true' : 'false';
        if (f.type === 'think') return String(v || 'high');
        if (f.type === 'text' && f.k === 'timezone') return v || 'Asia/Seoul';
        return v === undefined || v === null ? '' : String(v);
    }
    function fromForm(f, s) {    // 칸 글자 → config 값
        if (f.type === 'list') return s.split('\n').map(function (x) { return x.trim(); }).filter(Boolean);
        if (f.type === 'bool') return s === 'true';
        if (f.type === 'num') { var t = s.trim(); if (!t) return undefined; var n = Number(t); return isFinite(n) ? n : undefined; }
        if (f.type === 'text') return s.trim();
        return s;
    }
    function fieldEl(k) { return setBox.querySelector('[data-k="' + k + '"]'); }
    function readField(f) {
        var el = fieldEl(f.k);
        if (!el) return null;
        return f.type === 'bool' ? (el.checked ? 'true' : 'false') : el.value;
    }

    var settingsDirty = false;
    function renderSettings() {
        if (!state.cfgLoaded || settingsDirty) { renderMemory(); return; }
        var c = state.cfg, tzHere = '';
        try { tzHere = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) {}
        var tz = c.timezone || 'Asia/Seoul';
        var H = '';
        if (!(c.models && ((c.models.main || []).length || (c.models.light || []).length)))
            H += '<div class="notice warn">AI 모델 이름이 아직 없어요. 아래 <b>AI → 모델</b>에 넣고 저장해야 답장이 와요.</div>';
        if (!(c.prompt && c.prompt.character))
            H += '<div class="notice">캐릭터 프롬프트를 <b>프롬프트 → 캐릭터 프롬프트</b> 칸에 붙여 넣고 저장하세요. 암호화돼서 저장돼요.</div>';

        // 1. 프로필
        H += '<section class="sec"><h2>프로필</h2><div class="card">' +
            '<div class="profile-pic"><span class="avatar lg" id="set-avatar"></span><div class="btns">' +
            '<button type="button" class="btn small ghost" id="btn-pic">사진 바꾸기</button>' +
            '<button type="button" class="btn small ghost" id="btn-pic-del"' + (c.ai_photo ? '' : ' hidden') + '>사진 빼기</button>' +
            '<input type="file" accept="image/*" id="pic-input" hidden><input type="hidden" data-k="ai_photo"></div></div>' +
            textField('ai_name', 'AI 이름', '') + textField('user_name', 'AI가 나를 부를 이름', '') +
            textField('timezone', '시간대', '기기 시간대와 같아야 해요. 예: Asia/Seoul, America/New_York') +
            (tzHere && tzHere !== tz ? '<div class="notice warn">이 기기 시간대(' + esc(tzHere) + ')와 설정(' + esc(tz) + ')이 달라요. 같게 맞춰 주세요.</div>' : '') +
            '</div></section>';

        // 2. 프롬프트
        H += '<section class="sec"><h2>프롬프트</h2><div class="card"><div class="field"><div class="help" style="margin:0">' +
            '<code>{ai}</code> <code>{user}</code>는 이름으로 바뀌어요. <code>{user}이(가)</code>처럼 쓰면 조사도 받침에 맞게 바뀌어요.</div></div>';
        PROMPTS.forEach(function (p) {
            H += '<div class="field"><label>' + esc(p[1]) + ' <span class="count" data-count="prompt.' + p[0] + '"></span></label>' +
                '<div class="help">' + esc(p[2]) + '</div>' +
                '<textarea data-k="prompt.' + p[0] + '" class="' + (p[4] ? 'big' : '') + '" placeholder="' + esc(p[3] ? '비우면: ' + p[3] : '') + '"></textarea></div>';
        });
        H += '</div></section>';

        // 3. AI
        H += '<section class="sec"><h2>AI</h2><div class="card">' +
            '<div class="field"><label>편지용 모델</label><div class="help">한 줄에 하나, 위에서부터 시도해요. Claude는 <code>claude-opus-5-5</code> 처럼(Secret ANTHROPIC_API_KEY 필요), Gemini는 AI Studio 모델 목록의 이름을 넣으세요.</div>' +
            '<textarea data-k="models.main" placeholder="모델 이름 (한 줄에 하나)" autocapitalize="off" autocorrect="off" spellcheck="false"></textarea></div>' +
            '<div class="field"><label>메시지용 모델</label><div class="help">메시지 답장 · 편지 답글 · 기억 정리에 써요. 가볍고 빠른 모델을 추천해요.</div>' +
            '<textarea data-k="models.light" placeholder="모델 이름 (한 줄에 하나)" autocapitalize="off" autocorrect="off" spellcheck="false"></textarea></div>' +
            '<div class="field"><div class="help" style="margin:0">생각 단계는 높을수록 깊지만 느리고 무료 한도를 빨리 써요.</div></div>' +
            thinkField('think.chat', '생각 단계 · 메시지') + thinkField('think.letter', '생각 단계 · 편지') +
            numField('temperature', '창의성 (0~2 · Gemini만)', 0, 2, 0.05, '0.95') +
            numField('max_bubbles', '말풍선 최대 개수', 1, 8, 1, '4') +
            '<div class="field row2"><label>한 문장씩 끊기</label><label class="switch"><input type="checkbox" data-k="one_sentence"><span></span></label></div>' +
            '<div class="field row2"><label>AI가 상태메시지 바꾸기<div class="help" style="margin:2px 0 0;font-weight:400">기분이 바뀌면 가끔 스스로 바꿔요</div></label><label class="switch"><input type="checkbox" data-k="auto_status"><span></span></label></div>' +
            '<div class="field row2"><label>마침표(.)·쉼표(,) 빼기<div class="help" style="margin:2px 0 0;font-weight:400">? ! ~ … 는 그대로 둬요</div></label><label class="switch"><input type="checkbox" data-k="no_period"><span></span></label></div>' +
            numField('max_chat_replies_per_day', '하루 답장 한도', 1, 999, 1, '60') +
            numField('max_letter_replies', '편지 답글 한도', 0, 50, 1, '5') +
            numField('memory_every', '기억 정리 주기 (메시지 N개마다)', 5, 500, 1, '40') +
            numField('memory_chars', '기억 길이 (자)', 100, 5000, 50, '600') +
            numField('history', '읽을 대화 (최근 N개)', 5, 200, 1, '30') +
            numField('history_days', '읽을 대화 (최근 N일)', 0.5, 60, 0.5, '3') +
            '</div></section>';

        // 4. 기억
        H += '<section class="sec"><h2>기억</h2><div class="card" id="memory-card"></div></section>';

        // 5. 보관함
        H += '<section class="sec"><h2>보관함</h2><div class="card"><div class="field"><div class="help" style="margin:0">채팅창에는 90일 동안 남고, 지난달까지의 대화는 달마다 따로 보관돼요.</div>' +
            '<div class="btn-row"><button type="button" class="btn small ghost" id="btn-archive">월별 보관함 열기</button></div></div></div></section>';

        // 선톡
        H += '<section class="sec"><h2>선톡</h2><div class="card">' +
            '<div class="field row2"><label>' + esc(aiName()) + josa(aiName(), '이', '가') + ' 먼저 연락하기<div class="help" style="margin:2px 0 0;font-weight:400">매시간 확인해서 때가 맞으면 먼저 카톡을 보내요</div></label>' +
            '<label class="switch"><input type="checkbox" data-k="proactive"><span></span></label></div>' +
            numField('proactive_per_day', '하루 최대', 1, 8, 1, '2') +
            numField('proactive_gap', '마지막 대화 뒤 최소 (시간)', 1, 24, 0.5, '3') +
            numField('quiet_start', '조용한 시간 시작 (시)', 0, 23, 1, '1') +
            numField('quiet_end', '조용한 시간 끝 (시)', 0, 23, 1, '8') +
            '<div class="field"><div class="help" style="margin:0">답 없는 선톡이 2번 이어지면 기다려요. 시간은 정각이 아니라 랜덤하게 와요.</div>' +
            '<div class="btn-row"><button type="button" class="btn small ghost" id="btn-pro-test"' + (state.proBusy ? ' disabled' : '') + '>' +
            (state.proBusy ? '보내는 중…' : '지금 선톡 받아 보기') + '</button></div></div></div></section>';

        // 오늘의 질문
        H += '<section class="sec"><h2>오늘의 질문</h2><div class="card">' +
            '<div class="field row2"><label>매일 질문 받기<div class="help" style="margin:2px 0 0;font-weight:400">정한 시각쯤 질문이 오고 알림이 와요</div></label>' +
            '<label class="switch"><input type="checkbox" data-k="question"><span></span></label></div>' +
            numField('question_hour', '질문이 오는 시각 (시)', 0, 23, 1, '21') + '</div></section>';

        // 알림
        H += '<section class="sec"><h2>알림</h2><div class="card"><div id="push-card"><div class="field"><div class="help" style="margin:0">확인하는 중…</div></div></div>' +
            '<div class="field row2"><label>알림에 내용 보이기<div class="help" style="margin:2px 0 0;font-weight:400">끄면 「새 메시지가 왔어요」만 떠요</div></label>' +
            '<label class="switch"><input type="checkbox" data-k="push_preview"><span></span></label></div></div></section>';

        // 6. 이 기기
        var repo = Core.repo();
        H += '<section class="sec"><h2>이 기기</h2><div class="card">' +
            '<div class="field"><div class="label">저장소</div><div class="help mono" style="margin:4px 0 0">' + esc(repo) + '</div>' +
            '<div class="btn-row"><a class="btn small ghost" href="https://github.com/' + esc(repo) + '/actions" target="_blank" rel="noopener">Actions 기록 열기</a></div></div>' +
            '<div class="field"><div class="label">GitHub 토큰</div><div class="help">' + (Core.token() ? '이 기기에 저장돼 있어요. 만료되면 새로 만들어 바꿔 주세요.' : '없음') + '</div>' +
            '<div class="btn-row"><button type="button" class="btn small ghost" id="btn-token">토큰 바꾸기</button><button type="button" class="btn small ghost" id="btn-token-del">지우기</button></div></div>' +
            '<div class="field"><div class="label">열쇠 (VAULT_KEY)</div><div class="help">대화를 여는 열쇠예요. 다른 기기에서도 같은 열쇠를 넣어야 해요. 잃어버리면 대화를 못 열어요.</div>' +
            '<div class="keybox mono" id="key-show" style="font-size:14px;cursor:pointer">••••••••••••  (눌러서 보기)</div>' +
            '<div class="btn-row"><button type="button" class="btn small ghost" id="btn-key-copy">복사</button><button type="button" class="btn small ghost" id="btn-key-change">바꾸기</button></div></div>' +
            '</div></section>';

        setBox.innerHTML = H;
        FIELDS.forEach(function (f) {
            var el = fieldEl(f.k);
            if (!el) return;
            var v = toForm(f, getPath(c, f.k));
            if (f.type === 'bool') el.checked = v === 'true'; else el.value = v;
            f.orig = v;
        });
        paintAvatar($('#set-avatar'));
        $$('textarea', setBox).forEach(function (t) { autosize(t); });
        updateCounts();
        renderMemory();
        renderPush();
        markDirty();
    }
    function textField(k, label, help) {
        return '<div class="field"><label>' + esc(label) + '</label>' + (help ? '<div class="help">' + esc(help) + '</div>' : '') +
            '<input type="text" data-k="' + k + '" autocapitalize="off" autocorrect="off" spellcheck="false"></div>';
    }
    function numField(k, label, min, max, step, ph) {
        return '<div class="field row2"><label>' + esc(label) + '</label><input type="number" inputmode="decimal" data-k="' + k + '" min="' + min + '" max="' + max + '" step="' + step + '" placeholder="' + ph + '"></div>';
    }
    function thinkField(k, label) {
        return '<div class="field row2"><label>' + esc(label) + '</label><select data-k="' + k + '">' +
            THINK.map(function (t) { return '<option value="' + t[0] + '">' + t[1] + '</option>'; }).join('') + '</select></div>';
    }
    function updateCounts() {
        $$('[data-count]', setBox).forEach(function (s) {
            var el = fieldEl(s.dataset.count);
            s.textContent = el && el.value ? el.value.length.toLocaleString() + '자' : '';
        });
    }
    function changedFields() {
        return FIELDS.filter(function (f) { var v = readField(f); return v !== null && v !== f.orig; });
    }
    function markDirty() {
        settingsDirty = changedFields().length > 0;
        $('#save-bar').hidden = !settingsDirty;
    }
    setBox.addEventListener('input', function (e) {
        if (e.target.matches('textarea')) autosize(e.target);
        if (e.target.dataset && e.target.dataset.k) { updateCounts(); markDirty(); }
    });
    setBox.addEventListener('change', function (e) { if (e.target.dataset && e.target.dataset.k) markDirty(); });

    $('#btn-revert').addEventListener('click', function () { settingsDirty = false; renderSettings(); });
    $('#btn-save').addEventListener('click', saveSettings);
    async function saveSettings() {
        var changed = changedFields();
        if (!changed.length) return;
        var bad = changed.filter(function (f) {
            if (f.type !== 'num') return false;
            var t = readField(f).trim();
            return t && !isFinite(Number(t));
        });
        if (bad.length) { toast('숫자 칸을 확인해 주세요.'); return; }
        var tzF = changed.find(function (f) { return f.k === 'timezone'; });
        if (tzF) {
            try { Intl.DateTimeFormat('en', { timeZone: readField(tzF).trim() }); }
            catch (e) { toast('시간대 이름이 틀렸어요. 예: Asia/Seoul'); return; }
        }
        var btn = $('#btn-save');
        btn.disabled = true; btn.textContent = '저장 중…';
        var vals = changed.map(function (f) { return [f, fromForm(f, readField(f))]; });
        try {
            var cfg = await Core.modifyJSON(CONFIG, {}, function (d) {
                vals.forEach(function (fv) {
                    var v = fv[1];
                    if (fv[0].type === 'text' && v === '' && fv[0].k !== 'ai_photo') v = undefined;
                    if (fv[0].k === 'ai_photo' && !v) v = undefined;
                    setPath(d, fv[0].k, v);
                });
                return d;
            }, '설정');
            settingsDirty = false;
            setConfig(cfg);
            renderSettings();
            renderChat();
            toast('저장했어요');
        } catch (e) { toast(errText(e), 3000); }
        btn.disabled = false; btn.textContent = '저장';
    }

    setBox.addEventListener('click', async function (e) {
        var t = e.target.closest('button, #key-show');
        if (!t) return;
        if (t.id === 'btn-pic') { $('#pic-input').click(); }
        else if (t.id === 'btn-pic-del') {
            fieldEl('ai_photo').value = '';
            $('#set-avatar').style.backgroundImage = ''; $('#set-avatar').textContent = '';
            t.hidden = true; markDirty();
        }
        else if (t.id === 'btn-archive') openArchive();
        else if (t.id === 'btn-token') changeToken();
        else if (t.id === 'btn-token-del') {
            if (await confirmBox('이 기기에서 GitHub 토큰을 지울까요?\n다시 쓰려면 토큰을 새로 넣어야 해요.', '지우기', true)) { Core.token(''); location.reload(); }
        }
        else if (t.id === 'key-show') { t.textContent = Core.keyText() || '(없음)'; t.style.fontSize = '15px'; }
        else if (t.id === 'btn-key-copy') copy(Core.keyText());
        else if (t.id === 'btn-key-change') changeKey();
        else if (t.id === 'btn-memory-save') saveMemory();
        else if (t.id === 'btn-memory-run') rerunMemory();
        else if (t.id === 'push-setup') pushSetup();
        else if (t.id === 'push-key-copy') copy(pushDraft && pushDraft.priv);
        else if (t.id === 'push-key-done') pushSetupDone();
        else if (t.id === 'push-on') pushOn();
        else if (t.id === 'push-off') pushOff();
        else if (t.id === 'push-test') pushTest();
        else if (t.id === 'btn-pro-test') proactiveTest(t);
    });
    setBox.addEventListener('change', async function (e) {
        if (e.target.id === 'push-saved') { $('#push-key-done').disabled = !e.target.checked; return; }
        if (e.target.id !== 'pic-input') return;
        var file = e.target.files && e.target.files[0];
        e.target.value = '';
        if (!file) return;
        toast('사진 올리는 중…');
        try {
            var up = await Core.uploadImage(file, 'profile');
            imgURL[up.path] = up.url;
            fieldEl('ai_photo').value = up.path;
            var a = $('#set-avatar'); a.textContent = ''; a.style.backgroundImage = 'url("' + up.url + '")';
            $('#btn-pic-del').hidden = false;
            markDirty();
            toast('아래 저장을 눌러야 바뀌어요');
        } catch (err) { toast('사진을 올리지 못했어요. ' + errText(err), 3000); }
    });

    async function changeToken() {
        var v = await editBox('새 GitHub 토큰을 붙여 넣으세요', '');
        if (v === null || !v.trim()) return;
        var old = Core.token();
        Core.token(v.trim());
        try { await Core.api(''); toast('토큰을 바꿨어요'); renderSettingsForce(); }
        catch (e) { Core.token(old); toast('이 토큰으로는 저장소에 들어갈 수 없어요.\n' + errText(e), 3500); }
    }
    async function changeKey() {
        var v = await editBox('열쇠를 붙여 넣으세요.\n(저장소 Secret VAULT_KEY와 같은 열쇠여야 해요)', '');
        if (v === null || !v.trim()) return;
        var old = Core.keyText();
        Core.keyText(v.trim());
        try { await Core.readJSON(CONFIG, null); toast('열쇠를 바꿨어요'); refresh(); renderSettingsForce(); }
        catch (e) { Core.keyText(old); toast(errText(e), 3000); }
    }
    function renderSettingsForce() { settingsDirty = false; renderSettings(); }

    // ---------------------------------------------------------------- 기억
    function renderMemory() {
        var box = $('#memory-card');
        if (!box) return;
        var s = state.store, m = s.memory || {}, upto = m.upto || '';
        var since = s.chat.filter(function (r) { return r.at > upto && !oocOnly(r); }).length;
        var left = Math.max(0, +opt('memory_every') - since);
        var ta = $('#memory-text'), editing = ta && ta.value !== (ta.dataset.orig || '');
        if (editing) {
            var st = $('#memory-status');
            if (st) st.textContent = statusText(m, left);
            return;
        }
        var logs = (s.memory_log || []).slice().reverse();
        box.innerHTML = '<div class="field"><label>지금 기억 <span class="count" id="memory-status"></span></label>' +
            '<div class="help">' + esc(aiName()) + josa(aiName(), '이', '가') + ' 대화할 때 참고하는 기억이에요. 직접 고쳐도 돼요.</div>' +
            '<textarea id="memory-text" class="big" placeholder="아직 없어요. 메시지가 쌓이거나 편지를 쓰면 정리돼요."></textarea>' +
            '<div class="btn-row"><button type="button" class="btn small primary" id="btn-memory-save" hidden>기억 저장</button>' +
            '<button type="button" class="btn small ghost" id="btn-memory-run"' + (state.memoryBusy ? ' disabled' : '') + '>' +
            (state.memoryBusy ? '정리하는 중…' : '지금 다시 정리') + '</button></div>' +
            (logs.length ? '<details class="log"><summary>지난 기억 ' + logs.length + '개</summary>' + logs.map(function (x) {
                return '<div class="item"><small>' + esc((x.at || '').slice(0, 16).replace('T', ' ')) + '</small>' + esc(x.summary) + '</div>';
            }).join('') + '</details>' : '') + '</div>';
        ta = $('#memory-text');
        ta.value = m.summary || '';
        ta.dataset.orig = ta.value;
        autosize(ta);
        $('#memory-status').textContent = statusText(m, left);
        ta.addEventListener('input', function () {
            autosize(ta);
            $('#btn-memory-save').hidden = ta.value === ta.dataset.orig;
        });
    }
    function statusText(m, left) { return (m.edited ? '직접 고침 · ' : '') + '다음 정리까지 메시지 ' + left + '개'; }
    async function saveMemory() {
        var ta = $('#memory-text');
        if (!ta) return;
        var v = ta.value;
        try {
            ta.dataset.orig = v;
            await saveChat(function (d) {
                d.memory = Object.assign({}, d.memory || {}, { summary: v, edited: true, at: stamp() });
            }, '기억 수정');
            toast('기억을 저장했어요');
        } catch (e) { ta.dataset.orig = ''; toast(errText(e), 3000); }
        renderMemory();
    }
    async function rerunMemory() {
        if (state.memoryBusy) return;
        state.memoryBusy = true; renderMemory();
        toast('기억을 다시 정리해요 (1분쯤)');
        try {
            var r = await runAI('memory');
            if (r.result === 'success') { var t = $('#memory-text'); if (t) t.dataset.orig = t.value; setStore(r.data); toast('기억을 다시 정리했어요'); }
            else toast('정리하지 못했어요.\nGitHub → Actions → ai 기록을 확인해 주세요', 3500);
        } catch (e) { toast(errText(e), 3000); }
        state.memoryBusy = false;
        var t2 = $('#memory-text'); if (t2) t2.dataset.orig = t2.value;
        renderMemory();
    }

    // ---------------------------------------------------------------- 알림 (아이폰은 홈 화면 앱에서만)
    var PUSH = 'data/push.json', pushDraft = null;
    var b64url = function (u8) { return Core.b64(u8).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
    function isIOS() { return /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }
    function standalone() { return matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; }
    function pushSupported() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; }
    function deviceName() { var u = navigator.userAgent; return /iPhone/.test(u) ? '아이폰' : /iPad/.test(u) ? '아이패드' : /Android/.test(u) ? '안드로이드' : 'PC'; }
    async function swReg() {
        return Promise.race([navigator.serviceWorker.ready, sleep(4000).then(function () { return null; })]);
    }
    async function currentSub() {
        if (!pushSupported()) return null;
        var reg = await swReg();
        return reg ? reg.pushManager.getSubscription() : null;
    }
    async function renderPush() {
        var box = $('#push-card');
        if (!box) return;
        var H = '<div class="field"><div class="help" style="margin:0">답장 · 편지 · 답글이 오면 이 기기로 알림이 와요.</div></div>';
        if (pushDraft) {
            H += '<div class="field"><div class="label">알림 열쇠</div><div class="keybox mono" style="font-size:14px">' + esc(pushDraft.priv) + '</div>' +
                '<div class="btn-row"><button type="button" class="btn small ghost" id="push-key-copy">복사</button></div>' +
                '<div class="help">이 열쇠를 GitHub 저장소 <b>Settings → Secrets and variables → Actions → New repository secret</b>, 이름 <b>PUSH_PRIVATE_KEY</b> 로 넣어 주세요. 대화 열쇠(VAULT_KEY)와는 다른 거예요.</div>' +
                '<label class="check"><input type="checkbox" id="push-saved"> Secret에 넣었어요</label>' +
                '<div class="btn-row"><button type="button" class="btn small primary" id="push-key-done" disabled>다음</button></div></div>';
            box.innerHTML = H; return;
        }
        if (isIOS() && !standalone()) {
            H += '<div class="field"><div class="notice">아이폰은 <b>홈 화면에 추가한 앱</b>에서만 알림을 켤 수 있어요.<br>Safari 공유 버튼 → 홈 화면에 추가 → 그 앱을 열고 여기서 켜 주세요.</div></div>';
            box.innerHTML = H; return;
        }
        if (!pushSupported()) {
            H += '<div class="field"><div class="notice">이 브라우저는 알림을 지원하지 않아요. (아이폰은 iOS 16.4 이상)</div></div>';
            box.innerHTML = H; return;
        }
        if (!state.cfg.push_public) {
            H += '<div class="field"><div class="help" style="margin:0 0 8px">처음 한 번, 알림 열쇠를 만들어 GitHub에 넣어야 해요.</div>' +
                '<button type="button" class="btn small primary" id="push-setup">알림 열쇠 만들기</button></div>';
            box.innerHTML = H; return;
        }
        var sub = null;
        try { sub = await currentSub(); } catch (e) {}
        var on = !!sub && Notification.permission === 'granted';
        H += '<div class="field"><div class="label">이 기기 (' + deviceName() + '): ' + (on ? '알림 켜짐 🔔' : '알림 꺼짐') + '</div>' +
            (Notification.permission === 'denied' ? '<div class="notice warn" style="margin-top:8px">알림이 막혀 있어요. ' + (isIOS() ? '아이폰 <b>설정 → 알림</b> 에서 이 앱을 찾아 허용해 주세요.' : '브라우저 주소창 왼쪽 자물쇠 → 알림 → 허용 으로 바꿔 주세요.') + '</div>' : '') +
            '<div class="btn-row">' + (on
                ? '<button type="button" class="btn small primary" id="push-test">시험 알림 보내기</button><button type="button" class="btn small ghost" id="push-off">이 기기 알림 끄기</button>'
                : '<button type="button" class="btn small primary" id="push-on">이 기기 알림 켜기</button>') + '</div>' +
            '<div class="help">알림 열쇠를 잃어버렸으면 <button type="button" class="btn small ghost" id="push-setup" style="min-height:26px;padding:0 8px;font-size:12px">다시 만들기</button></div></div>';
        if ($('#push-card') === box) box.innerHTML = H;
    }
    async function pushSetup() {
        if (state.cfg.push_public && !(await confirmBox('알림 열쇠를 새로 만들까요?\n켜 둔 기기들은 알림을 다시 켜야 해요.', '새로 만들기'))) return;
        var kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
        var jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
        var pub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
        pushDraft = { priv: jwk.d, pub: b64url(pub) };
        renderPush();
    }
    async function pushSetupDone() {
        var d = pushDraft;
        if (!d) return;
        try {
            var old = await currentSub().catch(function () { return null; });
            if (old) await old.unsubscribe().catch(function () {});
            if (state.cfg.push_public) await Core.modifyJSON(PUSH, { subs: [] }, function (x) { x.subs = []; return x; }, '알림 기기');
            var cfg = await Core.modifyJSON(CONFIG, {}, function (c) { c.push_public = d.pub; return c; }, '알림 열쇠');
            pushDraft = null;
            state.cfg = cfg; renderHeader();
            renderPush();
            toast('이제 「이 기기 알림 켜기」를 눌러 주세요');
        } catch (e) { toast(errText(e), 3000); }
    }
    async function pushOn() {
        var perm;
        try { perm = await Notification.requestPermission(); } catch (e) { perm = 'denied'; }
        if (perm !== 'granted') { toast('알림을 허용해야 켤 수 있어요'); renderPush(); return; }
        try {
            var reg = await swReg();
            if (!reg) throw new Error('알림 준비가 안 됐어요. 앱을 껐다 켜고 다시 해 주세요.');
            var sub = await reg.pushManager.getSubscription();
            if (sub && sub.options && sub.options.applicationServerKey && b64url(new Uint8Array(sub.options.applicationServerKey)) !== state.cfg.push_public) {
                await sub.unsubscribe(); sub = null;
            }
            if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Core.unb64(state.cfg.push_public) });
            var j = sub.toJSON();
            await Core.modifyJSON(PUSH, { subs: [] }, function (x) {
                x.subs = (x.subs || []).filter(function (s) { return s.endpoint !== j.endpoint; });
                x.subs.push({ endpoint: j.endpoint, keys: j.keys, device: deviceName(), at: stamp() });
                return x;
            }, '알림 기기');
            toast('알림을 켰어요 🔔\n「시험 알림 보내기」로 확인해 보세요', 3000);
        } catch (e) { toast(errText(e), 3500); }
        renderPush();
    }
    async function pushOff() {
        try {
            var sub = await currentSub();
            var ep = sub && sub.endpoint;
            if (sub) await sub.unsubscribe();
            if (ep) await Core.modifyJSON(PUSH, { subs: [] }, function (x) {
                x.subs = (x.subs || []).filter(function (s) { return s.endpoint !== ep; }); return x;
            }, '알림 기기');
            toast('이 기기 알림을 껐어요');
        } catch (e) { toast(errText(e), 3000); }
        renderPush();
    }
    async function proactiveTest(btn) {
        if (state.proBusy) return;
        state.proBusy = true; btn.disabled = true; btn.textContent = '보내는 중…';
        toast(aiName() + '에게 먼저 연락하게 할게요. 30초~1분쯤 걸려요', 3000);
        try {
            var r = await runAI('proactive', { force: 'true' });
            if (r.result === 'success') { setStore(r.data); toast('선톡이 왔어요 💬'); }
            else toast('보내지 못했어요. GitHub → Actions → ai 기록을 확인해 주세요', 3500);
        } catch (e) { toast(errText(e), 3000); }
        state.proBusy = false;
        var b = $('#btn-pro-test'); if (b) { b.disabled = false; b.textContent = '지금 선톡 받아 보기'; }
    }
    async function pushTest() {
        toast('시험 알림을 보내요. 30초~1분 안에 와요', 3000);
        try {
            var r = await runAI('ping');
            if (r.result !== 'success') toast('보내지 못했어요. GitHub → Actions → ai 기록을 확인해 주세요', 3500);
        } catch (e) { toast(errText(e), 3000); }
    }

    // ---------------------------------------------------------------- 보관함
    async function openArchive() {
        var body = openPanel('보관함', function () {}, async function (e) {
            var b = e.target.closest('.result[data-path]');
            if (!b) return;
            var month = b.dataset.month;
            var view = '<div class="empty">불러오는 중…</div>';
            var bb = openPanel(month.replace('-', '년 ') + '월 대화', function (x) {
                if (x._view !== view) { x._view = view; x.innerHTML = view; loadPhotos(x); loadStickers(x); }
            });
            try {
                var d = (await Core.readJSON(b.dataset.path, { chat: [] })).data;
                view = '<div class="scroll archive-view">' + archiveHTML(d.chat || []) + '</div>';
            } catch (err) { view = '<div class="empty">' + esc(errText(err)) + '</div>'; }
            if ($('#panel-body') === bb && state.panel) state.panel.refresh();
        });
        body.innerHTML = '<div class="empty">불러오는 중…</div>';
        try {
            var files = await Core.api('/contents/data/archive?ref=main&t=' + Date.now());
            var months = (files || []).map(function (f) { var m = /^chat-(\d{4}-\d{2})\.json$/.exec(f.name); return m && { month: m[1], path: f.path }; })
                .filter(Boolean).sort(function (a, b) { return a.month < b.month ? 1 : -1; });
            body.innerHTML = '<div class="scroll link-list">' + (months.length ? months.map(function (m) {
                return '<button type="button" class="result" data-path="' + esc(m.path) + '" data-month="' + esc(m.month) + '"><div class="x">' +
                    esc(m.month.replace('-', '년 ')) + '월</div></button>';
            }).join('') : '<div class="empty">아직 보관된 달이 없어요.</div>') + '</div>';
        } catch (e) {
            body.innerHTML = '<div class="empty">' + (e.status === 404 ? '아직 보관된 달이 없어요.\n다음 달부터 지난달 대화가 여기에 쌓여요.' : esc(errText(e))) + '</div>';
        }
    }
    function archiveHTML(chat) {      // 읽기 전용
        return rowsHTML(chat, null, false) || '<div class="empty">대화가 없어요.</div>';
    }

    // ================================================================== 다시 읽기
    var refreshing = null;
    function refresh(manual) {
        if (refreshing) return refreshing;
        refreshing = (async function () {
            try {
                var res = await Promise.all([Core.readJSON(CONFIG, {}), Core.readJSON(CHAT, EMPTY())]);
                state.cfgLoaded = true;
                setConfig(res[0].data || {});
                setStore(res[1].data);
                if (state.tab === 'settings') renderSettings();
                if (manual) toast('새로 읽었어요');
            } catch (e) {
                if (e.code === 'notoken' || e.code === 'nokey') { startWizard(); return; }
                toast(errText(e), 3500);
            } finally { refreshing = null; }
        })();
        return refreshing;
    }
    document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible' && $('#wizard').hidden && !state.running) refresh();
    });

    // ================================================================== 설치 마법사
    var wiz = $('#wizard');
    function startWizard() {
        $$('.tab').forEach(function (t) { t.hidden = true; });
        $('#tabbar').hidden = true;
        wiz.hidden = false;
        wizStep(Core.token() ? 2 : 1);
    }
    function wizStep(n, extra) {
        extra = extra || {};
        var H = '<h1>처음 설정</h1><p class="lead">이 기기에서 한 번만 하면 돼요.</p>';
        H += '<div class="step ' + (n > 1 ? 'done' : '') + '"><h2><span class="n">' + (n > 1 ? '✓' : '1') + '</span>GitHub 토큰</h2>';
        if (n === 1) {
            H += '<ol><li>GitHub 오른쪽 위 프사 → <b>Settings</b> → <b>Developer settings</b> → <b>Personal access tokens</b> → <b>Fine-grained tokens</b> → <b>Generate new token</b></li>' +
                '<li>Repository access: <b>Only select repositories</b> → <b>' + esc(Core.repo().split('/')[1]) + '</b></li>' +
                '<li>Permissions: <b>Contents</b> 와 <b>Actions</b> 를 <b>Read and write</b> 로 → Generate → 복사</li></ol>' +
                (extra.err ? '<div class="err">' + esc(extra.err) + '</div>' : '') +
                '<input type="password" id="wiz-token" placeholder="github_pat_…" autocapitalize="off" autocorrect="off" spellcheck="false">' +
                '<button type="button" class="btn primary block" id="wiz-token-ok">확인</button>';
        } else H += '<p>저장소 <b>' + esc(Core.repo()) + '</b>에 연결됐어요.</p>';
        H += '</div>';

        H += '<div class="step ' + (n < 2 ? 'off' : '') + '"><h2><span class="n">2</span>열쇠</h2>';
        if (n === 2 && extra.mode === 'new') {
            if (!extra.key) {
                H += '<p>대화를 잠그는 열쇠를 만들어요. 저장소는 공개라서, 이 열쇠가 있어야만 대화를 열 수 있어요.</p>' +
                    '<button type="button" class="btn primary block" id="wiz-newkey">새 열쇠 만들기</button>';
            } else {
                H += '<div class="keybox mono">' + esc(extra.key) + '</div>' +
                    '<button type="button" class="btn ghost block" id="wiz-copy">열쇠 복사</button>' +
                    '<p>이 열쇠를 저장소 <b>Settings → Secrets and variables → Actions → New repository secret</b>, 이름 <b>VAULT_KEY</b>로 넣고, ' +
                    '메모장 등에 따로 보관하세요. <b>잃어버리면 대화를 못 엽니다.</b></p>' +
                    '<label class="check"><input type="checkbox" id="wiz-saved"> Secret에 넣었고, 따로 보관했어요</label>' +
                    (extra.err ? '<div class="err">' + esc(extra.err) + '</div>' : '') +
                    '<button type="button" class="btn primary block" id="wiz-key-done" disabled>다음</button>';
            }
        } else if (n === 2 && extra.mode === 'paste') {
            H += '<p>이미 쓰고 있는 열쇠가 있어요. 다른 기기에서 만든 <b>같은 열쇠</b>를 붙여 넣어 주세요.</p>' +
                (extra.err ? '<div class="err">' + esc(extra.err) + '</div>' : '') +
                '<input type="password" id="wiz-key" placeholder="열쇠 붙여넣기" autocapitalize="off" autocorrect="off" spellcheck="false">' +
                '<button type="button" class="btn primary block" id="wiz-key-ok">확인</button>';
        } else if (n === 2) {
            H += '<p>확인하는 중…</p>';
        }
        H += '</div>';
        wiz.innerHTML = H;
        wiz._extra = extra;
        if (n === 2 && !extra.mode) detectKeyMode();
    }
    async function detectKeyMode() {
        try {
            var r = await Core.readJSON(CONFIG, null);
            wizStep(2, { mode: r.sha ? 'paste' : 'new' });
            if (r.sha && Core.keyText()) finishWizard();   // 열쇠가 이미 맞음
        } catch (e) {
            if (e.code === 'nokey' || e.code === 'badkey') { Core.keyText(''); wizStep(2, { mode: 'paste' }); }
            else if (e.code === 'notoken' || e.status === 401) { Core.token(''); wizStep(1, { err: errText(e) }); }
            else wizStep(1, { err: errText(e) });
        }
    }
    wiz.addEventListener('change', function (e) {
        if (e.target.id === 'wiz-saved') $('#wiz-key-done').disabled = !e.target.checked;
    });
    wiz.addEventListener('click', async function (e) {
        var b = e.target.closest('button');
        if (!b) return;
        var ex = wiz._extra || {};
        if (b.id === 'wiz-token-ok') {
            var v = $('#wiz-token').value.trim();
            if (!v) return;
            b.disabled = true; b.textContent = '확인 중…';
            Core.token(v);
            try { await Core.api(''); wizStep(2); }
            catch (err) { Core.token(''); wizStep(1, { err: '저장소에 들어갈 수 없어요. ' + errText(err) }); }
        } else if (b.id === 'wiz-newkey') {
            wizStep(2, { mode: 'new', key: Core.newKey() });
        } else if (b.id === 'wiz-copy') {
            copy(ex.key);
        } else if (b.id === 'wiz-key-done') {
            b.disabled = true; b.textContent = '저장 중…';
            Core.keyText(ex.key);
            try {
                var tz = 'Asia/Seoul';
                try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || tz; } catch (er) {}
                await Core.modifyJSON(CONFIG, {}, function (d) {
                    return Object.assign({ ai_name: FIRST_AI, user_name: FIRST_ME, timezone: tz }, d);
                }, '처음 설정');
                finishWizard(true);
            } catch (err) {
                Core.keyText('');
                wizStep(2, { mode: 'new', key: ex.key, err: errText(err) });
            }
        } else if (b.id === 'wiz-key-ok') {
            var k = $('#wiz-key').value.trim();
            if (!k) return;
            b.disabled = true; b.textContent = '확인 중…';
            Core.keyText(k);
            try { await Core.readJSON(CONFIG, null); finishWizard(true); }
            catch (err) { Core.keyText(''); wizStep(2, { mode: 'paste', err: err.code === 'badkey' ? '열쇠가 맞지 않아요. 다시 확인해 주세요.' : errText(err) }); }
        }
    });
    async function finishWizard(first) {
        wiz.hidden = true; wiz.innerHTML = '';
        $('#tabbar').hidden = false;
        await refresh();
        if (first) {
            showTab('settings');
            toast('이름 · 프롬프트 · 모델부터 저장해 주세요', 3000);
        } else showTab('chat');
    }

    // ================================================================== 시작
    $$('#tabbar button').forEach(function (b) { b.addEventListener('click', function () { showTab(b.dataset.tab); }); });

    // 아이폰: 키보드가 올라오면 보이는 높이에 맞춤
    function fitViewport() {
        var vv = window.visualViewport;
        var h = vv ? vv.height : innerHeight;
        document.documentElement.style.setProperty('--app-h', h + 'px');
        if (vv && vv.offsetTop) window.scrollTo(0, 0);
        if (document.activeElement === input) scrollBottom();
    }
    if (window.visualViewport) {
        visualViewport.addEventListener('resize', fitViewport);
        visualViewport.addEventListener('scroll', fitViewport);
    }
    window.addEventListener('resize', fitViewport);
    fitViewport();

    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register('sw.js').catch(function () {});
        navigator.serviceWorker.addEventListener('message', function (e) {
            if (e.data && e.data.tab && $('#wizard').hidden) { closePanel(); showTab(e.data.tab); refresh(); }
        });
    }
    function clearBadge() {
        try { if (navigator.clearAppBadge) navigator.clearAppBadge().catch(function () {}); } catch (e) {}
        if ('serviceWorker' in navigator && navigator.serviceWorker.getRegistration) {
            navigator.serviceWorker.getRegistration().then(function (reg) {
                if (reg && reg.getNotifications) reg.getNotifications().then(function (ns) { ns.forEach(function (n) { n.close(); }); });
            }).catch(function () {});
        }
    }
    clearBadge();
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') clearBadge(); });

    (async function boot() {
        if (!Core.token() || !Core.keyText()) { startWizard(); return; }
        $('#tabbar').hidden = false;
        var startTab = (location.hash || '').slice(1);
        showTab(['chat', 'letter', 'question', 'settings'].indexOf(startTab) >= 0 ? startTab : 'chat');
        if (startTab) history.replaceState(null, '', location.pathname);
        await refresh();
        renderChat();
        scrollBottom();
    })();
})();
